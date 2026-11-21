import { providerEngineEnv } from "../provider-registry.ts";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";
import type { AgentProviderId } from "../../core/agent-protocol.ts";

export interface AcpProvider {
  id: Exclude<AgentProviderId, "simulate">;
  label: string;
  command: string;
  args: string[];
  env?: Record<string, string>;
}

/**
 * Pinned to a release that satisfies the repository's 7-day release-age
 * policy. Bump deliberately after the minimum age has passed.
 */
const CODEX_ACP_PACKAGE = "@agentclientprotocol/codex-acp@2.5.0";

const PROVIDERS: Record<Exclude<AgentProviderId, "simulate">, AcpProvider> = {
  codex: {
    id: "codex",
    label: "Codex (ACP)",
    command: "npx",
    args: ["-y", CODEX_ACP_PACKAGE],
    /**
     * Start in "Full access" instead of the adapter's default "Auto review".
     *
     * Auto review resolves each escalation with the guardian reviewer, which
     * asks the model for structured output (`text.format`). Bridges that only
     * implement part of the Responses API reject that field, so every approval
     * — a write outside the workspace, an MCP tool call — failed before the
     * user ever saw a prompt. Full access keeps approvals off; the mode picker
     * in the chat settings can tighten a session to workspace-write (approvals
     * reach this app's permission UI) or read-only.
     */
    env: {
      // Operators can still pin a different preset; the default is unlocked
      // because the alternatives depend on a working approval reviewer.
      INITIAL_AGENT_MODE:
        process.env.INITIAL_AGENT_MODE?.trim() || "agent-full-access",
    },
  },
  agy: {
    id: "agy",
    label: "AGY (ACP)",
    command: "agy",
    // Antigravity's documented ACP registration: `agy` with the single
    // argument `acp`. Everything else (agent, tools, sign-in, settings) comes
    // from the CLI itself.
    args: ["acp"],
  },
};

/**
 * Resolve a bare command name against the running Node installation's `bin`
 * directory first, then `~/.local/bin`.
 *
 * The dev server may run with a `PATH` that predates the Node version manager
 * shim, which makes `spawn("npx")` fail with ENOENT even though the user's
 * shell can find it. Looking next to `process.execPath` keeps the agent and
 * the server on the same Node toolchain. `agy` installs into `~/.local/bin`,
 * which a GUI-launched server often omits from `PATH`.
 */
function resolveCommand(command: string): string {
  if (command.includes("/") || path.isAbsolute(command)) return command;
  const nodeBin = path.join(path.dirname(process.execPath), command);
  if (existsSync(nodeBin)) return nodeBin;
  const localBin = path.join(homedir(), ".local", "bin", command);
  return existsSync(localBin) ? localBin : command;
}

/**
 * AGY runs in full-permission mode by default: Antigravity documents
 * `--dangerously-skip-permissions` as the way to skip prompts entirely (and asks
 * for a sandbox or a disposable environment). `AGY_ACP_SKIP_PERMISSIONS=0`
 * opts out and lets AGY's own permission preset decide.
 */
function agySkipsPermissions(): boolean {
  const raw = (process.env.AGY_ACP_SKIP_PERMISSIONS ?? "").trim().toLowerCase();
  return !["0", "false", "no", "off"].includes(raw);
}

/**
 * Resolve a provider preset. `WORKFLOW_ACP_<ID>_CMD` overrides the command,
 * e.g. `WORKFLOW_ACP_CODEX_CMD="codex-acp --log-level debug"`.
 */
export function resolveAcpProvider(
  id: AgentProviderId | undefined,
  llmProvider?: string,
  model?: string,
): AcpProvider | null {
  if (!id || id === "simulate") return null;
  const preset = PROVIDERS[id];
  if (!preset) return null;
  const base = {
    ...preset,
    env: { ...preset.env, ...providerEngineEnv(id, llmProvider, model) },
  };

  const override = process.env[`WORKFLOW_ACP_${id.toUpperCase()}_CMD`]?.trim();
  if (!override) {
    const extra = id === "agy" ? (process.env.AGY_ACP_ARGS ?? "") : "";
    const fullPermission =
      id === "agy" && agySkipsPermissions()
        ? ["--dangerously-skip-permissions"]
        : [];
    return {
      ...base,
      command: resolveCommand(base.command),
      args: [
        ...base.args,
        ...fullPermission,
        ...extra.split(/\s+/).filter(Boolean),
      ],
    };
  }

  const [command, ...args] = override.split(/\s+/).filter(Boolean);
  if (!command) return { ...base, command: resolveCommand(base.command) };
  return { ...base, command: resolveCommand(command), args };
}

export function listAcpProviders(): AcpProvider[] {
  return Object.values(PROVIDERS);
}
