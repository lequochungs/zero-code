import jsonataLib from "jsonata";
import { HttpResponseSchema } from "./schema.ts";
const jsonata =
  typeof jsonataLib === "function"
    ? jsonataLib
    : (jsonataLib as unknown as { default: typeof jsonataLib }).default;
import type {
  ValidationResult,
  ValidationError,
  Workflow,
  WorkflowNode,
} from "./types.ts";
import {
  isActionSupported,
  isEventSupported,
  getConnector,
} from "./registry.ts";

export function validateWorkflow(workflow: Workflow): ValidationResult {
  const errors: ValidationError[] = [];

  const nodes = workflow.nodes || [];
  const edges = workflow.edges || [];

  // Rule 1: Exactly 1 trigger node
  const triggers = nodes.filter((n) => n.type === "trigger");
  if (triggers.length === 0) {
    errors.push({
      rule: "trigger_count",
      message: "Workflow must have exactly one trigger node (found 0)",
      path: "nodes",
    });
  } else if (triggers.length > 1) {
    errors.push({
      rule: "trigger_count",
      message: `Workflow can only have one trigger node (found ${triggers.length})`,
      path: "nodes",
    });
  }

  // Rule 2: Unique node IDs
  const nodeMap = new Map<string, WorkflowNode>();
  const seenIds = new Set<string>();
  for (const node of nodes) {
    if (seenIds.has(node.id)) {
      errors.push({
        rule: "unique_node_ids",
        message: `Duplicate node ID detected: "${node.id}"`,
        nodeId: node.id,
        path: `nodes.${node.id}`,
      });
    } else {
      seenIds.add(node.id);
      nodeMap.set(node.id, node);
    }
  }

  // Rule 3: Valid edges (from and to exist)
  for (const edge of edges) {
    if (!nodeMap.has(edge.from)) {
      errors.push({
        rule: "valid_edge",
        message: `Edge references non-existent source node: "${edge.from}"`,
        edge: { from: edge.from, to: edge.to },
      });
    }
    if (!nodeMap.has(edge.to)) {
      errors.push({
        rule: "valid_edge",
        message: `Edge references non-existent target node: "${edge.to}"`,
        edge: { from: edge.from, to: edge.to },
      });
    }
    if (edge.from === edge.to) {
      errors.push({
        rule: "self_loop",
        message: `Edge cannot connect node "${edge.from}" to itself`,
        edge: { from: edge.from, to: edge.to },
      });
    }
  }

  // Rule 4: Cycle detection without loop bounds
  const adj = new Map<string, string[]>();
  for (const node of nodes) {
    adj.set(node.id, []);
  }
  for (const edge of edges) {
    if (nodeMap.has(edge.from) && nodeMap.has(edge.to)) {
      adj.get(edge.from)?.push(edge.to);
    }
  }
  const addPathEdges = (owner: WorkflowNode, path: string[]) => {
    if (path.length === 0) return;
    for (let index = 0; index < path.length; index += 1) {
      const nodeId = path[index];
      if (!nodeMap.has(nodeId)) {
        errors.push({
          rule: "valid_node_path",
          message: `Node path in "${owner.id}" references missing node "${nodeId}"`,
          nodeId: owner.id,
        });
        continue;
      }
      const from = index === 0 ? owner.id : path[index - 1];
      if (from === nodeId) {
        errors.push({
          rule: "valid_node_path",
          message: `Node path in "${owner.id}" cannot execute itself`,
          nodeId: owner.id,
        });
      } else {
        adj.get(from)?.push(nodeId);
      }
    }
  };
  for (const node of nodes) {
    if (node.type === "loop") addPathEdges(node, node.body ?? []);
    if (node.type === "parallel") {
      for (const branch of node.branches ?? []) addPathEdges(node, branch);
    }
  }

  const visited = new Set<string>();
  const inStack = new Set<string>();
  let hasCycle = false;

  function dfs(curr: string) {
    visited.add(curr);
    inStack.add(curr);

    const neighbors = adj.get(curr) || [];
    for (const nxt of neighbors) {
      if (!visited.has(nxt)) {
        dfs(nxt);
      } else if (inStack.has(nxt)) {
        hasCycle = true;
      }
    }

    inStack.delete(curr);
  }

  for (const node of nodes) {
    if (!visited.has(node.id)) {
      dfs(node.id);
    }
  }

  if (hasCycle) {
    const maxLoops = workflow.limits?.max_loops;
    if (maxLoops === undefined || maxLoops <= 0) {
      errors.push({
        rule: "unbounded_cycle",
        message:
          "Workflow contains cycles but [limits.max_loops] is not defined or is 0",
        path: "limits.max_loops",
      });
    }
  }

  // Rule 5: Reachability from trigger node
  if (triggers.length === 1) {
    const triggerId = triggers[0].id;
    const reachable = new Set<string>();
    const q = [triggerId];
    reachable.add(triggerId);

    while (q.length > 0) {
      const u = q.shift()!;
      const neighbors = adj.get(u) || [];
      for (const v of neighbors) {
        if (!reachable.has(v)) {
          reachable.add(v);
          q.push(v);
        }
      }
    }

    for (const node of nodes) {
      if (!reachable.has(node.id)) {
        errors.push({
          rule: "unreachable_node",
          message: `Node "${node.id}" is unreachable from trigger "${triggerId}"`,
          nodeId: node.id,
          path: `nodes.${node.id}`,
        });
      }
    }
    if (triggers[0].connector === "http") {
      const topLevel = new Set([triggerId]);
      const pending = [triggerId];
      while (pending.length) {
        const from = pending.pop();
        for (const edge of edges) {
          if (edge.from === from && !topLevel.has(edge.to)) {
            topLevel.add(edge.to);
            pending.push(edge.to);
          }
        }
      }
      if (
        !nodes.some(
          (node) =>
            node.type === "end" &&
            node.http_response &&
            node.status !== "cancelled" &&
            topLevel.has(node.id),
        )
      ) {
        errors.push({
          rule: "http_response_required",
          message:
            "An HTTP Request trigger needs a reachable End with HTTP Response enabled.",
          nodeId: triggerId,
        });
      }
    }
  }

  for (const node of nodes) {
    if (node.type !== "end" || !node.http_response) continue;
    const parsed = HttpResponseSchema.safeParse(node.http_response);
    if (!parsed.success) {
      errors.push({
        rule: "invalid_http_response",
        message: parsed.error.issues.map((issue) => issue.message).join("; "),
        nodeId: node.id,
      });
    }
  }

  // Workspace references must be typed and upstream on every path to the consumer.
  for (const node of nodes) {
    if (
      node.type === "workspace" &&
      (!node.workspace_id || !node.repository?.trim())
    ) {
      errors.push({
        rule: "workspace_required",
        message: `Select a registered workspace and repository for "${node.id}"`,
        nodeId: node.id,
      });
    }
    if (
      node.type !== "worktree" &&
      node.type !== "agent" &&
      node.type !== "action"
    )
      continue;
    const from = node.workspace_from;
    if (!from) {
      if (node.type === "worktree") {
        errors.push({
          rule: "workspace_reference",
          message: `Select an upstream Workspace node for "${node.id}"`,
          nodeId: node.id,
        });
      }
      continue;
    }
    const source = nodeMap.get(from);
    if (
      !source ||
      source.id === node.id ||
      (source.type !== "workspace" &&
        (node.type === "worktree" || source.type !== "worktree"))
    ) {
      errors.push({
        rule: "workspace_reference",
        message: `Invalid workspace reference "${from}" in "${node.id}"`,
        nodeId: node.id,
      });
      continue;
    }
    // If consumer is reachable while excluding the reference, the reference is not guaranteed to execute.
    if (triggers.length === 1) {
      const pending = [triggers[0].id];
      const reached = new Set<string>();
      while (pending.length) {
        const id = pending.pop()!;
        if (id === from || reached.has(id)) continue;
        reached.add(id);
        pending.push(...(adj.get(id) || []));
      }
      if (reached.has(node.id))
        errors.push({
          rule: "workspace_order",
          message: `Node "${from}" must execute before "${node.id}" on every path`,
          nodeId: node.id,
        });
    }
  }

  // Rule 6: Validate JSONata expressions
  for (const node of nodes) {
    if (
      node.type === "agent" &&
      (!node.prompt?.trim() ||
        (node.budget?.max_minutes !== undefined &&
          (!Number.isInteger(node.budget.max_minutes) ||
            node.budget.max_minutes < 1)))
    ) {
      errors.push({
        rule: "agent_options",
        nodeId: node.id,
        message: `${node.name || node.id}: enter an agent prompt and a positive whole-number time budget.`,
      });
    }
    if (
      node.type === "llm" &&
      node.temperature !== undefined &&
      (!Number.isFinite(node.temperature) ||
        node.temperature < 0 ||
        node.temperature > 2)
    ) {
      errors.push({
        rule: "llm_temperature",
        nodeId: node.id,
        message: `${node.name || node.id}: temperature must be between 0 and 2.`,
      });
    }
    if (node.type === "llm") {
      if (!node.prompt?.trim()) {
        errors.push({
          rule: "llm_empty_prompt",
          message: `LLM node "${node.id}" has empty prompt`,
          nodeId: node.id,
          path: `nodes.${node.id}.prompt`,
        });
      } else {
        validateTemplatesInString(
          node.prompt,
          node.id,
          `nodes.${node.id}.prompt`,
          errors,
        );
      }
    }

    if (node.type === "const") {
      if (!node.values || Object.keys(node.values).length === 0) {
        errors.push({
          rule: "const_empty",
          message: `Const node "${node.id}" has no values defined`,
          nodeId: node.id,
          path: `nodes.${node.id}.values`,
        });
      }
    }

    if (node.type === "code") {
      if (!node.code?.trim()) {
        errors.push({
          rule: "code_empty",
          message: `Code node "${node.id}" has empty script`,
          nodeId: node.id,
          path: `nodes.${node.id}.code`,
        });
      } else if (
        !node.language ||
        node.language === "javascript" ||
        node.language === "js"
      ) {
        try {
          new Function(
            "$input",
            "trigger",
            "nodes",
            "item",
            "env",
            `async () => { ${node.code} }`,
          );
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push({
            rule: "code_syntax_error",
            message: `JavaScript syntax error in node "${node.id}": ${msg}`,
            nodeId: node.id,
            path: `nodes.${node.id}.code`,
          });
        }
      }
    }

    if (node.type === "wait") {
      const hasDuration = Boolean(node.duration?.trim());
      const hasUntil = Boolean(node.until?.trim());
      if (!hasDuration && !hasUntil) {
        errors.push({
          rule: "wait_time_required",
          message: `Wait node "${node.id}" requires duration or until`,
          nodeId: node.id,
        });
      } else if (hasDuration && hasUntil) {
        errors.push({
          rule: "wait_time_ambiguous",
          message: `Wait node "${node.id}" must use duration or until, not both`,
          nodeId: node.id,
        });
      } else if (hasDuration && node.duration?.trim()) {
        const duration = node.duration.trim();
        if (!/^\d+(?:\.\d+)?(?:ms|s|m|h|d)?$/i.test(duration)) {
          errors.push({
            rule: "wait_duration",
            message: `Wait node "${node.id}" needs a duration such as 10s, 5m, or 1h`,
            nodeId: node.id,
            path: `nodes.${node.id}.duration`,
          });
        }
      }
    }

    if (node.type === "loop") {
      if (!node.body?.length) {
        errors.push({
          rule: "loop_body_required",
          message: `Loop node "${node.id}" needs at least one body node`,
          nodeId: node.id,
          path: `nodes.${node.id}.body`,
        });
      }
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(node.as)) {
        errors.push({
          rule: "loop_variable",
          message: `Loop node "${node.id}" needs a valid item variable name`,
          nodeId: node.id,
          path: `nodes.${node.id}.as`,
        });
      }
      if (
        node.max_iterations !== undefined &&
        (!Number.isInteger(node.max_iterations) || node.max_iterations < 1)
      ) {
        errors.push({
          rule: "loop_limit",
          message: `Loop node "${node.id}" needs a positive whole-number iteration limit`,
          nodeId: node.id,
          path: `nodes.${node.id}.max_iterations`,
        });
      }
    }

    if (node.type === "parallel") {
      if ((node.branches?.length ?? 0) < 2) {
        errors.push({
          rule: "parallel_branches",
          message: `Parallel node "${node.id}" needs at least two branches`,
          nodeId: node.id,
          path: `nodes.${node.id}.branches`,
        });
      }
      if (node.branches?.some((branch) => branch.length === 0)) {
        errors.push({
          rule: "parallel_branch_empty",
          message: `Every branch in parallel node "${node.id}" needs at least one node`,
          nodeId: node.id,
          path: `nodes.${node.id}.branches`,
        });
      }
    }

    if (node.type === "condition") {
      try {
        jsonata(node.expr);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push({
          rule: "jsonata_syntax",
          message: `Condition node "${node.id}" has invalid JSONata expression: ${msg}`,
          nodeId: node.id,
          path: `nodes.${node.id}.expr`,
        });
      }
    }

    // Check templates in node prompts or fields
    if (node.type === "agent" && node.prompt) {
      validateTemplatesInString(
        node.prompt,
        node.id,
        `nodes.${node.id}.prompt`,
        errors,
      );
    }
    if (node.type === "action" && node.with) {
      for (const [k, v] of Object.entries(node.with)) {
        if (typeof v === "string") {
          validateTemplatesInString(
            v,
            node.id,
            `nodes.${node.id}.with.${k}`,
            errors,
          );
        }
      }
    }
  }

  for (const edge of edges) {
    if (edge.when && edge.when !== "true" && edge.when !== "false") {
      try {
        jsonata(edge.when);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push({
          rule: "jsonata_syntax",
          message: `Edge ${edge.from} -> ${edge.to} has invalid JSONata "when" expression: ${msg}`,
          edge: { from: edge.from, to: edge.to },
          path: "edges.when",
        });
      }
    }
  }

  // Rule 7: Connector & Action schema validation
  for (const node of nodes) {
    if (node.type === "trigger") {
      const c = getConnector(node.connector);
      if (!c) {
        errors.push({
          rule: "unknown_connector",
          message: `Trigger references unknown connector: "${node.connector}"`,
          nodeId: node.id,
          path: `nodes.${node.id}.connector`,
        });
      } else if (!isEventSupported(node.connector, node.event)) {
        errors.push({
          rule: "unknown_event",
          message: `Trigger references unknown event "${node.event}" for connector "${node.connector}"`,
          nodeId: node.id,
          path: `nodes.${node.id}.event`,
        });
      }
    } else if (node.type === "action") {
      const c = getConnector(node.connector);
      const action = c?.actions.find((a) => a.id === node.action);
      for (const param of action?.params ?? []) {
        const value = node.with?.[param.name] ?? param.default;
        const empty =
          value === undefined ||
          value === null ||
          (typeof value === "string" && !value.trim());
        let message =
          param.required && empty ? `${param.label} is required` : "";
        if (!empty && param.type === "json" && typeof value === "string") {
          try {
            JSON.parse(value);
          } catch {
            message = `${param.label} must be valid JSON`;
          }
        }
        if (
          !empty &&
          param.type === "number" &&
          !(typeof value === "string" && value.includes("{{")) &&
          !Number.isFinite(Number(value))
        ) {
          message = `${param.label} must be a number or variable`;
        }
        if (message)
          errors.push({
            rule: "action_parameter",
            message: `${node.name || node.id}: ${message}`,
            nodeId: node.id,
            path: `nodes.${node.id}.with.${param.name}`,
          });
      }
      if (!c) {
        errors.push({
          rule: "unknown_connector",
          message: `Action references unknown connector: "${node.connector}"`,
          nodeId: node.id,
          path: `nodes.${node.id}.connector`,
        });
      } else if (!isActionSupported(node.connector, node.action)) {
        errors.push({
          rule: "unknown_action",
          message: `Action references unknown action "${node.action}" for connector "${node.connector}"`,
          nodeId: node.id,
          path: `nodes.${node.id}.action`,
        });
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

function validateTemplatesInString(
  text: string,
  nodeId: string,
  fieldPath: string,
  errors: ValidationError[],
) {
  const matches = text.matchAll(/\{\{\s*([\s\S]*?)\s*\}\}/g);
  for (const match of matches) {
    const expr = match[1];
    try {
      jsonata(expr);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push({
        rule: "jsonata_template_syntax",
        message: `Invalid JSONata template "${match[0]}" in ${fieldPath}: ${msg}`,
        nodeId,
        path: fieldPath,
      });
    }
  }
}
