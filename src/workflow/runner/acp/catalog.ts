import { homedir } from "node:os";
import type {
  AgentConfigOption,
  AgentModelOption,
  AgentProviderId,
} from "../../core/agent-protocol.ts";
import { AcpClient } from "./client.ts";
import { resolveAcpProvider } from "./providers.ts";

/** Settings change rarely; five minutes keeps spawns rare without going stale. */
const TTL_MS = 5 * 60_000;

export interface AgentCatalog {
  configOptions: AgentConfigOption[];
  /** Model×effort pairs, so the UI knows which models have reasoning levels. */
  models: AgentModelOption[];
}

const cache = new Map<string, { at: number; catalog: AgentCatalog }>();
const inFlight = new Map<string, Promise<AgentCatalog>>();

/**
 * Ask the agent which settings it offers (model, reasoning effort, approval
 * mode…) without starting a real conversation: spawn once, read `session/new`,
 * close the process, and serve the cached list afterwards.
 *
 * This is what lets the model picker list models before the first turn.
 */
export async function loadAgentConfigOptions(
  providerId: AgentProviderId | undefined,
): Promise<AgentCatalog> {
  const empty: AgentCatalog = { configOptions: [], models: [] };
  const provider = resolveAcpProvider(providerId ?? "codex");
  if (!provider) return empty;

  const cached = cache.get(provider.id);
  if (cached && Date.now() - cached.at < TTL_MS) return cached.catalog;

  const running = inFlight.get(provider.id);
  if (running) return running;

  const job = (async () => {
    let client: AcpClient | null = null;
    try {
      client = await AcpClient.start({
        provider,
        cwd: homedir(),
        requestTimeoutMs: 30_000,
        onPermission: async () => ({ outcome: "cancelled" as const }),
      });
      const catalog: AgentCatalog = {
        configOptions: client.configOptions,
        models: client.modelOptions,
      };
      if (catalog.configOptions.length > 0) {
        cache.set(provider.id, { at: Date.now(), catalog });
      }
      return catalog;
    } finally {
      client?.close();
    }
  })().finally(() => {
    inFlight.delete(provider.id);
  });

  inFlight.set(provider.id, job);
  return job;
}
