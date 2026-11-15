import { readdir, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { WorkspaceError, expandHome } from "./workspaces.ts";

export interface BrowseEntry {
  name: string;
  path: string;
  /** True when the folder looks like a git checkout. */
  isRepo: boolean;
}

export interface BrowseListing {
  /** Absolute, symlink-resolved folder that was listed. */
  path: string;
  /** Parent folder, or null at the filesystem root. */
  parent: string | null;
  /** Home folder, so the picker can offer a way back. */
  home: string;
  entries: BrowseEntry[];
  /** True when the folder held more sub-folders than are returned. */
  truncated: boolean;
}

const MAX_ENTRIES = 300;

/**
 * Noise that is never a project root and can hold thousands of entries.
 * Everything else — including dot folders — stays browsable.
 */
const SKIPPED = new Set(["node_modules", ".git"]);

async function isRepo(candidate: string): Promise<boolean> {
  try {
    await stat(path.join(candidate, ".git"));
    return true;
  } catch {
    return false;
  }
}

/**
 * List the folders inside one directory so the UI can offer a picker
 * instead of a text box. Hidden folders come last; `node_modules` and
 * `.git` are skipped because they are neither useful nor small.
 */
export async function listDirectories(
  requested: string | null,
): Promise<BrowseListing> {
  const home = homedir();
  const target = path.resolve(expandHome((requested ?? "").trim() || home));

  let resolved: string;
  try {
    resolved = await realpath(target);
    const info = await stat(resolved);
    if (!info.isDirectory()) {
      throw new WorkspaceError(`"${target}" is a file, not a folder.`, 400);
    }
  } catch (error) {
    if (error instanceof WorkspaceError) throw error;
    throw new WorkspaceError(`Cannot open "${target}".`, 404);
  }

  let dirents;
  try {
    dirents = await readdir(resolved, { withFileTypes: true });
  } catch {
    throw new WorkspaceError(`Cannot read "${resolved}".`, 403);
  }

  const names = dirents
    .filter((dirent) => dirent.isDirectory() && !SKIPPED.has(dirent.name))
    .map((dirent) => dirent.name)
    .sort((a, b) => {
      const aHidden = a.startsWith(".");
      const bHidden = b.startsWith(".");
      if (aHidden !== bHidden) return aHidden ? 1 : -1;
      return a.localeCompare(b, undefined, { sensitivity: "base" });
    });

  const shown = names.slice(0, MAX_ENTRIES);
  const entries = await Promise.all(
    shown.map(async (name) => {
      const full = path.join(resolved, name);
      return { name, path: full, isRepo: await isRepo(full) };
    }),
  );

  const parent = path.dirname(resolved);

  return {
    path: resolved,
    parent: parent === resolved ? null : parent,
    home,
    entries,
    truncated: names.length > shown.length,
  };
}
