import type { IncomingMessage, ServerResponse } from "node:http";
import type { CuaLifecycleAction } from "../core/cua-protocol.ts";
import {
  captureCuaFrame,
  execInCuaContainer,
  getCuaContainerStatus,
  runCuaContainerAction,
} from "./cua/container.ts";
import { WorkflowStore } from "./store.ts";
import { WorkflowExecutor } from "./executor.ts";

export interface WorkflowServerOptions {
  store: WorkflowStore;
  executor: WorkflowExecutor;
}

export function createWorkflowHandler(options: WorkflowServerOptions) {
  const { store, executor } = options;

  return async function handleWorkflowRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    const url = new URL(req.url || "/", "http://localhost");
    const pathname = url.pathname;
    const method = req.method?.toUpperCase() || "GET";

    if (
      !pathname.startsWith("/api/workflows") &&
      !pathname.startsWith("/api/runs") &&
      !pathname.startsWith("/api/gates") &&
      !pathname.startsWith("/api/cua") &&
      !pathname.startsWith("/hooks/")
    ) {
      return false; // not handled by workflow engine
    }

    const sendJson = (status: number, data: unknown) => {
      res.writeHead(status, {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods":
          "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers":
          "Content-Type, Authorization, X-Session-Api-Key",
      });
      res.end(JSON.stringify(data));
    };

    if (method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods":
          "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "Access-Control-Allow-Headers":
          "Content-Type, Authorization, X-Session-Api-Key",
      });
      res.end();
      return true;
    }

    const readBody = async (): Promise<Record<string, unknown>> => {
      return new Promise((resolve) => {
        let body = "";
        req.on("data", (chunk) => {
          body += chunk.toString();
        });
        req.on("end", () => {
          try {
            resolve(body ? JSON.parse(body) : {});
          } catch {
            resolve({ raw: body });
          }
        });
      });
    };

    try {
      // --- TryCua Desktop VM (/api/cua/*) ---
      if (pathname === "/api/cua/status" && method === "GET") {
        const probe = url.searchParams.get("probe") !== "0";
        const status = await getCuaContainerStatus({ probeDesktop: probe });
        sendJson(200, { status });
        return true;
      }

      if (pathname === "/api/cua/action" && method === "POST") {
        const body = await readBody();
        const action = String(body.action || "") as CuaLifecycleAction;
        if (!["pull", "run", "start", "stop", "remove"].includes(action)) {
          sendJson(400, {
            error:
              "Invalid action. Expected one of: pull, run, start, stop, remove",
          });
          return true;
        }
        const status = await runCuaContainerAction(action, {
          workspaceDir:
            typeof body.workspaceDir === "string"
              ? body.workspaceDir
              : undefined,
        });
        sendJson(200, { status });
        return true;
      }

      if (pathname === "/api/cua/frame" && method === "GET") {
        const frame = await captureCuaFrame();
        sendJson(200, frame);
        return true;
      }

      if (pathname === "/api/cua/exec" && method === "POST") {
        const body = await readBody();
        const command = String(body.command || "");
        if (!command.trim()) {
          sendJson(400, { error: "Field 'command' is required" });
          return true;
        }
        const timeoutSeconds = Number(body.timeout_seconds ?? 60);
        const result = await execInCuaContainer(command, timeoutSeconds);
        sendJson(200, result);
        return true;
      }

      // --- Workflows ---
      if (pathname === "/api/workflows" && method === "GET") {
        sendJson(200, { workflows: store.listWorkflows() });
        return true;
      }

      if (pathname === "/api/workflows" && method === "POST") {
        const body = await readBody();
        const toml = String(body.toml || body.toml_content || "");
        if (!toml) {
          sendJson(400, { error: "Field 'toml' is required" });
          return true;
        }
        const result = store.saveWorkflow(
          toml,
          body.comment ? String(body.comment) : undefined,
          body.user ? String(body.user) : "user",
        );
        sendJson(200, result);
        return true;
      }

      const wfMatch = pathname.match(/^\/api\/workflows\/([a-zA-Z0-9_-]+)$/);
      if (wfMatch) {
        const id = wfMatch[1];
        if (method === "GET") {
          const wf = store.getWorkflow(id);
          if (!wf) {
            sendJson(404, { error: `Workflow "${id}" not found` });
            return true;
          }
          sendJson(200, wf);
          return true;
        }
        if (method === "PATCH") {
          const body = await readBody();
          if (typeof body?.enabled !== "boolean") {
            sendJson(400, { error: "Field 'enabled' must be a boolean" });
            return true;
          }
          if (!store.setWorkflowEnabled(id, body.enabled)) {
            sendJson(404, { error: `Workflow "${id}" not found` });
            return true;
          }
          sendJson(200, { enabled: body.enabled });
          return true;
        }
        if (method === "DELETE") {
          const deleted = store.deleteWorkflow(id);
          sendJson(200, { success: deleted });
          return true;
        }
      }

      const versionsMatch = pathname.match(
        /^\/api\/workflows\/([a-zA-Z0-9_-]+)\/versions$/,
      );
      if (versionsMatch && method === "GET") {
        const id = versionsMatch[1];
        sendJson(200, { versions: store.getWorkflowVersions(id) });
        return true;
      }

      const rollbackMatch = pathname.match(
        /^\/api\/workflows\/([a-zA-Z0-9_-]+)\/rollback$/,
      );
      if (rollbackMatch && method === "POST") {
        const id = rollbackMatch[1];
        const body = await readBody();
        const version = Number(body.version);
        if (!version) {
          sendJson(400, { error: "Parameter 'version' is required" });
          return true;
        }
        const result = store.rollbackWorkflow(
          id,
          version,
          body.comment ? String(body.comment) : undefined,
        );
        sendJson(200, result);
        return true;
      }

      const runTriggerMatch = pathname.match(
        /^\/api\/workflows\/([a-zA-Z0-9_-]+)\/run$/,
      );
      if (runTriggerMatch && method === "POST") {
        const id = runTriggerMatch[1];
        const body = await readBody();
        const runPayload = ((body.payload as Record<string, unknown>) ||
          body ||
          {}) as Record<string, unknown>;
        const triggeredBy = body.triggeredBy
          ? String(body.triggeredBy)
          : "manual";
        const run = await executor.startRun(id, runPayload, triggeredBy);
        sendJson(200, { run });
        return true;
      }

      // --- Runs ---
      if (pathname === "/api/runs" && method === "GET") {
        const workflowId = url.searchParams.get("workflow_id") || undefined;
        const status = url.searchParams.get("status") || undefined;
        const limit = Number(url.searchParams.get("limit")) || 50;
        const offset = Number(url.searchParams.get("offset")) || 0;
        const runs = store.listRuns({ workflowId, status, limit, offset });
        sendJson(200, { runs });
        return true;
      }

      const runIdMatch = pathname.match(/^\/api\/runs\/([a-zA-Z0-9_.-]+)$/);
      if (runIdMatch && method === "GET") {
        const runId = runIdMatch[1];
        const run = store.getRun(runId);
        if (!run) {
          sendJson(404, { error: `Run "${runId}" not found` });
          return true;
        }
        const steps = store.getRunSteps(runId);
        sendJson(200, { run, steps });
        return true;
      }

      const runCancelMatch = pathname.match(
        /^\/api\/runs\/([a-zA-Z0-9_.-]+)\/cancel$/,
      );
      if (runCancelMatch && method === "POST") {
        const runId = runCancelMatch[1];
        store.updateRunStatus(runId, "cancelled", "Cancelled by user via API");
        sendJson(200, { success: true });
        return true;
      }

      // --- Gates (Inbox) ---
      if (pathname === "/api/gates" && method === "GET") {
        const gates = store.listPendingGates();
        sendJson(200, { gates });
        return true;
      }

      const gateResolveMatch = pathname.match(
        /^\/api\/gates\/([a-zA-Z0-9_.-]+)\/resolve$/,
      );
      if (gateResolveMatch && method === "POST") {
        const gateId = gateResolveMatch[1];
        const body = await readBody();
        const gate = store.getGate(gateId);
        if (!gate) {
          sendJson(404, { error: `Gate "${gateId}" not found` });
          return true;
        }

        const approved = Boolean(body.approved);
        const resolvedRun = await executor.resumeRun(
          gate.run_id,
          gateId,
          approved,
          body.user ? String(body.user) : "user",
          body.comment ? String(body.comment) : undefined,
        );
        sendJson(200, { success: true, run: resolvedRun });
        return true;
      }

      // --- Webhooks (/hooks/:connector/:workflowId?) ---
      const hookMatch = pathname.match(
        /^\/hooks\/([a-zA-Z0-9_-]+)(?:\/([a-zA-Z0-9_-]+))?$/,
      );
      if (hookMatch && method === "POST") {
        const connector = hookMatch[1];
        const targetWfId = hookMatch[2];
        const payload = (await readBody()) as Record<string, unknown> & {
          callback_query?: { data?: string };
        };

        // Handle Telegram callback query directly for Gate approval buttons
        if (connector === "telegram" && payload.callback_query?.data) {
          const cbData = String(payload.callback_query.data);
          const parts = cbData.split(":");
          if (parts[0] === "gate" && parts.length === 3) {
            const gateId = parts[1];
            const approved = parts[2] === "approved";
            const gate = store.getGate(gateId);
            if (gate?.status === "waiting") {
              await executor.resumeRun(
                gate.run_id,
                gateId,
                approved,
                "telegram",
              );
              sendJson(200, { ok: true, gate_resolved: true });
              return true;
            }
          }
        }

        // Match workflows listening for this connector
        const allWfs = store.listWorkflows();
        const triggeredRuns: string[] = [];

        for (const wfItem of allWfs) {
          if (targetWfId && wfItem.id !== targetWfId) continue;
          const fullWf = store.getWorkflow(wfItem.id);
          if (!fullWf?.enabled) continue;

          const triggerNode = fullWf.workflow.nodes.find(
            (n): n is import("../core/types").TriggerNode =>
              n.type === "trigger",
          );
          if (triggerNode?.connector === connector) {
            const run = await executor.startRun(
              fullWf.workflow.id,
              payload,
              `webhook:${connector}`,
            );
            triggeredRuns.push(run.id);
          }
        }

        sendJson(200, { ok: true, triggered_runs: triggeredRuns });
        return true;
      }
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      sendJson(500, { error: msg });
      return true;
    }

    return false;
  };
}
