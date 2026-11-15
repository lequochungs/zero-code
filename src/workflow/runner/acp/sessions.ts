import type {
  AgentProviderId,
  AgentSessionSummary,
} from "../../core/agent-protocol.ts";
import { AcpClient } from "./client.ts";
import { listAcpProviders, resolveAcpProvider } from "./providers.ts";

export interface WorkspaceSessions {
  sessions: AgentSessionSummary[];
  /** One line per provider that could not answer. */
  errors: string[];
}

/**
 * Conversations the ACP agents already store for one folder.
 *
 * Each adapter owns its transcripts; this only reads their index. Providers
 * that fail are reported separately so one missing CLI does not hide the
 * other agent's history.
 */
export async function listWorkspaceSessions(
  cwd: string,
  providerId?: AgentProviderId,
): Promise<WorkspaceSessions> {
  const providers = (
    providerId ? [resolveAcpProvider(providerId)] : listAcpProviders()
  ).filter((provider) => provider !== null);
  if (providers.length === 0) {
    return { sessions: [], errors: ["No ACP agent is available."] };
  }

  const results = await Promise.allSettled(
    providers.map(async (provider) => {
      const sessions = await AcpClient.listSessions({ provider, cwd });
      return sessions.map((session) => ({
        sessionId: session.sessionId,
        title: session.title,
        updatedAt: session.updatedAt,
        provider: provider.id,
      }));
    }),
  );

  const sessions = results.flatMap((result) =>
    result.status === "fulfilled" ? result.value : [],
  );
  const errors = results.flatMap((result, index) =>
    result.status === "rejected"
      ? [
          `${providers[index].label}: ${
            result.reason instanceof Error
              ? result.reason.message
              : String(result.reason)
          }`,
        ]
      : [],
  );
  return { sessions, errors };
}
