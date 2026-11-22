import type {
  AgentProviderId,
  AgentSessionUpdate,
} from "../core/agent-protocol.ts";
import type { AgentNode } from "../core/types.ts";
import { AcpClient, type AcpPermissionOption } from "./acp/client.ts";
import { registeredProvider } from "./provider-registry.ts";
import { resolveAcpProvider } from "./acp/providers.ts";
import type { ActionContext } from "./connectors/types.ts";
import { resolveCuaMcpServer } from "./cua/container.ts";

export interface AgentStepResult {
  status: "done" | "failed";
  conversation_id?: string;
  output: Record<string, unknown>;
  summary?: string;
}

const DEFAULT_TIMEOUT_MINUTES = 30;

/**
 * Workflow steps run headless, so they approve tool requests by default; only
 * an explicit `WORKFLOW_AGENT_AUTO_APPROVE=0` turns that into a denial.
 */
function autoApproveEnabled(raw: string | undefined): boolean {
  const value = (raw ?? "").trim().toLowerCase();
  return !["0", "false", "no", "off"].includes(value);
}

function isSimulation(node: AgentNode): boolean {
  return (
    node.provider === "simulate" || process.env.WORKFLOW_AGENT_SIMULATE === "1"
  );
}

function summarise(text: string, maxLength = 160): string {
  const flat = text.trim().replace(/\s+/g, " ");
  return flat.length > maxLength ? `${flat.slice(0, maxLength - 3)}...` : flat;
}

function pickAllowOption(options: AcpPermissionOption[]): string | undefined {
  return options.find((option) => option.kind.startsWith("allow"))?.optionId;
}

function simulate(
  node: AgentNode,
  renderedPrompt: string,
  context: ActionContext,
): AgentStepResult {
  const text = `Simulated agent response for: ${renderedPrompt.slice(0, 60)}...`;
  return {
    status: "done",
    conversation_id: `sim_${context.runId}_${node.id}`,
    output: {
      status: "done",
      branch: `wf/${context.runId}`,
      summary: text,
      text,
      provider: "simulate",
    },
    summary: text,
  };
}

/**
 * Run one agent node through ACP.
 *
 * Spawns the provider's ACP adapter (stdio JSON-RPC), opens a session in the
 * current working directory, sends the rendered prompt and collects the agent
 * message chunks into `output.text`.
 *
 * A headless step has no UI to ask, so permission requests are answered with
 * the first `allow_*` option by default; `WORKFLOW_AGENT_AUTO_APPROVE=0` makes
 * it deny instead. Set `provider = "simulate"` (or `WORKFLOW_AGENT_SIMULATE=1`)
 * for deterministic offline runs.
 */
export async function executeAgentStep(
  node: AgentNode,
  renderedPrompt: string,
  context: ActionContext,
): Promise<AgentStepResult> {
  if (isSimulation(node)) return simulate(node, renderedPrompt, context);

  const provider = resolveAcpProvider(
    (node.provider ?? "codex") as AgentProviderId,
    node.llm_provider,
    node.model,
  );
  if (!provider) {
    return {
      status: "failed",
      output: { error: `Unsupported ACP provider: ${node.provider}` },
      summary: `Unsupported ACP provider: ${node.provider}`,
    };
  }

  const autoApprove = autoApproveEnabled(
    process.env.WORKFLOW_AGENT_AUTO_APPROVE,
  );
  const timeoutMs =
    (node.budget?.max_minutes ?? DEFAULT_TIMEOUT_MINUTES) * 60_000;

  let text = "";
  const toolCalls: Array<{ title?: string; status?: string }> = [];
  let client: AcpClient | null = null;

  try {
    const cuaMcp =
      node.computer_use !== "none"
        ? await resolveCuaMcpServer(process.cwd()).catch(() => null)
        : null;
    client = await AcpClient.start({
      provider,
      cwd: process.cwd(),
      requestTimeoutMs: timeoutMs,
      mcpServers: cuaMcp ? [cuaMcp] : [],
      onUpdate: (update: AgentSessionUpdate) => {
        if (
          update.sessionUpdate === "agent_message_chunk" &&
          update.content?.type === "text" &&
          update.content.text
        ) {
          text += update.content.text;
          return;
        }
        if (
          update.sessionUpdate === "tool_call" ||
          update.sessionUpdate === "tool_call_update"
        ) {
          toolCalls.push({
            title: update.title ?? update.toolCallId,
            status: update.status ?? undefined,
          });
        }
      },
      onPermission: async (request) => {
        if (!autoApprove) return { outcome: "cancelled" };
        const optionId = pickAllowOption(request.options ?? []);
        return optionId
          ? { outcome: "selected", optionId }
          : { outcome: "cancelled" };
      },
    });

    // AGY brings its own catalogue, so only the node's own selection applies.
    const desired =
      node.model ||
      (provider.id === "agy"
        ? undefined
        : registeredProvider(node.llm_provider)?.default_model);
    if (desired) {
      // Use the id exactly as advertised by the engine; nothing is folded.
      const target =
        client.modelOptions.find(
          (m) => m.modelId === desired || m.name === desired,
        )?.modelId ??
        client.configOptions
          .find((o) => o.id === "model")
          ?.options.find((o) => o.value === desired || o.name === desired)
          ?.value ??
        desired;
      await client.setConfigOption("model", target);
    }
    const { stopReason } = await client.prompt(renderedPrompt);
    const summary = summarise(text) || `Agent turn finished (${stopReason})`;

    return {
      status: "done",
      conversation_id: client.sessionId,
      output: {
        text,
        stop_reason: stopReason,
        provider: provider.id,
        tool_calls: toolCalls,
      },
      summary,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      status: "failed",
      output: { error: message, provider: provider.id },
      summary: `ACP agent failed: ${message}`,
    };
  } finally {
    client?.close();
  }
}
