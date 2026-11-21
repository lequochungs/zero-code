import type {
  AgentConfigOption,
  AgentModelOption,
} from "#/workflow/core/agent-protocol";

export interface AgentConfigResponse {
  configOptions: AgentConfigOption[];
  /** Model×effort pairs; tells the UI which models expose reasoning. */
  models?: AgentModelOption[];
  /** Present when the agent could not be reached; the picker just hides. */
  error?: string;
  /** A short backend/network outage can clear without the user changing anything. */
  retryable?: boolean;
  llmProvider?: string;
  /** True when the engine approves tool requests without asking. */
  autoApprove?: boolean;
  /** True when the server kept the last known provider catalogue. */
  catalogStale?: boolean;
}

/**
 * The settings an ACP agent exposes. Codex takes an app-managed provider's
 * catalogue when one is configured; AGY always answers with the models it
 * reports itself. Otherwise the server probes the agent once and caches it.
 */
export async function fetchAgentConfig(
  provider: string,
  llmProvider?: string,
): Promise<AgentConfigResponse> {
  try {
    const response = await fetch(
      `/api/agent/config?provider=${encodeURIComponent(provider)}${llmProvider ? `&llm_provider=${encodeURIComponent(llmProvider)}` : ""}`,
      { signal: AbortSignal.timeout(20_000) },
    );
    let payload: AgentConfigResponse | undefined;
    try {
      payload = (await response.json()) as AgentConfigResponse;
    } catch {
      payload = undefined;
    }
    if (!response.ok) {
      const retryable =
        response.status === 408 ||
        response.status === 429 ||
        response.status >= 500;
      return {
        configOptions: [],
        models: [],
        error: retryable
          ? "Model catalog is temporarily unavailable. Reconnecting…"
          : (payload?.error ??
            `Could not load models (HTTP ${response.status}).`),
        retryable,
      };
    }
    return (
      payload ?? {
        configOptions: [],
        models: [],
        error: "The server returned an invalid model catalog.",
      }
    );
  } catch (cause) {
    return {
      configOptions: [],
      models: [],
      error:
        cause instanceof Error && cause.message
          ? `Could not reach the model catalog: ${cause.message}`
          : "Could not reach the model catalog.",
      retryable: true,
    };
  }
}
