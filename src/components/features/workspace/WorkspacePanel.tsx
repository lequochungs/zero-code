import React, { useEffect, useMemo, useState } from "react";
import {
  Copy,
  FileCode2,
  GitBranch,
  Monitor,
  Plus,
  RefreshCw,
  Search,
  SquareTerminal,
  X,
} from "lucide-react";
import { toast } from "react-hot-toast";
import {
  fetchGitChanges,
  fetchWorkspacePaths,
  type GitChange,
} from "#/api/workspaces";
import { useWorkspacePanelStore } from "#/stores/workspace-panel-store";
import { cn } from "#/utils/utils";
import { DiffChangeList } from "../diff-viewer/diff-change-list";
import {
  AgentChangesPane,
  useAgentChangeCount,
} from "../diff-viewer/agent-changes-pane";
import {
  FileContentViewer,
  type FileViewMode,
} from "../files-tab/file-content-viewer";
import { FileTreeView } from "../files-tab/file-tree-view";
import { SegmentedToggle } from "../files-tab/segmented-toggle";
import { CuaScreenPane } from "../cua/cua-screen-pane";

const TerminalPane = React.lazy(() =>
  import("../terminal/terminal-pane").then((module) => ({
    default: module.TerminalPane,
  })),
);

type WorkspaceTab = "files" | "changes" | "terminal" | "screen";

/**
 * Where the Changes tab reads from: the agent's own edits for the newest
 * turn or the whole conversation, or git's view of the working tree.
 */
type ChangesSource = "turn" | "session" | "git";

const CHANGES_SOURCES: { value: ChangesSource; label: string }[] = [
  { value: "turn", label: "Turn" },
  { value: "session", label: "Session" },
  { value: "git", label: "Git" },
];

const TABS: { value: WorkspaceTab; label: string; icon: typeof FileCode2 }[] = [
  { value: "files", label: "Files", icon: FileCode2 },
  { value: "changes", label: "Changes", icon: GitBranch },
  { value: "terminal", label: "Terminal", icon: SquareTerminal },
  { value: "screen", label: "Desktop", icon: Monitor },
];

interface PanelState {
  /** Core tab that is showing when no file tab is active. */
  tab: WorkspaceTab;
  /** Core tabs that are open; any of them can be closed. */
  openCoreTabs: WorkspaceTab[];
  /** File tab that is showing; null means a core tab. */
  activeFile: string | null;
  /** Files opened as tabs, in the order they were opened. */
  openFiles: string[];
  query: string;
  viewMode: FileViewMode;
  changesSource: ChangesSource;
  reloadToken: number;
}

const INITIAL_PANEL_STATE: PanelState = {
  tab: "files",
  openCoreTabs: ["files"],
  activeFile: null,
  openFiles: [],
  query: "",
  viewMode: "rich",
  changesSource: "turn",
  reloadToken: 0,
};

export interface WorkspacePanelProps {
  workspaceId: string;
  workspaceName: string;
  /** Absolute workspace root, so agent paths read like git's. */
  workspacePath?: string;
  /** Renders a close button; used when the panel floats over the chat. */
  onClose?: () => void;
  className?: string;
  /** Width set by the chat splitter. */
  style?: React.CSSProperties;
}

/**
 * Right-hand panel for one workspace: files with a live preview, the working
 * tree's changes as expandable diffs, and a shell.
 *
 * Panel UI state is kept per workspace, so flipping between projects lands
 * back on the file you had open.
 */
export function WorkspacePanel({
  workspaceId,
  workspaceName,
  workspacePath,
  onClose,
  className,
  style,
}: WorkspacePanelProps) {
  const [panels, setPanels] = useState<Record<string, PanelState>>({});
  // Once a workspace's shell is opened it stays mounted, so switching tabs
  // does not kill a running command.
  const [shells, setShells] = useState<Record<string, boolean>>({});
  const state = panels[workspaceId] ?? INITIAL_PANEL_STATE;
  const panelRequest = useWorkspacePanelStore((store) => store.request);
  const clearPanelRequest = useWorkspacePanelStore((store) => store.clear);
  const handledRequest = React.useRef<number | null>(null);

  const patch = (next: Partial<PanelState>) =>
    setPanels((current) => ({
      ...current,
      [workspaceId]: {
        ...(current[workspaceId] ?? INITIAL_PANEL_STATE),
        ...next,
      },
    }));

  // Rail/sidebar shortcuts: switch to the requested tab for this workspace.
  React.useEffect(() => {
    if (!panelRequest || panelRequest.workspaceId !== workspaceId) return;
    if (handledRequest.current === panelRequest.nonce) return;
    handledRequest.current = panelRequest.nonce;
    if (panelRequest.tab === "terminal") {
      setShells((current) => ({ ...current, [workspaceId]: true }));
    }
    setPanels((current) => {
      const existing = current[workspaceId] ?? INITIAL_PANEL_STATE;
      const next = new Set([...existing.openCoreTabs, panelRequest.tab]);
      return {
        ...current,
        [workspaceId]: {
          ...existing,
          tab: panelRequest.tab,
          activeFile: null,
          openCoreTabs: TABS.map((entry) => entry.value).filter((value) =>
            next.has(value),
          ),
        },
      };
    });
    clearPanelRequest();
  }, [clearPanelRequest, panelRequest, workspaceId]);

  const [paths, setPaths] = useState<string[]>([]);
  const [pathsError, setPathsError] = useState<string | null>(null);
  const [changes, setChanges] = useState<GitChange[]>([]);
  const [branch, setBranch] = useState<string | null>(null);

  const agentScope = state.changesSource === "session" ? "session" : "turn";
  const agentChangeCount = useAgentChangeCount(
    workspaceId,
    agentScope,
    workspacePath,
  );
  const changeCount =
    state.changesSource === "git" ? changes.length : agentChangeCount;

  // Paths are loaded once per workspace and again on refresh.
  useEffect(() => {
    let cancelled = false;
    setPathsError(null);
    fetchWorkspacePaths(workspaceId)
      .then((data) => {
        if (!cancelled) setPaths(data.paths);
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        setPaths([]);
        setPathsError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, state.reloadToken]);

  // Git state is cheap and also fills in the branch chip.
  useEffect(() => {
    let cancelled = false;
    fetchGitChanges(workspaceId)
      .then((data) => {
        if (cancelled) return;
        setChanges(data.changes);
        setBranch(data.branch);
      })
      .catch(() => {
        if (!cancelled) {
          setChanges([]);
          setBranch(null);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [workspaceId, state.reloadToken]);

  const filteredPaths = useMemo(() => {
    const needle = state.query.trim().toLowerCase();
    if (!needle) return paths;
    return paths.filter((candidate) =>
      candidate.toLowerCase().includes(needle),
    );
  }, [paths, state.query]);

  const isMarkdown = state.activeFile?.toLowerCase().endsWith(".md") ?? false;

  const tabListRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    const node = tabListRef.current?.querySelector<HTMLElement>(
      '[data-active-tab="true"]',
    );
    node?.scrollIntoView({ inline: "nearest", block: "nearest" });
  }, [state.activeFile]);

  const [tabMenuOpen, setTabMenuOpen] = React.useState(false);
  const tabMenuRef = React.useRef<HTMLDivElement>(null);

  React.useEffect(() => {
    if (!tabMenuOpen) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (!tabMenuRef.current?.contains(event.target as Node)) {
        setTabMenuOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setTabMenuOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [tabMenuOpen]);

  const activeCore =
    !state.activeFile && state.openCoreTabs.includes(state.tab)
      ? state.tab
      : null;

  const openFile = (path: string) => {
    patch({
      activeFile: path,
      openFiles: state.openFiles.includes(path)
        ? state.openFiles
        : [...state.openFiles, path],
    });
  };

  const closeFile = (path: string) => {
    const index = state.openFiles.indexOf(path);
    const openFiles = state.openFiles.filter((entry) => entry !== path);
    const activeFile =
      state.activeFile === path
        ? (openFiles[Math.min(Math.max(index - 1, 0), openFiles.length - 1)] ??
          null)
        : state.activeFile;
    patch({ openFiles, activeFile });
  };

  const openCore = (tab: WorkspaceTab) => {
    if (tab === "terminal") {
      setShells((current) => ({ ...current, [workspaceId]: true }));
    }
    const next = new Set([...state.openCoreTabs, tab]);
    patch({
      tab,
      activeFile: null,
      openCoreTabs: TABS.map((entry) => entry.value).filter((value) =>
        next.has(value),
      ),
    });
  };

  const closeCore = (value: WorkspaceTab) => {
    if (value === "terminal") {
      setShells((current) => ({ ...current, [workspaceId]: false }));
    }
    const index = state.openCoreTabs.indexOf(value);
    const openCoreTabs = state.openCoreTabs.filter((entry) => entry !== value);
    if (!state.activeFile && state.tab === value) {
      const nextCore = openCoreTabs[Math.min(index, openCoreTabs.length - 1)];
      patch({
        openCoreTabs,
        activeFile: nextCore ? null : (state.openFiles[0] ?? null),
        tab: nextCore ?? openCoreTabs[0] ?? "files",
      });
      return;
    }
    patch({ openCoreTabs });
  };

  return (
    <aside
      style={style}
      className={cn(
        "flex min-h-0 flex-col bg-neutral-950 text-neutral-300",
        className,
      )}
    >
      <div className="flex items-center gap-1 border-b border-neutral-800 pl-1.5">
        <div
          ref={tabListRef}
          role="tablist"
          aria-label={`${workspaceName} panel`}
          className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto py-1"
        >
          {state.openCoreTabs.map((value) => {
            const definition = TABS.find((tab) => tab.value === value);
            if (!definition) return null;
            const Icon = definition.icon;
            const active = activeCore === value;
            return (
              <div
                key={value}
                className={cn(
                  "group flex shrink-0 items-center rounded pr-0.5",
                  active
                    ? "bg-neutral-800 text-neutral-100"
                    : "text-neutral-500 hover:bg-neutral-900 hover:text-neutral-200",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-active-tab={active ? "true" : undefined}
                  onClick={() => openCore(value)}
                  className="flex cursor-pointer items-center gap-1 py-1 pl-2 text-[11px]"
                >
                  <Icon className="h-3 w-3" aria-hidden />
                  {definition.label}
                  {value === "changes" && changeCount > 0 ? (
                    <span className="rounded-full bg-amber-500/15 px-1 text-[9px] text-amber-300">
                      {changeCount}
                    </span>
                  ) : null}
                </button>
                <button
                  type="button"
                  aria-label={`Close ${definition.label} tab`}
                  onClick={() => closeCore(value)}
                  className="cursor-pointer rounded p-0.5 text-neutral-500 opacity-60 group-hover:opacity-100 hover:bg-neutral-700 hover:text-neutral-100 focus-visible:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}

          {state.openFiles.map((path) => {
            const active = state.activeFile === path;
            return (
              <div
                key={path}
                className={cn(
                  "group flex shrink-0 items-center rounded pr-0.5",
                  active
                    ? "bg-neutral-800 text-neutral-100"
                    : "text-neutral-500 hover:bg-neutral-900 hover:text-neutral-200",
                )}
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-active-tab={active ? "true" : undefined}
                  title={path}
                  onClick={() => openFile(path)}
                  className="flex max-w-[190px] cursor-pointer items-center gap-1 py-1 pl-2 text-[11px]"
                >
                  <FileCode2 className="h-3 w-3 shrink-0" aria-hidden />
                  <span className="truncate">{path.split("/").pop()}</span>
                </button>
                <button
                  type="button"
                  aria-label={`Close ${path}`}
                  onClick={() => closeFile(path)}
                  className="cursor-pointer rounded p-0.5 text-neutral-500 opacity-60 group-hover:opacity-100 hover:bg-neutral-700 hover:text-neutral-100 focus-visible:opacity-100"
                >
                  <X className="h-3 w-3" />
                </button>
              </div>
            );
          })}
        </div>

        <div className="flex shrink-0 items-center gap-0.5 pr-1">
          <div ref={tabMenuRef} className="relative">
            <button
              type="button"
              onClick={() => setTabMenuOpen((open) => !open)}
              aria-label="Open a tab"
              title="Open a tab"
              aria-expanded={tabMenuOpen}
              className="cursor-pointer rounded p-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
            >
              <Plus className="h-3.5 w-3.5" />
            </button>
            {tabMenuOpen ? (
              <div className="absolute top-full right-0 z-50 mt-1 w-36 rounded-md border border-neutral-800 bg-neutral-950 py-1 shadow-xl">
                {TABS.map(({ value, label, icon: Icon }) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => {
                      openCore(value);
                      setTabMenuOpen(false);
                    }}
                    className="flex w-full cursor-pointer items-center gap-2 px-2 py-1 text-left text-[11px] text-neutral-300 hover:bg-neutral-900 hover:text-neutral-100"
                  >
                    <Icon className="h-3 w-3" aria-hidden />
                    {label}
                  </button>
                ))}
              </div>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => patch({ reloadToken: state.reloadToken + 1 })}
            aria-label="Refresh workspace"
            title="Refresh workspace"
            className="cursor-pointer rounded p-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
          >
            <RefreshCw className="h-3.5 w-3.5" />
          </button>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close workspace panel"
              title="Close workspace panel"
              className="cursor-pointer rounded p-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          ) : null}
        </div>
      </div>

      {shells[workspaceId] ? (
        <div
          className={cn(
            "min-h-0 flex-1",
            activeCore === "terminal" ? "flex" : "hidden",
          )}
        >
          <React.Suspense
            fallback={
              <p className="p-3 text-[11px] text-neutral-500">
                Starting terminal…
              </p>
            }
          >
            <TerminalPane
              workspaceId={workspaceId}
              className="min-h-0 flex-1"
            />
          </React.Suspense>
        </div>
      ) : null}

      {activeCore === "screen" ? (
        <CuaScreenPane
          workspacePath={workspacePath}
          className="min-h-0 flex-1"
        />
      ) : null}

      {activeCore === "changes" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center gap-2 border-b border-neutral-800/70 px-2 py-1.5">
            <SegmentedToggle
              ariaLabel="Changes source"
              value={state.changesSource}
              onChange={(changesSource) => patch({ changesSource })}
              options={CHANGES_SOURCES}
            />
            <span className="min-w-0 flex-1 truncate text-right text-[10px] text-neutral-600">
              {state.changesSource === "git"
                ? (branch ?? "Working tree")
                : `${changeCount} file${changeCount === 1 ? "" : "s"} ${
                    state.changesSource === "session"
                      ? "in this conversation"
                      : "in this turn"
                  }`}
            </span>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {state.changesSource === "git" ? (
              changes.length === 0 ? (
                <p className="px-3 py-4 text-[11px] text-neutral-600">
                  No uncommitted changes.
                </p>
              ) : (
                <DiffChangeList workspaceId={workspaceId} changes={changes} />
              )
            ) : (
              <AgentChangesPane
                workspaceId={workspaceId}
                workspacePath={workspacePath}
                scope={agentScope}
              />
            )}
          </div>
        </div>
      ) : null}

      {state.activeFile ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center gap-2 border-b border-neutral-800 px-3 py-1.5">
            <p
              className="min-w-0 flex-1 truncate font-mono text-[11px] text-neutral-400"
              title={state.activeFile}
            >
              {state.activeFile}
            </p>
            {isMarkdown ? (
              <SegmentedToggle
                ariaLabel="Preview mode"
                value={state.viewMode}
                onChange={(viewMode) => patch({ viewMode })}
                options={[
                  { value: "rich", label: "Rich" },
                  { value: "plain", label: "Source" },
                ]}
              />
            ) : null}
            <button
              type="button"
              onClick={() => {
                const path = state.activeFile;
                if (!path) return;
                navigator.clipboard
                  ?.writeText(path)
                  .then(() => toast.success("Path copied"))
                  .catch(() => toast.error("Could not copy the path"));
              }}
              aria-label="Copy file path"
              title="Copy file path"
              className="cursor-pointer rounded p-0.5 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
            >
              <Copy className="h-3.5 w-3.5" />
            </button>
            <button
              type="button"
              onClick={() => {
                const path = state.activeFile;
                if (path) closeFile(path);
              }}
              aria-label="Close file tab"
              title="Close file tab"
              className="cursor-pointer rounded p-0.5 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <div className="min-h-0 flex-1">
            <FileContentViewer
              key={`${workspaceId}:${state.activeFile}:${state.reloadToken}`}
              workspaceId={workspaceId}
              path={state.activeFile}
              viewMode={state.viewMode}
              reloadToken={state.reloadToken}
            />
          </div>
        </div>
      ) : null}

      {activeCore === "files" ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="flex items-center gap-1.5 border-b border-neutral-800/70 px-2 py-1.5">
            <Search className="h-3 w-3 shrink-0 text-neutral-600" aria-hidden />
            <input
              value={state.query}
              onChange={(event) => patch({ query: event.target.value })}
              placeholder="Filter files"
              aria-label="Filter files"
              className="min-w-0 flex-1 bg-transparent text-[11px] text-neutral-200 placeholder:text-neutral-600 focus:outline-none"
            />
            {state.query ? (
              <button
                type="button"
                onClick={() => patch({ query: "" })}
                aria-label="Clear filter"
                className="cursor-pointer text-neutral-600 hover:text-neutral-300"
              >
                <X className="h-3 w-3" />
              </button>
            ) : null}
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto">
            {pathsError ? (
              <p className="px-3 py-2 text-[11px] text-rose-400">
                {pathsError}
              </p>
            ) : (
              <FileTreeView
                paths={filteredPaths}
                selectedPath={state.activeFile}
                onSelectFile={openFile}
              />
            )}
          </div>
        </div>
      ) : null}
      {!state.activeFile && !activeCore ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
          <p className="text-[11px] text-neutral-600">No open tabs.</p>
          <div className="flex flex-wrap justify-center gap-1">
            {TABS.map(({ value, label, icon: Icon }) => (
              <button
                key={value}
                type="button"
                onClick={() => openCore(value)}
                className="flex cursor-pointer items-center gap-1 rounded border border-neutral-800 px-2 py-1 text-[11px] text-neutral-400 hover:border-emerald-500/40 hover:text-neutral-100"
              >
                <Icon className="h-3 w-3" aria-hidden />
                {label}
              </button>
            ))}
          </div>
        </div>
      ) : null}
    </aside>
  );
}
