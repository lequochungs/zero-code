import { useCallback, useEffect, useRef, useState } from "react";
import {
  ArrowUp,
  ChevronRight,
  Folder,
  FolderPlus,
  Home,
  Search,
  X,
} from "lucide-react";
import { listFolders, type BrowseListing } from "#/api/workspaces";

export interface AddWorkspaceDialogProps {
  open: boolean;
  onClose: () => void;
  /** Resolves with an error message, or null on success. */
  onSubmit: (input: { path: string; name?: string }) => Promise<string | null>;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Show the home folder as `~` so long paths stay readable. */
function shortcutPath(absolute: string, home: string | undefined): string {
  if (!home) return absolute;
  if (absolute === home) return "~";
  if (absolute.startsWith(`${home}/`)) return `~${absolute.slice(home.length)}`;
  return absolute;
}

function folderName(target: string): string {
  const trimmed = target.replace(/\/+$/, "");
  const parts = trimmed.split("/");
  return parts[parts.length - 1] || trimmed || "folder";
}

/**
 * Pick a folder by clicking through the filesystem — typing a path is
 * possible but never required. The listing comes from `GET /api/fs/dirs`,
 * one directory at a time, so huge trees are never scanned up front.
 */
export function AddWorkspaceDialog({
  open,
  onClose,
  onSubmit,
}: AddWorkspaceDialogProps) {
  const [listing, setListing] = useState<BrowseListing | null>(null);
  const [pathValue, setPathValue] = useState("");
  const [filter, setFilter] = useState("");
  const [name, setName] = useState("");
  const [loading, setLoading] = useState(false);
  const [browseError, setBrowseError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const pathRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async (target: string) => {
    setLoading(true);
    setBrowseError(null);
    try {
      const next = await listFolders(target);
      setListing(next);
      setPathValue(shortcutPath(next.path, next.home));
      setFilter("");
    } catch (loadError) {
      setBrowseError(errorText(loadError));
      setPathValue(target);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return undefined;
    setName("");
    setError(null);
    setSaving(false);
    setListing(null);
    setFilter("");
    void load("");
    // Select the path so typing replaces it instead of appending.
    const timer = setTimeout(() => pathRef.current?.select(), 60);
    return () => clearTimeout(timer);
  }, [open, load]);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, onClose]);

  if (!open) return null;

  const entries = listing?.entries ?? [];
  const needle = filter.trim().toLowerCase();
  const visible = needle
    ? entries.filter((entry) => entry.name.toLowerCase().includes(needle))
    : entries;
  const home = listing?.home;

  const submit = async () => {
    const path = pathValue.trim();
    if (!path || saving) return;
    setSaving(true);
    setError(null);
    const message = await onSubmit({
      path,
      name: name.trim() || undefined,
    });
    setSaving(false);
    if (message) {
      setError(message);
      return;
    }
    onClose();
  };

  const atHome = Boolean(home) && listing?.path === home;
  const chosen = pathValue && !atHome ? folderName(pathValue) : "";

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 px-4"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="add-workspace-title"
        className="flex max-h-[90vh] w-full max-w-xl flex-col rounded-2xl border border-neutral-800 bg-neutral-950 p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-2">
            <FolderPlus className="h-4 w-4 text-emerald-300" aria-hidden />
            <h2
              id="add-workspace-title"
              className="text-sm font-semibold text-neutral-100"
            >
              Add a folder
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close"
            className="cursor-pointer rounded p-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <p className="mt-1.5 text-xs leading-5 text-neutral-500">
          Click through to the folder you want. The agent, the file tree and the
          terminal all work inside it.
        </p>

        {/* Current folder: editable for pasting, but browsing is the default. */}
        <div className="mt-3 flex items-center gap-1 rounded-lg border border-neutral-800 bg-neutral-900 py-1 pr-1 pl-1.5 focus-within:border-emerald-500/50">
          <button
            type="button"
            onClick={() => void load(listing?.parent ?? "")}
            disabled={!listing?.parent}
            aria-label="Up one folder"
            title="Up one folder"
            className="cursor-pointer rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100 disabled:cursor-not-allowed disabled:opacity-40"
          >
            <ArrowUp className="h-3.5 w-3.5" />
          </button>
          <input
            ref={pathRef}
            value={pathValue}
            onChange={(event) => setPathValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                void load(pathValue);
              }
            }}
            aria-label="Folder path"
            spellCheck={false}
            placeholder="~/Development/my-project"
            className="min-w-0 flex-1 bg-transparent px-1 font-mono text-[11px] text-neutral-200 placeholder:text-neutral-600 focus:outline-none"
          />
          <button
            type="button"
            onClick={() => void load(listing?.home ?? "")}
            aria-label="Home folder"
            title="Home folder"
            className="cursor-pointer rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
          >
            <Home className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="mt-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-lg border border-neutral-800">
          <div className="flex items-center gap-1.5 border-b border-neutral-800/80 px-2 py-1.5">
            <Search className="h-3 w-3 shrink-0 text-neutral-600" aria-hidden />
            <input
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
              aria-label="Filter folders"
              placeholder="Filter folders"
              className="min-w-0 flex-1 bg-transparent text-[11px] text-neutral-200 placeholder:text-neutral-600 focus:outline-none"
            />
            {listing?.truncated ? (
              <span className="shrink-0 text-[10px] text-neutral-600">
                first 300
              </span>
            ) : null}
          </div>

          <div className="h-56 overflow-y-auto">
            {browseError ? (
              <p className="px-3 py-3 text-[11px] leading-5 text-rose-300">
                {browseError}
              </p>
            ) : loading && entries.length === 0 ? (
              <p className="px-3 py-3 text-[11px] text-neutral-500">Loading…</p>
            ) : visible.length === 0 ? (
              <p className="px-3 py-3 text-[11px] text-neutral-500">
                No folders inside this one.
              </p>
            ) : (
              visible.map((entry) => (
                <button
                  key={entry.path}
                  type="button"
                  onClick={() => void load(entry.path)}
                  className="group flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left text-xs hover:bg-neutral-800/70"
                >
                  <Folder
                    className="h-3.5 w-3.5 shrink-0 text-amber-300/80"
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate text-neutral-200">
                    {entry.name}
                  </span>
                  {entry.isRepo ? (
                    <span className="shrink-0 rounded bg-emerald-500/10 px-1.5 py-0.5 text-[10px] text-emerald-300">
                      git
                    </span>
                  ) : null}
                  <ChevronRight
                    className="h-3 w-3 shrink-0 text-neutral-600 opacity-0 group-hover:opacity-100"
                    aria-hidden
                  />
                </button>
              ))
            )}
          </div>
        </div>

        <form
          className="mt-3 space-y-2.5"
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <label className="block">
            <span className="mb-1 block text-[11px] font-medium text-neutral-400">
              Name <span className="text-neutral-600">(optional)</span>
            </span>
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={chosen || "my-project"}
              className="w-full rounded-lg border border-neutral-800 bg-neutral-900 px-3 py-1.5 text-xs text-neutral-100 placeholder:text-neutral-600 focus:border-emerald-500/60 focus:outline-none"
            />
          </label>

          {error ? (
            <p
              role="alert"
              className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300"
            >
              {error}
            </p>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <p className="min-w-0 truncate text-[10px] text-neutral-600">
              {shortcutPath(pathValue, home) || "No folder selected"}
            </p>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="cursor-pointer rounded-lg px-3 py-1.5 text-xs text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!pathValue.trim() || saving}
                className="cursor-pointer rounded-lg bg-emerald-500 px-3.5 py-1.5 text-xs font-semibold text-neutral-950 hover:bg-emerald-400 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {saving ? "Adding…" : chosen ? `Add ${chosen}` : "Add folder"}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
