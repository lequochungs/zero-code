import { NavLink, useNavigate } from "react-router";
import {
  LogOut,
  Monitor,
  PanelLeftClose,
  PanelLeftOpen,
  SquareTerminal,
  Workflow,
} from "lucide-react";
import { useWorkspacePanelStore } from "#/stores/workspace-panel-store";
import { useWorkspacesStore } from "#/stores/workspaces-store";
import { cn } from "#/utils/utils";
import { attentionToneClass, NAV_ITEMS, useAgentAttention } from "./app-nav";

export interface AppRailProps {
  sidebarOpen: boolean;
  onToggleSidebar: () => void;
}

function Tooltip({ label }: { label: string }) {
  return (
    <span
      role="tooltip"
      className="pointer-events-none absolute top-1/2 left-full z-50 ml-2 -translate-y-1/2 rounded-md border border-neutral-800 bg-neutral-900 px-2 py-1 text-[11px] whitespace-nowrap text-neutral-200 opacity-0 shadow-xl transition-opacity duration-100 group-hover:opacity-100 group-focus-visible:opacity-100"
    >
      {label}
    </span>
  );
}

/**
 * Icon-only navigation. Labels appear on hover so the rail stays narrow and
 * the sidebar keeps the space for folders and conversations.
 */
export function AppRail({ sidebarOpen, onToggleSidebar }: AppRailProps) {
  const { active, waiting, running, tone } = useAgentAttention();
  const activeWorkspaceId = useWorkspacesStore((state) => state.activeId);
  const openPanelTab = useWorkspacePanelStore((state) => state.openTab);
  const navigate = useNavigate();

  const openTerminal = () => {
    if (!activeWorkspaceId) return;
    navigate("/chat");
    openPanelTab(activeWorkspaceId, "terminal");
  };

  const openDesktop = () => {
    if (!activeWorkspaceId) return;
    navigate("/chat");
    openPanelTab(activeWorkspaceId, "screen");
  };

  const signOut = () => {
    void fetch("/api/auth/logout", {
      method: "POST",
      credentials: "same-origin",
    }).finally(() => window.location.assign("/login"));
  };

  return (
    <aside className="hidden w-14 shrink-0 flex-col items-center border-r border-neutral-800 bg-neutral-950 py-2 lg:flex">
      <div className="flex h-10 w-10 items-center justify-center">
        <Workflow className="size-5 text-emerald-400" aria-hidden />
      </div>

      <nav
        className="mt-2 flex flex-col items-center gap-1"
        aria-label="Main navigation"
      >
        {NAV_ITEMS.map(({ to, label, icon: Icon }) => {
          // The rail is the one place the whole app can see, so it carries
          // the count of conversations that need a look right now.
          const count = to === "/chat" ? active.length : 0;
          const description =
            count === 0
              ? label
              : running || waiting
                ? `${label} · ${count} conversation${count === 1 ? "" : "s"} active`
                : `${label} · ${count} finished conversation${count === 1 ? "" : "s"}`;
          return (
            <NavLink
              key={to}
              to={to}
              title={description}
              aria-label={description}
              className={({ isActive }) =>
                cn(
                  "group relative flex h-9 w-9 items-center justify-center rounded-lg transition-colors",
                  isActive
                    ? "bg-neutral-800 text-neutral-50"
                    : "text-neutral-500 hover:bg-neutral-900 hover:text-neutral-200",
                )
              }
            >
              <Icon className="size-4" aria-hidden />
              {count > 0 ? (
                <span
                  aria-hidden
                  className={cn(
                    "absolute -top-0.5 -right-0.5 flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 font-mono text-[9px] leading-none font-semibold ring-2 ring-neutral-950",
                    attentionToneClass(tone),
                  )}
                >
                  {count > 9 ? "9+" : count}
                </span>
              ) : null}
              <Tooltip label={description} />
            </NavLink>
          );
        })}
      </nav>

      <div className="mt-1 flex w-10 flex-col items-center gap-1 border-t border-neutral-800/70 pt-2">
        <button
          type="button"
          onClick={openTerminal}
          disabled={!activeWorkspaceId}
          aria-label="Terminal"
          title="Terminal"
          className={cn(
            "group relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-900 hover:text-neutral-200",
            !activeWorkspaceId && "cursor-not-allowed opacity-40",
          )}
        >
          <SquareTerminal className="size-4" aria-hidden />
          <Tooltip label="Terminal" />
        </button>
        <button
          type="button"
          onClick={openDesktop}
          disabled={!activeWorkspaceId}
          aria-label="Desktop VM (TryCua)"
          title="Desktop VM (TryCua)"
          className={cn(
            "group relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-900 hover:text-neutral-200",
            !activeWorkspaceId && "cursor-not-allowed opacity-40",
          )}
        >
          <Monitor className="size-4" aria-hidden />
          <Tooltip label="Desktop VM (TryCua)" />
        </button>
      </div>

      <div className="mt-auto">
        <button
          type="button"
          onClick={signOut}
          aria-label="Sign out"
          title="Sign out"
          className="group relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-900 hover:text-neutral-200"
        >
          <LogOut className="size-4" aria-hidden />
          <Tooltip label="Sign out" />
        </button>
        <button
          type="button"
          onClick={onToggleSidebar}
          aria-label={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
          title={sidebarOpen ? "Hide sidebar" : "Show sidebar"}
          className="group relative flex h-9 w-9 cursor-pointer items-center justify-center rounded-lg text-neutral-500 hover:bg-neutral-900 hover:text-neutral-200"
        >
          {sidebarOpen ? (
            <PanelLeftClose className="size-4" aria-hidden />
          ) : (
            <PanelLeftOpen className="size-4" aria-hidden />
          )}
          <Tooltip label={sidebarOpen ? "Hide sidebar" : "Show sidebar"} />
        </button>
      </div>
    </aside>
  );
}
