import { create } from "zustand";

interface ShellState {
  /** The workspaces/conversations drawer. Static on desktop, an overlay on phones. */
  sidebarOpen: boolean;
  setSidebarOpen: (open: boolean) => void;
  toggleSidebar: () => void;
}

function initialSidebarOpen(): boolean {
  if (typeof window === "undefined") return true;
  // Matches the `lg` breakpoint where the sidebar becomes a static column.
  return window.matchMedia("(min-width: 1024px)").matches;
}

export const useShellStore = create<ShellState>((set) => ({
  sidebarOpen: initialSidebarOpen(),
  setSidebarOpen: (sidebarOpen) => set({ sidebarOpen }),
  toggleSidebar: () => set((state) => ({ sidebarOpen: !state.sidebarOpen })),
}));
