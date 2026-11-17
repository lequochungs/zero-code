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
    if (!response.ok) return { configOptions: [], models: [] };
    return (await response.json()) as AgentConfigResponse;
  } catch {
    return { configOptions: [], models: [] };
  }
}
