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
  llmProvider?: string;
  /** True when the server kept the last known provider catalogue. */
  catalogStale?: boolean;
}

/**
 * The settings an ACP agent exposes (model, reasoning effort…). The server
 * probes the agent once and caches the answer, so this is cheap after the
 * first call.
 */
export async function fetchAgentConfig(
  provider: string,
  llmProvider?: string,
): Promise<AgentConfigResponse> {
  try {
    const response = await fetch(
      `/api/agent/config?provider=${encodeURIComponent(provider)}${llmProvider ? `&llm_provider=${encodeURIComponent(llmProvider)}` : ""}`,
    );
    let payload: AgentConfigResponse | undefined;
    try {
      payload = (await response.json()) as AgentConfigResponse;
    } catch {
      payload = undefined;
    }
    if (!response.ok) {
      return {
        configOptions: [],
        models: [],
        error:
          payload?.error ?? `Could not load models (HTTP ${response.status}).`,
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
    };
  }
}
