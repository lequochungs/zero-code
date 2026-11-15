import { useEffect } from "react";
import { Outlet, useNavigate } from "react-router";
import { toast } from "react-hot-toast";
import { AddWorkspaceDialog } from "#/components/features/agent-chat/add-workspace-dialog";
import { AppRail } from "#/components/features/agent-chat/app-rail";
import { MobileTabBar } from "#/components/features/agent-chat/app-nav";
import { WorkspaceSidebar } from "#/components/features/agent-chat/workspace-sidebar";
import { useShellStore } from "#/stores/shell-store";
import { useWorkspaceActions } from "#/stores/use-workspace-actions";
import { useWorkspacesStore } from "#/stores/workspaces-store";

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export default function RootLayout() {
  const navigate = useNavigate();
  const load = useWorkspacesStore((state) => state.load);
  const actions = useWorkspaceActions();
  const error = useWorkspacesStore((state) => state.error);
  const setError = useWorkspacesStore((state) => state.setError);
  const addDialogOpen = useWorkspacesStore((state) => state.addDialogOpen);
  const closeAddDialog = useWorkspacesStore((state) => state.closeAddDialog);
  const sidebarOpen = useShellStore((state) => state.sidebarOpen);
  const setSidebarOpen = useShellStore((state) => state.setSidebarOpen);
  const toggleSidebar = useShellStore((state) => state.toggleSidebar);

  useEffect(() => {
    void load();
  }, [load]);

  // A cookie that expired while the tab was open would otherwise surface as a
  // wall of failed API calls instead of the login screen.
  useEffect(() => {
    void fetch("/api/auth/me", { credentials: "same-origin" })
      .then((response) => {
        if (response.status !== 401) return;
        const next = `${window.location.pathname}${window.location.search}`;
        navigate(`/login?next=${encodeURIComponent(next)}`, { replace: true });
      })
      .catch(() => undefined);
  }, [navigate]);

  // Escape closes the drawer the same way the backdrop does.
  useEffect(() => {
    if (!sidebarOpen) return undefined;
    const onKeyDown = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") setSidebarOpen(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [sidebarOpen, setSidebarOpen]);

  // Loading the registry is the one failure the sidebar cannot show inline.
  useEffect(() => {
    if (!error) return;
    toast.error(error);
    setError(null);
  }, [error, setError]);

  return (
    <div className="flex h-[100dvh] w-full flex-col overflow-hidden bg-neutral-950 pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-neutral-100 lg:flex-row">
      <AppRail sidebarOpen={sidebarOpen} onToggleSidebar={toggleSidebar} />
      {sidebarOpen ? (
        <div
          aria-hidden
          onClick={() => setSidebarOpen(false)}
          className="fixed inset-0 z-40 animate-[zc-fade-in_160ms_ease-out] bg-black/60 backdrop-blur-[2px] lg:hidden"
        />
      ) : null}
      {sidebarOpen ? (
        <WorkspaceSidebar
          id="workspace-sidebar"
          onClose={() => setSidebarOpen(false)}
          className="fixed inset-y-0 left-0 z-50 w-[min(86vw,320px)] animate-[zc-drawer-in_200ms_cubic-bezier(0.32,0.72,0,1)] pb-[env(safe-area-inset-bottom)] shadow-2xl lg:static lg:z-auto lg:w-[272px] lg:animate-none lg:pb-0 lg:shadow-none"
        />
      ) : null}
      <main className="min-h-0 min-w-0 flex-1 overflow-auto">
        <Outlet />
      </main>
      <MobileTabBar />

      <AddWorkspaceDialog
        open={addDialogOpen}
        onClose={closeAddDialog}
        onSubmit={async (input) => {
          try {
            await actions.add(input);
            return null;
          } catch (addError) {
            return errorMessage(addError);
          }
        }}
      />
    </div>
  );
}
