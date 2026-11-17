import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
} from "react";
import {
  AgentChatPanel,
  NoWorkspace,
} from "../components/features/agent-chat/AgentChatPanel";
import { WorkspacePanel } from "../components/features/workspace/WorkspacePanel";
import { useWorkspacePanelStore } from "../stores/workspace-panel-store";
import { useWorkspacesStore } from "../stores/workspaces-store";
import { cn } from "../utils/utils";

const PANEL_WIDTH_KEY = "zero-code:workspace-panel-width";
const DEFAULT_PANEL_WIDTH = 560;
const MIN_PANEL_WIDTH = 360;
const MAX_PANEL_WIDTH = 900;
/** The conversation keeps at least this much room while dragging. */
const MIN_CHAT_WIDTH = 420;
/** Below this the panel floats, so the conversation never drops under ~420px. */
const WIDE_QUERY = "(min-width: 1200px)";

function readPanelWidth(): number {
  if (typeof window === "undefined") return DEFAULT_PANEL_WIDTH;
  try {
    const raw = Number(window.localStorage.getItem(PANEL_WIDTH_KEY));
    if (!Number.isFinite(raw) || raw <= 0) return DEFAULT_PANEL_WIDTH;
    return Math.min(Math.max(raw, MIN_PANEL_WIDTH), MAX_PANEL_WIDTH);
  } catch {
    return DEFAULT_PANEL_WIDTH;
  }
}

export default function ChatPage() {
  const workspaces = useWorkspacesStore((state) => state.workspaces);
  const activeId = useWorkspacesStore((state) => state.activeId);
  const status = useWorkspacesStore((state) => state.status);
  const openAddDialog = useWorkspacesStore((state) => state.openAddDialog);

  // On a wide window the panel is a column whose edge can be dragged; below
  // that it floats, so it starts closed and the composer is reachable at once.
  const [panelOpen, setPanelOpen] = useState<boolean>(() =>
    typeof window === "undefined"
      ? true
      : window.matchMedia(WIDE_QUERY).matches,
  );
  const [wide, setWide] = useState<boolean>(() =>
    typeof window === "undefined"
      ? true
      : window.matchMedia(WIDE_QUERY).matches,
  );
  const [panelWidth, setPanelWidth] = useState<number>(readPanelWidth);
  const splitRef = useRef<HTMLDivElement>(null);
  const widthRef = useRef(panelWidth);
  const request = useWorkspacePanelStore((state) => state.request);
  const handledRequest = useRef<number | null>(null);

  useEffect(() => {
    widthRef.current = panelWidth;
  }, [panelWidth]);

  // A rail/sidebar shortcut asked for a panel tab; reveal the panel.
  useEffect(() => {
    if (!request || handledRequest.current === request.nonce) return;
    handledRequest.current = request.nonce;
    if (request.workspaceId === activeId) setPanelOpen(true);
  }, [activeId, request]);

  useEffect(() => {
    const query = window.matchMedia(WIDE_QUERY);
    const onChange = () => setWide(query.matches);
    query.addEventListener("change", onChange);
    return () => query.removeEventListener("change", onChange);
  }, []);

  // Escape closes the floating workspace panel on narrow screens.
  useEffect(() => {
    if (!panelOpen) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setPanelOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [panelOpen]);

  const clampWidth = useCallback((value: number) => {
    const container = splitRef.current;
    const available = container
      ? container.clientWidth - MIN_CHAT_WIDTH
      : MAX_PANEL_WIDTH;
    const max = Math.max(MIN_PANEL_WIDTH, Math.min(MAX_PANEL_WIDTH, available));
    return Math.min(Math.max(value, MIN_PANEL_WIDTH), max);
  }, []);

  // Keep the panel valid when the browser window shrinks.
  useEffect(() => {
    const container = splitRef.current;
    if (!container || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      setPanelWidth((current) => clampWidth(current));
    });
    observer.observe(container);
    return () => observer.disconnect();
  }, [clampWidth]);

  const persistWidth = (value: number) => {
    try {
      window.localStorage.setItem(PANEL_WIDTH_KEY, String(value));
    } catch {
      // Storage can be disabled; the drag still works for this session.
    }
  };

  const startResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    const container = splitRef.current;
    if (!container) return;

    const onMove = (move: PointerEvent) => {
      const rect = container.getBoundingClientRect();
      const next = clampWidth(rect.right - move.clientX);
      widthRef.current = next;
      setPanelWidth(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      document.body.style.cursor = "";
      document.body.style.userSelect = "";
      persistWidth(widthRef.current);
    };

    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
  };

  const resizeWithKeyboard = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 64 : 16;
    let next: number | null = null;
    if (event.key === "ArrowLeft") next = panelWidth + step;
    if (event.key === "ArrowRight") next = panelWidth - step;
    if (event.key === "Home") next = DEFAULT_PANEL_WIDTH;
    if (next === null) return;
    event.preventDefault();
    const clamped = clampWidth(next);
    widthRef.current = clamped;
    setPanelWidth(clamped);
    persistWidth(clamped);
  };

  const resetWidth = () => {
    const next = clampWidth(DEFAULT_PANEL_WIDTH);
    widthRef.current = next;
    setPanelWidth(next);
    persistWidth(next);
  };

  const active = workspaces.find((workspace) => workspace.id === activeId);
  // `error` is still a transient state while the store retries. Only a
  // successful `ready` response is allowed to mean there are no workspaces.
  const loadingWorkspaces = workspaces.length === 0 && status !== "ready";

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div ref={splitRef} className="relative flex min-h-0 flex-1">
        {active ? (
          <>
            <AgentChatPanel
              workspace={active}
              panelOpen={panelOpen}
              onTogglePanel={() => setPanelOpen((open) => !open)}
              className="min-w-0 flex-1"
            />
            {panelOpen ? (
              <>
                {wide ? (
                  <div
                    role="slider"
                    aria-orientation="vertical"
                    aria-label="Resize workspace panel"
                    aria-valuemin={MIN_PANEL_WIDTH}
                    aria-valuemax={MAX_PANEL_WIDTH}
                    aria-valuenow={panelWidth}
                    tabIndex={0}
                    title="Drag to resize · double-click to reset"
                    onPointerDown={startResize}
                    onKeyDown={resizeWithKeyboard}
                    onDoubleClick={resetWidth}
                    className="group relative w-1 shrink-0 cursor-col-resize touch-none bg-neutral-800/50 transition-colors hover:bg-emerald-500/50 focus-visible:bg-emerald-500/60 focus-visible:outline-none"
                  >
                    <span className="pointer-events-none absolute inset-y-0 -right-1.5 -left-1.5" />
                  </div>
                ) : null}
                <WorkspacePanel
                  workspaceId={active.id}
                  workspaceName={active.name}
                  workspacePath={active.path}
                  onClose={() => setPanelOpen(false)}
                  style={wide ? { width: panelWidth } : undefined}
                  className={cn(
                    "flex border-l border-neutral-800 bg-neutral-950",
                    wide
                      ? "relative z-auto shrink-0 shadow-none"
                      : "absolute inset-0 z-30 w-full animate-[zc-sheet-in_200ms_cubic-bezier(0.32,0.72,0,1)] shadow-2xl sm:inset-y-0 sm:right-0 sm:left-auto sm:w-[min(100%,560px)]",
                  )}
                />
              </>
            ) : null}
          </>
        ) : loadingWorkspaces ? (
          <section
            aria-live="polite"
            className="flex min-h-0 flex-1 flex-col items-center justify-center bg-neutral-950 px-6 text-center"
          >
            <Loader2
              className="h-6 w-6 animate-spin text-emerald-300"
              aria-hidden
            />
            <p className="mt-3 text-xs text-neutral-400">Loading workspaces…</p>
          </section>
        ) : (
          <NoWorkspace onAdd={openAddDialog} />
        )}
      </div>
    </div>
  );
}
