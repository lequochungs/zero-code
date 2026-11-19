import type { Workflow, WorkflowNode } from "../core/types.ts";
import {
  evalExpr,
  renderTemplate,
  resolveTemplateOrValue,
} from "../core/expr.ts";
import { dispatchAction } from "./connectors/index.ts";
import { executeAgentStep } from "./agent-step.ts";
import { executeLLMStep } from "./llm-step.ts";
import type { WorkflowStore, RunRecord } from "./store.ts";

export interface ExecutionOptions {
  store: WorkflowStore;
}

export class WorkflowExecutor {
  private store: WorkflowStore;

  constructor(options: ExecutionOptions) {
    this.store = options.store;
  }

  public async startRun(
    workflowId: string,
    triggerPayload: Record<string, unknown>,
    triggeredBy = "manual",
  ): Promise<RunRecord> {
    const wfRecord = this.store.getWorkflow(workflowId);
    if (!wfRecord) {
      throw new Error(`Workflow "${workflowId}" not found`);
    }
    if (!wfRecord.enabled) {
      throw new Error(`Workflow "${workflowId}" is disabled`);
    }

    const workflow = wfRecord.workflow;
    const version = wfRecord.version;

    // Resolve item key if defined
    let itemKey: string | undefined;
    if (workflow.item?.key) {
      const triggerContext = { trigger: { data: triggerPayload } };
      itemKey = await renderTemplate(workflow.item.key, triggerContext);
      if (!this.store.getWorkflow(workflowId)?.enabled) {
        throw new Error(`Workflow "${workflowId}" is disabled or missing`);
      }
    }

    // Handle concurrency policy
    if (itemKey && workflow.item?.concurrency) {
      const activeRun = this.store.findActiveRunByItemKey(workflowId, itemKey);
      if (activeRun) {
        if (workflow.item.concurrency === "skip") {
          const runId = this.store.createRun(
            workflowId,
            version,
            triggeredBy,
            triggerPayload,
            itemKey,
          );
          this.store.updateRunStatus(
            runId,
            "cancelled",
            `Skipped because active run ${activeRun.id} is already in progress for item key: ${itemKey}`,
          );
          return this.store.getRun(runId)!;
        } else if (workflow.item.concurrency === "cancel_previous") {
          this.store.cancelActiveRunsByItemKey(workflowId, itemKey);
        }
      }
    }

    const runId = this.store.createRun(
      workflowId,
      version,
      triggeredBy,
      triggerPayload,
      itemKey,
    );

    return await this.executeRun(runId, workflow);
  }

  public async resumeRun(
    runId: string,
    gateId: string,
    approved: boolean,
    resolvedBy = "user",
    comment?: string,
  ): Promise<RunRecord> {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`Run "${runId}" not found`);
    if (run.status !== "waiting") {
      throw new Error(
        `Run "${runId}" is not in waiting status (status: ${run.status})`,
      );
    }

    const gate = this.store.getGate(gateId);
    if (!gate) throw new Error(`Gate "${gateId}" not found`);

    this.store.resolveGate(
      gateId,
      approved ? "approved" : "rejected",
      resolvedBy,
      comment,
    );

    if (!approved) {
      this.store.updateRunStatus(
        runId,
        "cancelled",
        `Rejected at gate ${gate.node_id} by ${resolvedBy}`,
      );
      return this.store.getRun(runId)!;
    }

    // Reconstruct workflow and continue from gate node
    const tomlContent = this.store.getWorkflowVersion(
      run.workflow_id,
      run.workflow_version,
    );
    if (!tomlContent) {
      throw new Error(`Workflow version ${run.workflow_version} not found`);
    }

    const wfRecord = this.store.getWorkflow(run.workflow_id);
    if (!wfRecord) throw new Error(`Workflow "${run.workflow_id}" not found`);

    this.store.updateRunStatus(runId, "running");
    return await this.executeRun(runId, wfRecord.workflow, gate.node_id);
  }

  public async executeRun(
    runId: string,
    workflow: Workflow,
    startAfterNodeId?: string,
  ): Promise<RunRecord> {
    const run = this.store.getRun(runId);
    if (!run) throw new Error(`Run "${runId}" not found`);

    const nodeMap = new Map<string, WorkflowNode>();
    for (const node of workflow.nodes) {
      nodeMap.set(node.id, node);
    }

    // Initialize context from existing run steps or fresh trigger
    const context: {
      trigger: { data: Record<string, unknown> };
      nodes: Record<string, { output: unknown }>;
      item: { key?: string };
    } = {
      trigger: { data: run.trigger_payload },
      nodes: {},
      item: { key: run.item_key || undefined },
    };

    // Hydrate previous steps
    const existingSteps = this.store.getRunSteps(runId);
    let stepIndex = existingSteps.length;
    for (const s of existingSteps) {
      if (s.output !== undefined) {
        context.nodes[s.node_id] = { output: s.output };
      }
    }

    // Find entry point
    let currentNodeId: string | undefined;
    if (startAfterNodeId) {
      currentNodeId = startAfterNodeId;
    } else {
      const trigger = workflow.nodes.find((n) => n.type === "trigger");
      if (!trigger) {
        this.store.updateRunStatus(
          runId,
          "failed",
          "No trigger node in workflow",
        );
        return this.store.getRun(runId)!;
      }
      this.store.recordStep(
        runId,
        trigger.id,
        stepIndex++,
        "succeeded",
        {},
        run.trigger_payload,
      );
      currentNodeId = trigger.id;
    }

    const nodeVisitCount = new Map<string, number>();
    const maxLoops = workflow.limits?.max_loops || 100;
    const maxMinutes = workflow.limits?.max_run_minutes || 60;
    const startTime = run.started_at;

    while (currentNodeId) {
      // Check time limit
      if (Date.now() - startTime > maxMinutes * 60 * 1000) {
        this.store.updateRunStatus(
          runId,
          "failed",
          `Exceeded max_run_minutes limit of ${maxMinutes}m`,
        );
        return this.store.getRun(runId)!;
      }

      // Check loop visits limit
      const visits = (nodeVisitCount.get(currentNodeId) || 0) + 1;
      nodeVisitCount.set(currentNodeId, visits);
      if (visits > maxLoops) {
        this.store.updateRunStatus(
          runId,
          "failed",
          `Node "${currentNodeId}" exceeded loop limit of ${maxLoops} iterations`,
        );
        return this.store.getRun(runId)!;
      }

      // Find candidate outgoing edges
      const outgoingEdges = workflow.edges.filter(
        (e) => e.from === currentNodeId,
      );
      if (outgoingEdges.length === 0) {
        break;
      }

      let nextNodeId: string | undefined;
      for (const edge of outgoingEdges) {
        if (!edge.when || edge.when === "true") {
          nextNodeId = edge.to;
          break;
        }

        try {
          const conditionPassed = await evalExpr(edge.when, context);
          if (conditionPassed) {
            nextNodeId = edge.to;
            break;
          }
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          this.store.updateRunStatus(
            runId,
            "failed",
            `Edge condition evaluation failed for ${edge.from} -> ${edge.to}: ${msg}`,
          );
          return this.store.getRun(runId)!;
        }
      }

      if (!nextNodeId) {
        // No conditions met, workflow path ends
        break;
      }

      const nextNode = nodeMap.get(nextNodeId);
      if (!nextNode) {
        this.store.updateRunStatus(
          runId,
          "failed",
          `Target node "${nextNodeId}" does not exist`,
        );
        return this.store.getRun(runId)!;
      }

      const stepId = this.store.recordStep(
        runId,
        nextNode.id,
        stepIndex++,
        "running",
      );

      try {
        let output: unknown;

        if (nextNode.type === "llm") {
          const renderedPrompt = await renderTemplate(nextNode.prompt, context);
          const renderedSystemPrompt = nextNode.system_prompt
            ? await renderTemplate(nextNode.system_prompt, context)
            : undefined;

          const llmRes = await executeLLMStep(
            nextNode,
            renderedPrompt,
            renderedSystemPrompt,
          );

          output = {
            text: llmRes.text,
            data: llmRes.data,
            model: llmRes.model,
            summary: llmRes.text,
          };
        } else if (nextNode.type === "const") {
          output = nextNode.values || {};
        } else if (nextNode.type === "code") {
          const timeoutMs = nextNode.timeout_ms || 5000;
          if (
            !nextNode.language ||
            nextNode.language === "javascript" ||
            nextNode.language === "js"
          ) {
            const AsyncFunction = Object.getPrototypeOf(
              async function () {},
            ).constructor;
            const fn = new AsyncFunction("$input", "$env", nextNode.code);

            let timeoutId: ReturnType<typeof setTimeout> | undefined;
            const timeoutPromise = new Promise((_, reject) => {
              timeoutId = setTimeout(() => {
                reject(
                  new Error(
                    `Code execution in node "${nextNode.id}" timed out after ${timeoutMs}ms`,
                  ),
                );
              }, timeoutMs);
            });

            try {
              const execPromise = Promise.resolve(fn(context, process.env));
              output = await Promise.race([execPromise, timeoutPromise]);
            } finally {
              if (timeoutId) clearTimeout(timeoutId);
            }

            if (output === undefined || output === null) {
              output = {};
            } else if (typeof output !== "object") {
              output = { result: output };
            }
          } else if (
            nextNode.language === "bash" ||
            nextNode.language === "sh"
          ) {
            output = await dispatchAction(
              "shell",
              "exec",
              {
                command: nextNode.code,
                timeout_seconds: Math.round(timeoutMs / 1000),
              },
              { runId, nodeId: nextNode.id, workflowId: workflow.id },
            );
          }
        } else if (nextNode.type === "condition") {
          const result = await evalExpr(nextNode.expr, context);
          output = { result: !!result };
        } else if (nextNode.type === "action") {
          const resolvedWith = (await resolveTemplateOrValue(
            nextNode.with || {},
            context,
          )) as Record<string, unknown>;
          output = await dispatchAction(
            nextNode.connector,
            nextNode.action,
            resolvedWith,
            {
              runId,
              nodeId: nextNode.id,
              workflowId: workflow.id,
              itemKey: run.item_key || undefined,
            },
          );
        } else if (nextNode.type === "agent") {
          const renderedPrompt = await renderTemplate(nextNode.prompt, context);
          const agentRes = await executeAgentStep(nextNode, renderedPrompt, {
            runId,
            nodeId: nextNode.id,
            workflowId: workflow.id,
            itemKey: run.item_key || undefined,
          });
          output = agentRes.output;
        } else if (nextNode.type === "gate") {
          const renderedPrompt = nextNode.prompt
            ? await renderTemplate(nextNode.prompt, context)
            : "Approval required to proceed";
          const gateId = this.store.createGate(
            runId,
            nextNode.id,
            renderedPrompt,
            nextNode.channel || "inbox",
          );

          // If gate channel is telegram, send notification with buttons
          if (nextNode.channel === "telegram") {
            try {
              await dispatchAction(
                "telegram",
                "message.send_approval",
                { prompt: renderedPrompt, gate_id: gateId, run_id: runId },
                { runId, nodeId: nextNode.id, workflowId: workflow.id },
              );
            } catch {
              // Ignore telegram send errors in offline environments
            }
          }

          this.store.updateStep(stepId, "waiting", { gateId });
          this.store.updateRunStatus(runId, "waiting");
          return this.store.getRun(runId)!;
        } else if (nextNode.type === "end") {
          output = nextNode.output || { success: true };
          this.store.updateStep(stepId, "succeeded", output);
          context.nodes[nextNode.id] = { output };
          this.store.updateRunStatus(
            runId,
            nextNode.status === "failed" ? "failed" : "succeeded",
          );
          return this.store.getRun(runId)!;
        } else {
          output = { ok: true };
        }

        this.store.updateStep(stepId, "succeeded", output);
        context.nodes[nextNode.id] = { output };
        currentNodeId = nextNode.id;
      } catch (err: unknown) {
        const errorMsg = err instanceof Error ? err.message : String(err);
        this.store.updateStep(stepId, "failed", undefined, errorMsg);
        this.store.updateRunStatus(
          runId,
          "failed",
          `Error in node "${nextNode.id}": ${errorMsg}`,
        );
        return this.store.getRun(runId)!;
      }
    }

    this.store.updateRunStatus(runId, "succeeded");
    return this.store.getRun(runId)!;
  }
}
