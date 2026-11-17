import { create } from "zustand";
import {
  createWorkspace,
  deleteWorkspace,
  listWorkspaces,
  renameWorkspace,
  type WorkspaceSummary,
} from "../api/workspaces";

const ACTIVE_KEY = "zero-code:active-workspace";
let loadRetryAttempts = 0;
let loadRetryTimer: number | null = null;

function readActiveId(): string | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage.getItem(ACTIVE_KEY);
  } catch {
    return null;
  }
}

function writeActiveId(id: string | null): void {
  if (typeof window === "undefined") return;
  try {
    if (id) window.localStorage.setItem(ACTIVE_KEY, id);
    else window.localStorage.removeItem(ACTIVE_KEY);
  } catch {
    // Private mode / disabled storage: selection still works for this tab.
  }
}

interface WorkspacesState {
  workspaces: WorkspaceSummary[];
  activeId: string | null;
  status: "idle" | "loading" | "ready" | "error";
  error: string | null;
  /** Shared by the sidebar button and the empty state. */
  addDialogOpen: boolean;
  openAddDialog: () => void;
  closeAddDialog: () => void;
  load: () => Promise<void>;
  refresh: () => Promise<void>;
  setActive: (id: string) => void;
  add: (input: { path: string; name?: string }) => Promise<WorkspaceSummary>;
  rename: (id: string, name: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
  setError: (error: string | null) => void;
}

function pickActive(
  workspaces: WorkspaceSummary[],
  preferred: string | null,
): string | null {
  if (preferred && workspaces.some((workspace) => workspace.id === preferred)) {
    return preferred;
  }
  return workspaces[0]?.id ?? null;
}

/**
 * The list of checkouts the app can work in, plus which one is on screen.
 *
 * Each workspace keeps its own chat thread and workspace panel state, so
 * switching between them never interrupts a running agent.
 */
export const useWorkspacesStore = create<WorkspacesState>((set, get) => ({
  workspaces: [],
  activeId: null,
  status: "idle",
  error: null,
  addDialogOpen: false,

  openAddDialog: () => set({ addDialogOpen: true }),
  closeAddDialog: () => set({ addDialogOpen: false }),

  load: async () => {
    if (get().status === "loading") return;
    if (loadRetryTimer) clearTimeout(loadRetryTimer);
    loadRetryTimer = null;
    set({ status: "loading", error: null });
    try {
      const { workspaces } = await listWorkspaces();
      const activeId = pickActive(workspaces, readActiveId());
      writeActiveId(activeId);
      loadRetryAttempts = 0;
      set({ workspaces, activeId, status: "ready" });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      set({
        status: "error",
        error: message,
      });
      // A deploy or short outage can make this the first request on a fresh
      // page load. Keep retrying in the background so the page can recover
      // without requiring another manual refresh.
      if (typeof window !== "undefined") {
        loadRetryAttempts += 1;
        const delay = Math.min(1_000 * 2 ** (loadRetryAttempts - 1), 30_000);
        loadRetryTimer = window.setTimeout(() => {
          loadRetryTimer = null;
          if (get().status === "error") void get().load();
        }, delay);
      }
    }
  },

  refresh: async () => {
    try {
      const { workspaces } = await listWorkspaces();
      const activeId = pickActive(workspaces, get().activeId);
      writeActiveId(activeId);
      loadRetryAttempts = 0;
      set({ workspaces, activeId, status: "ready", error: null });
    } catch (error) {
      set({
        error: error instanceof Error ? error.message : String(error),
      });
    }
  },

  setActive: (id) => {
    writeActiveId(id);
    set({ activeId: id });
  },

  add: async (input) => {
    const { workspace } = await createWorkspace(input);
    await get().refresh();
    get().setActive(workspace.id);
    return workspace;
  },

  rename: async (id, name) => {
    const { workspace } = await renameWorkspace(id, name);
    set({
      workspaces: get().workspaces.map((entry) =>
        entry.id === id ? { ...entry, ...workspace } : entry,
      ),
    });
  },

  remove: async (id) => {
    await deleteWorkspace(id);
    const remaining = get().workspaces.filter((entry) => entry.id !== id);
    const activeId =
      get().activeId === id ? (remaining[0]?.id ?? null) : get().activeId;
    writeActiveId(activeId);
    set({ workspaces: remaining, activeId });
  },

  setError: (error) => set({ error }),
}));
