import path from "node:path";
import { defineConfig } from "vite";
import type { Plugin } from "vite";
import { reactRouter } from "@react-router/dev/vite";
import tailwindcss from "@tailwindcss/vite";
import type { AgentWebSocketHost } from "./src/workflow/runner/acp/socket.ts";

/**
 * Serves the workflow engine REST API from the dev server, backed by the
 * SQLite store in `workflows.db` (override with `WORKFLOW_DB_PATH`).
 *
 * Also mounts `/ws/agent`, the bidirectional socket that streams an ACP agent
 * session (spawned over stdio) to the Agent Console in the canvas.
 */
function workflowEnginePlugin(): Plugin {
  return {
    name: "workflow-engine-api",
    apply: "serve",
    async configureServer(server) {
      const { WorkflowStore } = await import("./src/workflow/runner/store.ts");
      const { WorkflowExecutor } =
        await import("./src/workflow/runner/executor.ts");
      const { createWorkflowHandler } =
        await import("./src/workflow/runner/server.ts");
      const { createWorkspaceHandler } =
        await import("./src/workflow/runner/workspace.ts");
      const { attachAgentWebSocket } =
        await import("./src/workflow/runner/acp/socket.ts");
      const { attachTerminalWebSocket } =
        await import("./src/workflow/runner/terminal/socket.ts");
      const { WorkspaceRegistry } =
        await import("./src/workflow/runner/workspaces.ts");
      const { createAuth, resolveAuthSecret } =
        await import("./src/workflow/runner/auth.ts");

      const dataDir = path.resolve(process.cwd(), ".zero-code");
      const auth = createAuth({
        usersFile: path.resolve(
          process.env.ZC_USERS_FILE ?? path.join(dataDir, "users.json"),
        ),
        secret: await resolveAuthSecret(
          path.join(dataDir, "auth-secret"),
          process.env.ZC_AUTH_SECRET,
        ),
        seedUsername: process.env.ZC_ADMIN_USER ?? "admin",
        seedPassword: process.env.ZC_ADMIN_PASSWORD ?? "admin",
        secureCookies: false,
      });
      await auth.init();

      const registry = new WorkspaceRegistry({
        file:
          process.env.WORKSPACES_FILE ||
          path.resolve(process.cwd(), ".zero-code", "workspaces.json"),
        defaultRoot: process.cwd(),
      });
      await registry.init();

      if (server.httpServer) {
        attachAgentWebSocket(
          server.httpServer as unknown as AgentWebSocketHost,
          {
            workspaces: registry,
            authorize: (request, socket) => auth.allowUpgrade(request, socket),
          },
        );
        attachTerminalWebSocket(
          server.httpServer as unknown as Parameters<
            typeof attachTerminalWebSocket
          >[0],
          {
            workspaces: registry,
            authorize: (request, socket) => auth.allowUpgrade(request, socket),
          },
        );
      }

      const dbPath =
        process.env.WORKFLOW_DB_PATH ||
        path.resolve(process.cwd(), "workflows.db");
      const store = new WorkflowStore(dbPath);
      const executor = new WorkflowExecutor({ store });
      const handler = createWorkflowHandler({ store, executor });
      const workspaceHandler = createWorkspaceHandler({ registry });

      server.middlewares.use(async (req, res, next) => {
        try {
          if (await auth.handle(req, res)) return;
          if (!auth.allow(req, res)) return;
          const handled =
            (await workspaceHandler(
              req as Parameters<typeof workspaceHandler>[0],
              res as Parameters<typeof workspaceHandler>[1],
            )) ||
            (await handler(
              req as Parameters<typeof handler>[0],
              res as Parameters<typeof handler>[1],
            ));
          if (!handled) next();
        } catch {
          next();
        }
      });
    },
  };
}

export default defineConfig({
  plugins: [workflowEnginePlugin(), reactRouter(), tailwindcss()],
  resolve: {
    tsconfigPaths: true,
  },
  server: {
    port: Number.parseInt(process.env.PORT ?? "3001", 10),
    host: "127.0.0.1",
  },
});
