import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { Duplex } from "node:stream";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createAuth, resolveAuthSecret } from "../src/workflow/runner/auth.ts";
import { attachAgentWebSocket } from "../src/workflow/runner/acp/socket.ts";
import { WorkflowExecutor } from "../src/workflow/runner/executor.ts";
import { createWorkflowHandler } from "../src/workflow/runner/server.ts";
import { WorkflowStore } from "../src/workflow/runner/store.ts";
import { attachTerminalWebSocket } from "../src/workflow/runner/terminal/socket.ts";
import { createWorkspaceHandler } from "../src/workflow/runner/workspace.ts";
import { WorkspaceRegistry } from "../src/workflow/runner/workspaces.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BUILD_DIR = path.join(ROOT, "build");

// A local `.env` keeps `npm start` working outside systemd.
try {
  process.loadEnvFile(path.join(ROOT, ".env"));
} catch {
  // No .env file: the environment is expected to be complete already.
}

const MIME_TYPES: Record<string, string> = {
  css: "text/css; charset=utf-8",
  html: "text/html; charset=utf-8",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript; charset=utf-8",
  json: "application/json; charset=utf-8",
  map: "application/json; charset=utf-8",
  png: "image/png",
  svg: "image/svg+xml",
  txt: "text/plain; charset=utf-8",
  webmanifest: "application/manifest+json; charset=utf-8",
  webp: "image/webp",
  woff: "font/woff",
  woff2: "font/woff2",
};

const INDEX_HTML = path.join(BUILD_DIR, "index.html");

async function serveFile(
  res: ServerResponse,
  file: string,
  cacheControl: string,
): Promise<boolean> {
  let info;
  try {
    info = await stat(file);
  } catch {
    return false;
  }
  if (!info.isFile()) return false;

  const extension = path.extname(file).slice(1).toLowerCase();
  res.writeHead(200, {
    "Content-Type": MIME_TYPES[extension] ?? "application/octet-stream",
    "Content-Length": info.size,
    "Cache-Control": cacheControl,
  });
  createReadStream(file).pipe(res);
  return true;
}

/** Serve a built asset, falling back to the SPA shell for app routes. */
async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
): Promise<boolean> {
  const method = (req.method ?? "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD") return false;

  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return false;
  }

  const relative = decoded.replace(/^\/+/, "");
  const candidate = path.resolve(BUILD_DIR, relative || "index.html");
  const insideBuild =
    candidate === BUILD_DIR || candidate.startsWith(`${BUILD_DIR}${path.sep}`);
  const immutable = relative.startsWith("assets/");

  if (
    insideBuild &&
    relative &&
    (await serveFile(
      res,
      candidate,
      immutable ? "public, max-age=31536000, immutable" : "no-cache",
    ))
  ) {
    return true;
  }

  // Client-side routes (chat, workflows, login…) all render the shell.
  if (!relative || !path.extname(relative)) {
    return serveFile(res, INDEX_HTML, "no-cache");
  }
  return false;
}

async function main(): Promise<void> {
  const port = Number.parseInt(process.env.PORT ?? "3001", 10);
  const host = process.env.HOST ?? "127.0.0.1";
  const dataDir = path.resolve(
    process.env.ZC_DATA_DIR ?? path.join(ROOT, ".zero-code"),
  );

  const auth = createAuth({
    usersFile: path.resolve(
      process.env.ZC_USERS_FILE ?? path.join(dataDir, "users.json"),
    ),
    secret: await resolveAuthSecret(
      path.join(dataDir, "auth-secret"),
      process.env.ZC_AUTH_SECRET,
    ),
    seedUsername: process.env.ZC_ADMIN_USER ?? "admin",
    seedPassword:
      process.env.ZC_ADMIN_PASSWORD ??
      (process.env.NODE_ENV === "production" ? undefined : "admin"),
    secureCookies: process.env.ZC_COOKIE_SECURE !== "0",
  });
  await auth.init();

  const registry = new WorkspaceRegistry({
    file: path.resolve(
      process.env.WORKSPACES_FILE ?? path.join(dataDir, "workspaces.json"),
    ),
    defaultRoot: process.env.ZC_WORKSPACE_ROOT ?? ROOT,
  });
  await registry.init();

  const store = new WorkflowStore(
    process.env.WORKFLOW_DB_PATH ?? path.join(ROOT, "workflows.db"),
  );
  const executor = new WorkflowExecutor({ store });
  const handleWorkflow = createWorkflowHandler({ store, executor });
  const handleWorkspace = createWorkspaceHandler({ registry });

  const server = createServer(async (req, res) => {
    try {
      if (await auth.handle(req, res)) return;
      if (!auth.allow(req, res)) return;

      if (
        (await handleWorkspace(req, res)) ||
        (await handleWorkflow(req, res))
      ) {
        return;
      }

      const pathname = new URL(req.url ?? "/", "http://localhost").pathname;
      if (await serveStatic(req, res, pathname)) return;

      res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("Not found");
    } catch (error) {
      console.error("[zero-code] request failed", error);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "application/json" });
      }
      res.end(JSON.stringify({ error: "Internal server error" }));
    }
  });

  const authorize = (request: IncomingMessage, socket: Duplex): boolean =>
    auth.allowUpgrade(request, socket);

  attachAgentWebSocket(server, { workspaces: registry, authorize });
  attachTerminalWebSocket(server, { workspaces: registry, authorize });

  server.listen(port, host, () => {
    console.log(`[zero-code] listening on http://${host}:${port}`);
  });

  const shutdown = () => {
    server.close(() => {
      store.close();
      process.exit(0);
    });
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

await main();
