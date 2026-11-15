import { randomUUID } from "node:crypto";
import { mkdir, readFile, realpath, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import type { WorkspaceRecord } from "../core/workspace.ts";

const FILE_VERSION = 1;

/** A rejected workspace operation that maps onto an HTTP status. */
export class WorkspaceError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = "WorkspaceError";
  }
}

interface RegistryFile {
  version: number;
  workspaces: WorkspaceRecord[];
}

export function expandHome(input: string): string {
  if (input === "~") return homedir();
  if (input.startsWith("~/")) return path.join(homedir(), input.slice(2));
  return input;
}

function isRecord(value: unknown): value is WorkspaceRecord {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Partial<WorkspaceRecord>;
  return (
    typeof record.id === "string" &&
    typeof record.name === "string" &&
    typeof record.path === "string"
  );
}

export interface WorkspaceRegistryOptions {
  /** JSON file holding the list. */
  file: string;
  /** Folder registered automatically when no file exists yet. */
  defaultRoot?: string;
}

/**
 * File-backed list of workspaces.
 *
 * `init()` must run once before the sync `list()` / `get()` accessors are
 * used; the dev server awaits it before mounting any handler.
 */
export class WorkspaceRegistry {
  private readonly file: string;

  private readonly defaultRoot: string;

  private readonly workspaces: WorkspaceRecord[] = [];

  private initialized = false;

  constructor(options: WorkspaceRegistryOptions) {
    this.file = options.file;
    this.defaultRoot = path.resolve(options.defaultRoot ?? process.cwd());
  }

  async init(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;

    let raw: string | null = null;
    try {
      raw = await readFile(this.file, "utf8");
    } catch {
      raw = null;
    }

    if (raw !== null) {
      try {
        const parsed = JSON.parse(raw) as Partial<RegistryFile>;
        for (const entry of parsed.workspaces ?? []) {
          if (isRecord(entry)) this.workspaces.push(entry);
        }
      } catch {
        // A corrupt file should not brick the app: start from the default.
      }
      return;
    }

    // First run: register the checkout the server is running in.
    try {
      const record = await this.describe(this.defaultRoot, undefined);
      this.workspaces.push(record);
      await this.persist();
    } catch {
      // A missing default folder is not fatal; the user can add one.
    }
  }

  list(): WorkspaceRecord[] {
    return [...this.workspaces];
  }

  get(id: string | undefined): WorkspaceRecord | undefined {
    if (!id) return undefined;
    return this.workspaces.find((workspace) => workspace.id === id);
  }

  async add(input: {
    path: string;
    name?: string;
  }): Promise<{ workspace: WorkspaceRecord; created: boolean }> {
    const requested = expandHome(input.path.trim());
    if (!requested) {
      throw new WorkspaceError("A folder path is required.", 400);
    }

    const record = await this.describe(requested, input.name);
    const existing = this.workspaces.find(
      (workspace) => workspace.path === record.path,
    );
    if (existing) return { workspace: existing, created: false };

    this.workspaces.push(record);
    await this.persist();
    return { workspace: record, created: true };
  }

  async rename(id: string, name: string): Promise<WorkspaceRecord> {
    const workspace = this.get(id);
    if (!workspace) throw new WorkspaceError("Workspace not found.", 404);
    const trimmed = name.trim();
    if (!trimmed) throw new WorkspaceError("A name is required.", 400);
    workspace.name = trimmed.slice(0, 80);
    await this.persist();
    return workspace;
  }

  async remove(id: string): Promise<boolean> {
    const index = this.workspaces.findIndex((workspace) => workspace.id === id);
    if (index === -1) return false;
    this.workspaces.splice(index, 1);
    await this.persist();
    return true;
  }

  private async describe(
    requested: string,
    name: string | undefined,
  ): Promise<WorkspaceRecord> {
    const absolute = path.resolve(requested);
    let info;
    try {
      info = await stat(absolute);
    } catch {
      throw new WorkspaceError(`Folder not found: ${absolute}`, 404);
    }
    if (!info.isDirectory()) {
      throw new WorkspaceError(`Not a folder: ${absolute}`, 400);
    }

    // Symlinks would let the same checkout appear twice under two names.
    const resolved = await realpath(absolute);
    return {
      id: randomUUID(),
      name: name?.trim().slice(0, 80) || path.basename(resolved) || resolved,
      path: resolved,
      createdAt: new Date().toISOString(),
    };
  }

  private async persist(): Promise<void> {
    await mkdir(path.dirname(this.file), { recursive: true });
    const payload: RegistryFile = {
      version: FILE_VERSION,
      workspaces: this.workspaces,
    };
    await writeFile(this.file, `${JSON.stringify(payload, null, 2)}\n`, "utf8");
  }
}
