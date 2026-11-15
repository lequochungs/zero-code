import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronsUpDown,
  FolderGit2,
  FolderPlus,
  GitBranch,
  Trash2,
} from "lucide-react";
import type { WorkspaceSummary } from "#/api/workspaces";
import { cn } from "#/utils/utils";
import { ActivityDot, type WorkspaceActivity } from "./workspace-activity";

export interface WorkspaceSwitcherProps {
  workspaces: WorkspaceSummary[];
  activeId: string | null;
  activity?: WorkspaceActivity;
  onSelect: (id: string) => void;
  onAdd: () => void;
  onRemove: (id: string) => void;
}

/**
 * Dropdown listing every registered checkout. Removing asks for a second
 * click on the same row so a stray click cannot drop a workspace.
 */
export function WorkspaceSwitcher({
  workspaces,
  activeId,
  activity,
  onSelect,
  onAdd,
  onRemove,
}: WorkspaceSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState<string | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const active = workspaces.find((workspace) => workspace.id === activeId);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
        setConfirming(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        setConfirming(null);
      }
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div ref={containerRef} className="relative min-w-0">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="menu"
        aria-expanded={open}
        className="flex max-w-full cursor-pointer items-center gap-2 rounded-lg border border-neutral-800 bg-neutral-900/60 px-2.5 py-1.5 text-left hover:border-neutral-700"
      >
        <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-neutral-800/80">
          <FolderGit2 className="h-3.5 w-3.5 text-emerald-300" aria-hidden />
        </span>
        <span className="min-w-0">
          <span className="flex items-center gap-1.5 truncate text-xs font-medium text-neutral-100">
            <span className="truncate">
              {active?.name ?? "Select a workspace"}
            </span>
            {active ? (
              <ActivityDot
                running={Boolean(activity?.[active.id]?.running)}
                waiting={activity?.[active.id]?.permissions.length ?? 0}
              />
            ) : null}
          </span>
          <span className="block truncate font-mono text-[10px] text-neutral-500">
            {active?.path ?? "No folder selected"}
          </span>
        </span>
        <ChevronsUpDown
          className="ml-1 h-3.5 w-3.5 shrink-0 text-neutral-500"
          aria-hidden
        />
      </button>

      {open ? (
        <div
          role="menu"
          className="absolute top-full left-0 z-40 mt-2 w-[min(28rem,80vw)] overflow-hidden rounded-xl border border-neutral-800 bg-neutral-950 shadow-2xl"
        >
          <p className="border-b border-neutral-800/80 px-3 py-2 text-[10px] font-semibold tracking-wide text-neutral-500 uppercase">
            Workspaces
          </p>

          <ul className="max-h-72 overflow-y-auto py-1">
            {workspaces.map((workspace) => {
              const isActive = workspace.id === activeId;
              const isConfirming = confirming === workspace.id;
              return (
                <li key={workspace.id}>
                  <div
                    className={cn(
                      "group flex items-center gap-2 px-2 py-1.5",
                      isActive ? "bg-neutral-900" : "hover:bg-neutral-900/60",
                    )}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      onClick={() => {
                        onSelect(workspace.id);
                        setOpen(false);
                      }}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                    >
                      <span className="flex h-4 w-4 shrink-0 items-center justify-center">
                        {isActive ? (
                          <Check
                            className="h-3.5 w-3.5 text-emerald-400"
                            aria-hidden
                          />
                        ) : null}
                      </span>
                      <span className="min-w-0">
                        <span className="flex items-center gap-1.5 truncate text-xs text-neutral-200">
                          <span className="truncate">{workspace.name}</span>
                          <ActivityDot
                            running={Boolean(activity?.[workspace.id]?.running)}
                            waiting={
                              activity?.[workspace.id]?.permissions.length ?? 0
                            }
                          />
                        </span>
                        <span className="flex items-center gap-1 truncate font-mono text-[10px] text-neutral-600">
                          {workspace.branch ? (
                            <>
                              <GitBranch
                                className="h-2.5 w-2.5 shrink-0"
                                aria-hidden
                              />
                              {workspace.branch} ·{" "}
                            </>
                          ) : null}
                          {workspace.path}
                        </span>
                      </span>
                    </button>

                    {isConfirming ? (
                      <span className="flex shrink-0 items-center gap-1">
                        <button
                          type="button"
                          onClick={() => {
                            onRemove(workspace.id);
                            setConfirming(null);
                            setOpen(false);
                          }}
                          className="cursor-pointer rounded bg-rose-500/20 px-1.5 py-0.5 text-[10px] text-rose-300 hover:bg-rose-500/30"
                        >
                          Remove
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirming(null)}
                          className="cursor-pointer rounded px-1.5 py-0.5 text-[10px] text-neutral-400 hover:bg-neutral-800"
                        >
                          Cancel
                        </button>
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => setConfirming(workspace.id)}
                        aria-label={`Remove ${workspace.name}`}
                        className="shrink-0 cursor-pointer rounded p-1 text-neutral-700 opacity-0 transition-opacity group-hover:opacity-100 hover:bg-neutral-800 hover:text-rose-300 focus-visible:opacity-100"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>

          <button
            type="button"
            onClick={() => {
              setOpen(false);
              onAdd();
            }}
            className="flex w-full cursor-pointer items-center gap-2 border-t border-neutral-800/80 px-3 py-2.5 text-xs text-neutral-300 hover:bg-neutral-900"
          >
            <FolderPlus className="h-3.5 w-3.5 text-emerald-300" aria-hidden />
            Add a folder…
          </button>
        </div>
      ) : null}
    </div>
  );
}
