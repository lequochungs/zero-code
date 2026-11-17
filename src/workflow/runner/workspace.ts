import { execFile } from "node:child_process";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WorkspaceRecord } from "../core/workspace.ts";
import type { AgentProviderId } from "../core/agent-protocol.ts";
import { loadAgentConfigOptions } from "./acp/catalog.ts";
import { listWorkspaceSessions } from "./acp/sessions.ts";
import { listDirectories } from "./fs-browse.ts";
import { WorkspaceError, type WorkspaceRegistry } from "./workspaces.ts";

const execFileAsync = promisify(execFile);

const IGNORED_DIRECTORIES = new Set([
  "node_modules",
  ".git",
  "build",
  "dist",
  "coverage",
  ".react-router",
  ".next",
  ".vercel",
  ".tmp",
]);

const MAX_FILE_BYTES = 512 * 1024;
const MAX_LISTING_ENTRIES = 400;
const MAX_TREE_PATHS = 20_000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

/** Extensions we can hand back as a data URL for an inline preview. */
const IMAGE_MIME_TYPES: Record<string, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  bmp: "image/bmp",
  ico: "image/x-icon",
  avif: "image/avif",
};

export interface WorkspaceEntry {
  name: string;
  path: string;
  kind: "file" | "directory";
  size?: number;
}

/** Resolve a workspace-relative path, refusing escapes above the root. */
function resolveInsideRoot(root: string, requested: string): string | null {
  const clean = requested.startsWith(root)
    ? requested.slice(root.length).replace(/^\/+/, "")
    : requested.replace(/^\/+/, "");
  const target = path.resolve(root, clean || ".");
  const relative = path.relative(root, target);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return target;
}

function toWorkspacePath(root: string, absolute: string): string {
  return path.relative(root, absolute).split(path.sep).join("/");
}

async function listDirectory(
  root: string,
  requested: string,
): Promise<{ path: string; entries: WorkspaceEntry[] } | null> {
  const absolute = resolveInsideRoot(root, requested);
  if (!absolute) return null;

  const dirents = await readdir(absolute, { withFileTypes: true });
  const entries: WorkspaceEntry[] = [];

  for (const dirent of dirents) {
    if (dirent.isDirectory() && IGNORED_DIRECTORIES.has(dirent.name)) continue;
    const entryPath = path.join(absolute, dirent.name);
    const kind: WorkspaceEntry["kind"] = dirent.isDirectory()
      ? "directory"
      : "file";
    let size: number | undefined;
    if (kind === "file") {
      try {
        size = (await stat(entryPath)).size;
      } catch {
        continue;
      }
    }
    entries.push({
      name: dirent.name,
      path: toWorkspacePath(root, entryPath),
      kind,
      size,
    });
  }

  entries.sort((a, b) => {
    if (a.kind !== b.kind) return a.kind === "directory" ? -1 : 1;
    return a.name.localeCompare(b.name);
  });

  return {
    path: toWorkspacePath(root, absolute),
    entries: entries.slice(0, MAX_LISTING_ENTRIES),
  };
}

async function readWorkspaceFile(root: string, requested: string) {
  const absolute = resolveInsideRoot(root, requested);
  if (!absolute)
    return { status: 400 as const, body: { error: "Invalid path" } };

  const info = await stat(absolute);
  if (!info.isFile()) {
    return { status: 400 as const, body: { error: "Not a file" } };
  }

  const extension = path.extname(absolute).slice(1).toLowerCase();
  const imageMime = IMAGE_MIME_TYPES[extension];
  if (imageMime && info.size <= MAX_IMAGE_BYTES) {
    const buffer = await readFile(absolute);
    return {
      status: 200 as const,
      body: {
        path: toWorkspacePath(root, absolute),
        size: info.size,
        truncated: false,
        content: "",
        kind: "image" as const,
        mimeType: imageMime,
        dataUrl: `data:${imageMime};base64,${buffer.toString("base64")}`,
      },
    };
  }

  if (info.size > MAX_FILE_BYTES * 8) {
    return {
      status: 413 as const,
      body: {
        path: toWorkspacePath(root, absolute),
        size: info.size,
        truncated: false,
        content: "",
        kind: "binary" as const,
        error: "File is too large to preview",
      },
    };
  }

  const buffer = await readFile(absolute);
  if (buffer.includes(0)) {
    return {
      status: 415 as const,
      body: {
        path: toWorkspacePath(root, absolute),
        size: info.size,
        truncated: false,
        content: "",
        kind: "binary" as const,
        error: "Binary file",
      },
    };
  }

  return {
    status: 200 as const,
    body: {
      path: toWorkspacePath(root, absolute),
      size: info.size,
      truncated: buffer.byteLength > MAX_FILE_BYTES,
      content: buffer.subarray(0, MAX_FILE_BYTES).toString("utf8"),
      kind: "text" as const,
    },
  };
}

/**
 * Every previewable path in the workspace, as a flat list.
 *
 * Inside a git repository we ask git itself so `.gitignore` (and nested
 * ignore files) are respected for free; outside one we walk the tree and
 * skip the usual build/output directories. Output is capped so a huge
 * checkout cannot stall the panel.
 */
async function listWorkspacePaths(root: string): Promise<string[]> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["ls-files", "-z", "--cached", "--others", "--exclude-standard"],
      { cwd: root, maxBuffer: 32 * 1024 * 1024 },
    );
    const paths = stdout.split("\0").filter(Boolean);
    if (paths.length > 0) {
      return paths.sort((a, b) => a.localeCompare(b)).slice(0, MAX_TREE_PATHS);
    }
  } catch {
    // Not a git repository (or git is missing) — fall back to walking.
  }

  const collected: string[] = [];
  const walk = async (directory: string, depth: number): Promise<void> => {
    if (collected.length >= MAX_TREE_PATHS || depth > 16) return;
    const dirents = await readdir(directory, { withFileTypes: true });
    for (const dirent of dirents) {
      if (collected.length >= MAX_TREE_PATHS) return;
      if (dirent.isDirectory()) {
        if (IGNORED_DIRECTORIES.has(dirent.name)) continue;
        await walk(path.join(directory, dirent.name), depth + 1);
      } else if (dirent.isFile()) {
        collected.push(
          toWorkspacePath(root, path.join(directory, dirent.name)),
        );
      }
    }
  };
  await walk(root, 0);
  return collected.sort((a, b) => a.localeCompare(b));
}

interface GitChange {
  path: string;
  status: string;
}

async function gitStatus(root: string): Promise<GitChange[] | null> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["status", "--porcelain=v1", "-z"],
      { cwd: root, maxBuffer: 4 * 1024 * 1024 },
    );
    const changes: GitChange[] = [];
    const records = stdout.split("\0").filter(Boolean);
    for (const record of records) {
      const status = record.slice(0, 2).trim() || "??";
      const filePath = record.slice(3).trim();
      if (filePath) changes.push({ path: filePath, status });
    }
    return changes;
  } catch {
    return null;
  }
}

/** Current branch, or null when the folder is not a git checkout. */
async function gitBranch(root: string): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync(
      "git",
      ["rev-parse", "--abbrev-ref", "HEAD"],
      { cwd: root, maxBuffer: 1024 * 64, encoding: "utf8" },
    );
    const branch = stdout.trim();
    return branch && branch !== "HEAD" ? branch : null;
  } catch {
    return null;
  }
}

/** The committed (index, then HEAD) text of a file, or "" when unknown. */
async function gitOriginalText(
  root: string,
  requested: string,
): Promise<string> {
  for (const spec of [`:${requested}`, `HEAD:${requested}`]) {
    try {
      const { stdout } = await execFileAsync("git", ["show", spec], {
        cwd: root,
        maxBuffer: 8 * 1024 * 1024,
        encoding: "utf8",
      });
      return stdout;
    } catch {
      // Try the next revision.
    }
  }
  return "";
}

/**
 * Both sides of a file's change, ready for a side-by-side diff editor.
 *
 * `original` is the version git has recorded (index first, then HEAD) and
 * `modified` is what is on disk right now, so staged and unstaged edits
 * both show up.
 */
async function gitDiff(root: string, requested: string) {
  const absolute = resolveInsideRoot(root, requested);
  if (!absolute)
    return { status: 400 as const, body: { error: "Invalid path" } };

  const changes = (await gitStatus(root)) ?? [];
  const change = changes.find((candidate) => candidate.path === requested);

  let exists = true;
  try {
    const info = await stat(absolute);
    exists = info.isFile();
  } catch {
    exists = false;
  }

  const original = await gitOriginalText(root, requested);
  let modified = "";
  let binary = false;

  if (exists) {
    const file = await readWorkspaceFile(root, requested);
    if (file.status === 200 && file.body.kind === "text") {
      modified = file.body.content;
    } else {
      binary = true;
    }
  }

  const isUntracked = change?.status === "??" || (!original && exists);

  return {
    status: 200 as const,
    body: {
      path: requested,
      status: change?.status ?? (exists ? "??" : "D"),
      original: isUntracked ? "" : original,
      modified,
      binary,
      deleted: !exists,
      truncated:
        original.length > MAX_FILE_BYTES * 8 ||
        modified.length > MAX_FILE_BYTES,
    },
  };
}

export interface WorkspaceHandlerOptions {
  registry: WorkspaceRegistry;
}

/** Read a small JSON body; the workspace routes only accept tiny payloads. */
async function readJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buffer = chunk as Buffer;
    size += buffer.byteLength;
    if (size > 64 * 1024) throw new WorkspaceError("Body too large.", 413);
    chunks.push(buffer);
  }
  if (chunks.length === 0) return {};
  try {
    const parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return typeof parsed === "object" && parsed !== null
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    throw new WorkspaceError("Invalid JSON body.", 400);
  }
}

const ROUTE =
  /^\/api\/workspaces(?:\/([^/]+))?(?:\/(info|tree|files|file|raw|git|diff))?$/;

/**
 * Workspace API: the persisted list plus per-workspace reads.
 *
 * `GET/DELETE/PATCH /api/workspaces[/:id]` manage the list;
 * `GET /api/workspaces/:id/{info,tree,files,file,git,diff}` read one checkout;
 * `GET /api/fs/dirs?path=` lists one directory for the folder picker.
 * Every relative path is resolved against that workspace and escapes are
 * rejected.
 */
export function createWorkspaceHandler(options: WorkspaceHandlerOptions) {
  const { registry } = options;

  return async function handleWorkspaceRequest(
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<boolean> {
    const url = new URL(req.url ?? "/", "http://localhost");
    const method = (req.method ?? "GET").toUpperCase();

    const send = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };

    // Folder picker: one directory listing at a time, so the UI can browse
    // instead of asking people to type an absolute path.
    if (url.pathname === "/api/fs/dirs") {
      if (method !== "GET") {
        send(405, { error: "Method not allowed" });
        return true;
      }
      try {
        send(200, await listDirectories(url.searchParams.get("path")));
      } catch (error) {
        if (error instanceof WorkspaceError) {
          send(error.status, { error: error.message });
        } else {
          send(500, {
            error: error instanceof Error ? error.message : String(error),
          });
        }
      }
      return true;
    }

    // Session settings (models, reasoning effort…) so the UI can offer a
    // picker before the first turn starts.
    if (url.pathname === "/api/agent/config") {
      if (method !== "GET") {
        send(405, { error: "Method not allowed" });
        return true;
      }
      try {
        const catalog = await loadAgentConfigOptions(
          (url.searchParams.get("provider") ?? "codex") as AgentProviderId,
          url.searchParams.get("llm_provider") ?? undefined,
        );
        send(200, catalog);
      } catch (error) {
        // Not being able to reach the agent just hides the picker.
        send(200, {
          configOptions: [],
          models: [],
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return true;
    }

    // Stored conversations for the sidebar. Each ACP agent owns its
    // transcripts; this only reads their indexes for one folder.
    if (url.pathname === "/api/agent/sessions") {
      if (method !== "GET") {
        send(405, { error: "Method not allowed" });
        return true;
      }
      const workspace = registry.get(url.searchParams.get("workspaceId") ?? "");
      if (!workspace) {
        send(404, { error: "Workspace not found" });
        return true;
      }
      try {
        const result = await listWorkspaceSessions(workspace.path);
        send(200, result);
      } catch (error) {
        send(500, {
          error: error instanceof Error ? error.message : String(error),
        });
      }
      return true;
    }

    const match = ROUTE.exec(url.pathname);
    if (!match) return false;

    const [, rawId, action] = match;
    const workspace = rawId
      ? registry.get(decodeURIComponent(rawId))
      : undefined;

    try {
      // ---- collection ------------------------------------------------------
      if (!rawId) {
        if (method === "GET") {
          // Branch is cheap per checkout and lets the switcher show where
          // each workspace sits without a second round trip.
          const workspaces = await Promise.all(
            registry.list().map(async (workspace) => ({
              ...workspace,
              branch: await gitBranch(workspace.path),
            })),
          );
          send(200, { workspaces });
          return true;
        }
        if (method === "POST") {
          const body = await readJsonBody(req);
          const result = await registry.add({
            path: String(body.path ?? ""),
            name: typeof body.name === "string" ? body.name : undefined,
          });
          send(result.created ? 201 : 200, result);
          return true;
        }
        send(405, { error: "Method not allowed" });
        return true;
      }

      // ---- item ------------------------------------------------------------
      if (!workspace) {
        send(404, { error: "Workspace not found" });
        return true;
      }

      if (!action) {
        if (method === "GET") {
          send(200, { workspace });
          return true;
        }
        if (method === "PATCH") {
          const body = await readJsonBody(req);
          const renamed = await registry.rename(
            workspace.id,
            String(body.name ?? ""),
          );
          send(200, { workspace: renamed });
          return true;
        }
        if (method === "DELETE") {
          const removed = await registry.remove(workspace.id);
          send(removed ? 200 : 404, { removed });
          return true;
        }
        send(405, { error: "Method not allowed" });
        return true;
      }

      if (method !== "GET") {
        send(405, { error: "Method not allowed" });
        return true;
      }

      const root = workspace.path;
      const summary = (extra: Record<string, unknown> = {}) => ({
        id: workspace.id,
        name: workspace.name,
        root,
        ...extra,
      });

      switch (action) {
        case "info":
          send(200, summary());
          return true;

        case "tree": {
          const listing = await listDirectory(
            root,
            url.searchParams.get("path") ?? "",
          );
          if (!listing) {
            send(400, { error: "Invalid path" });
            return true;
          }
          send(200, summary(listing));
          return true;
        }

        case "files":
          send(200, summary({ paths: await listWorkspacePaths(root) }));
          return true;

        case "file": {
          const file = await readWorkspaceFile(
            root,
            url.searchParams.get("path") ?? "",
          );
          send(file.status, file.body);
          return true;
        }

        case "raw": {
          const rawParam = (url.searchParams.get("path") ?? "")
            .trim()
            .replace(/^file:\/\//i, "");
          if (!rawParam) {
            send(400, { error: "Missing path" });
            return true;
          }
          const candidates: string[] = [];
          const inRoot = resolveInsideRoot(root, rawParam);
          if (inRoot) candidates.push(inRoot);
          if (rawParam.startsWith("/home/cua/workspace/")) {
            const vmHome = path.resolve(
              process.env.ZC_DATA_DIR ?? path.join(process.cwd(), ".zero-code"),
              "vm-home",
            );
            const inVm = resolveInsideRoot(
              vmHome,
              rawParam.slice("/home/cua/workspace/".length),
            );
            if (inVm) candidates.push(inVm);
          }
          if (rawParam.startsWith("/tmp/")) {
            const ext = path.extname(rawParam).slice(1).toLowerCase();
            if (IMAGE_MIME_TYPES[ext]) {
              const inTmp = resolveInsideRoot(
                "/tmp",
                rawParam.slice("/tmp/".length),
              );
              if (inTmp) candidates.push(inTmp);
            }
          }
          for (const candidate of candidates) {
            try {
              const info = await stat(candidate);
              if (!info.isFile() || info.size > 50 * 1024 * 1024) continue;
              const ext = path.extname(candidate).slice(1).toLowerCase();
              const mime = IMAGE_MIME_TYPES[ext] ?? "application/octet-stream";
              const bytes = await readFile(candidate);
              res.writeHead(200, {
                "Content-Type": mime,
                "Cache-Control": "no-cache",
              });
              res.end(bytes);
              return true;
            } catch {
              continue;
            }
          }
          send(404, { error: "File not found" });
          return true;
        }

        case "git": {
          const changes = await gitStatus(root);
          send(
            200,
            summary({
              available: changes !== null,
              changes: changes ?? [],
              branch: await gitBranch(root),
            }),
          );
          return true;
        }

        case "diff": {
          const diff = await gitDiff(root, url.searchParams.get("path") ?? "");
          send(diff.status, diff.body);
          return true;
        }

        default:
          send(404, { error: "Unknown action" });
          return true;
      }
    } catch (error) {
      if (error instanceof WorkspaceError) {
        send(error.status, { error: error.message });
        return true;
      }
      send(500, {
        error: error instanceof Error ? error.message : String(error),
      });
      return true;
    }
  };
}

/** Resolve the checkout a record points at, or null when it vanished. */
export function resolveWorkspaceRoot(
  workspace: WorkspaceRecord | undefined,
): string | null {
  if (!workspace) return null;
  return path.resolve(workspace.path);
}
