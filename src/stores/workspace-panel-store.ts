import { create } from "zustand";

export type WorkspacePanelTab = "files" | "changes" | "terminal" | "screen";

export interface WorkspacePanelRequest {
  workspaceId: string;
  tab: WorkspacePanelTab;
  /** Bumped per request so repeated clicks still open the tab. */
  nonce: number;
}

interface WorkspacePanelState {
  request: WorkspacePanelRequest | null;
  /** Ask the chat page to show a panel tab for a workspace. */
  openTab: (workspaceId: string, tab: WorkspacePanelTab) => void;
  /** Called once the panel has switched to the requested tab. */
  clear: () => void;
}

let sequence = 0;

export const useWorkspacePanelStore = create<WorkspacePanelState>((set) => ({
  request: null,
  openTab: (workspaceId, tab) =>
    set({ request: { workspaceId, tab, nonce: ++sequence } }),
  clear: () => set({ request: null }),
}));
