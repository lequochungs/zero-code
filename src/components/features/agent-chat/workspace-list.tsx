import { useEffect, useRef, useState } from "react";
import {
  Check,
  FileCode2,
  GitBranch,
  Loader2,
  MessageSquarePlus,
  Pencil,
  Trash2,
  X,
} from "lucide-react";
import type { WorkspaceSummary } from "#/api/workspaces";
import { cn } from "#/utils/utils";
import { ActivityDot, type WorkspaceActivity } from "./workspace-activity";

export interface WorkspaceListProps {
  workspaces: WorkspaceSummary[];
  loading?: boolean;
  activeId: string | null;
  activity?: WorkspaceActivity;
  onSelect: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onRemove: (id: string) => void;
  /** Open the Files tab for this workspace in the chat panel. */
  onOpenFiles?: (id: string) => void;
  /** Start a new chat in this workspace. */
  onNewChat?: (id: string) => void;
}

/**
 * The workspaces the app can work in, always on screen next to the nav.
 *
 * Rows are the primary way to move between folders; renaming happens in
 * place and removing asks for a confirmation in the row itself.
 */
export function WorkspaceList({
  workspaces,
  loading = false,
  activeId,
  activity,
  onSelect,
  onRename,
  onRemove,
  onOpenFiles,
  onNewChat,
}: WorkspaceListProps) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirming, setConfirming] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (renaming) inputRef.current?.select();
  }, [renaming]);

  const startRename = (workspace: WorkspaceSummary) => {
    setConfirming(null);
    setRenaming(workspace.id);
    setDraft(workspace.name);
  };

  const commitRename = () => {
    if (!renaming) return;
    const name = draft.trim();
    if (name && name !== workspaces.find((w) => w.id === renaming)?.name) {
      onRename(renaming, name);
    }
    setRenaming(null);
  };

  if (workspaces.length === 0 && loading) {
    return (
      <p className="flex items-center gap-2 px-2 py-2 text-[11px] leading-4 text-neutral-500">
        <Loader2 className="h-3 w-3 animate-spin" aria-hidden />
        Loading folders…
      </p>
    );
  }

  if (workspaces.length === 0) {
    return (
      <p className="px-2 py-2 text-[11px] leading-4 text-neutral-600">
        No folders yet. Add one to start a chat.
      </p>
    );
  }

  return (
    <ul className="space-y-0.5">
      {workspaces.map((workspace) => {
        const isActive = workspace.id === activeId;
        const isRenaming = renaming === workspace.id;
        const isConfirming = confirming === workspace.id;

        if (isRenaming) {
          return (
            <li key={workspace.id}>
              <form
                onSubmit={(event) => {
                  event.preventDefault();
                  commitRename();
                }}
                onBlur={(event) => {
                  // Commit when focus leaves the whole form, but not when it
                  // moves to Save or Cancel inside it.
                  if (!event.currentTarget.contains(event.relatedTarget)) {
                    commitRename();
                  }
                }}
                className="flex items-center gap-1 px-1.5 py-1"
              >
                <input
                  ref={inputRef}
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Escape") setRenaming(null);
                  }}
                  aria-label="Workspace name"
                  className="min-w-0 flex-1 rounded border border-emerald-500/50 bg-neutral-900 px-1.5 py-1 text-xs text-neutral-100 focus:outline-none"
                />
                <button
                  type="submit"
                  aria-label="Save name"
                  className="cursor-pointer rounded p-1 text-emerald-300 hover:bg-neutral-800"
                >
                  <Check className="h-3.5 w-3.5" />
                </button>
                <button
                  type="button"
                  aria-label="Cancel rename"
                  onClick={() => setRenaming(null)}
                  className="cursor-pointer rounded p-1 text-neutral-500 hover:bg-neutral-800"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              </form>
            </li>
          );
        }

        if (isConfirming) {
          return (
            <li key={workspace.id}>
              <div className="flex items-center gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 px-2 py-1.5">
                <span className="min-w-0 flex-1 truncate text-[11px] text-rose-200">
                  Remove {workspace.name}?
                </span>
                <button
                  type="button"
                  onClick={() => {
                    onRemove(workspace.id);
                    setConfirming(null);
                  }}
                  className="shrink-0 cursor-pointer rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-200 hover:bg-rose-500/30"
                >
                  Remove
                </button>
                <button
                  type="button"
                  onClick={() => setConfirming(null)}
                  className="shrink-0 cursor-pointer rounded px-1.5 py-0.5 text-[10px] text-neutral-400 hover:bg-neutral-800"
                >
                  Keep
                </button>
              </div>
            </li>
          );
        }

        return (
          <li key={workspace.id} className="group relative">
            <div
              className={cn(
                "relative flex items-start gap-1 rounded-lg py-1.5 pr-1 pl-2.5 transition-colors",
                isActive
                  ? "bg-neutral-800/80"
                  : "hover:bg-neutral-900 focus-within:bg-neutral-900",
              )}
            >
              {isActive ? (
                <span
                  aria-hidden
                  className="absolute top-1.5 bottom-1.5 left-0 w-0.5 rounded-full bg-emerald-400"
                />
              ) : null}

              <button
                type="button"
                onClick={() => onSelect(workspace.id)}
                aria-current={isActive ? "true" : undefined}
                title={workspace.path}
                className="min-w-0 flex-1 cursor-pointer text-left"
              >
                <span className="block truncate text-xs font-medium text-neutral-100">
                  {workspace.name}
                </span>
                <span className="mt-0.5 flex items-center gap-1 truncate text-[10px] text-neutral-500">
                  {workspace.branch ? (
                    <>
                      <GitBranch className="h-2.5 w-2.5 shrink-0" aria-hidden />
                      <span className="truncate">{workspace.branch}</span>
                    </>
                  ) : (
                    "No git repo"
                  )}
                </span>
              </button>

              <span className="mt-0.5 shrink-0">
                <ActivityDot
                  running={Boolean(activity?.[workspace.id]?.running)}
                  waiting={activity?.[workspace.id]?.permissions.length ?? 0}
                />
              </span>

              <span className="flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100">
                {onNewChat ? (
                  <button
                    type="button"
                    onClick={() => onNewChat(workspace.id)}
                    aria-label={`New chat in ${workspace.name}`}
                    title="New chat"
                    className="cursor-pointer rounded p-0.5 text-neutral-500 hover:bg-neutral-800 hover:text-emerald-300"
                  >
                    <MessageSquarePlus className="h-3 w-3" aria-hidden />
                  </button>
                ) : null}
                {onOpenFiles ? (
                  <button
                    type="button"
                    onClick={() => onOpenFiles(workspace.id)}
                    aria-label={`Open files in ${workspace.name}`}
                    title="Files"
                    className="cursor-pointer rounded p-0.5 text-neutral-500 hover:bg-neutral-800 hover:text-emerald-300"
                  >
                    <FileCode2 className="h-3 w-3" aria-hidden />
                  </button>
                ) : null}
                <button
                  type="button"
                  onClick={() => startRename(workspace)}
                  aria-label={`Rename ${workspace.name}`}
                  className="cursor-pointer rounded p-0.5 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
                >
                  <Pencil className="h-3 w-3" />
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setRenaming(null);
                    setConfirming(workspace.id);
                  }}
                  aria-label={`Remove ${workspace.name}`}
                  className="cursor-pointer rounded p-0.5 text-neutral-500 hover:bg-neutral-800 hover:text-rose-300"
                >
                  <Trash2 className="h-3 w-3" />
                </button>
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
