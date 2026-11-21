import { createHash } from "node:crypto";
import { registeredProvider } from "../provider-registry.ts";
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
  llmProvider?: string;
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
  llmProvider?: string,
): Promise<AgentCatalog> {
  const empty: AgentCatalog = { configOptions: [], models: [] };
  const provider = resolveAcpProvider(providerId ?? "codex", llmProvider);
  if (!provider) return empty;

  // AGY brings its own catalogue, so an app-owned provider never applies.
  const selected =
    provider.id === "agy" ? null : registeredProvider(llmProvider);
  const cacheKey = `${provider.id}:${createHash("sha256").update(JSON.stringify(selected)).digest("hex")}`;
  const cached = cache.get(cacheKey);
  if (cached && Date.now() - cached.at < TTL_MS) return cached.catalog;

  const running = inFlight.get(cacheKey);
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
        llmProvider: selected?.id ?? "native",
        configOptions: client.configOptions,
        models: client.modelOptions,
      };
      if (catalog.configOptions.length > 0) {
        cache.set(cacheKey, { at: Date.now(), catalog });
      }
      return catalog;
    } finally {
      client?.close();
    }
  })().finally(() => {
    inFlight.delete(cacheKey);
  });

  inFlight.set(cacheKey, job);
  return job;
}
