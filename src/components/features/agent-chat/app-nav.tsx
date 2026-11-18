import { useMemo } from "react";
import { NavLink } from "react-router";
import {
  Activity,
  FolderOpen,
  Settings2,
  MessageSquare,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import { useChatStore } from "#/stores/chat-store";
import { useShellStore } from "#/stores/shell-store";
import { useWorkspacesStore } from "#/stores/workspaces-store";
import { cn } from "#/utils/utils";
import { activeConversations } from "./active-conversations";

export interface AppNavItem {
  to: string;
  label: string;
  icon: LucideIcon;
}

export const NAV_ITEMS: AppNavItem[] = [
  { to: "/chat", label: "Chat", icon: MessageSquare },
  { to: "/workflows", label: "Workflows", icon: Workflow },
  { to: "/monitor", label: "Monitor", icon: Activity },
  { to: "/settings/providers", label: "Providers", icon: Settings2 },
];

/**
 * How many conversations want attention, in one place so the rail and the
 * phone tab bar always agree.
 */
export function useAgentAttention() {
  const sessions = useChatStore((state) => state.sessions);
  const workspaces = useWorkspacesStore((state) => state.workspaces);
  const active = useMemo(
    () => activeConversations(sessions, workspaces),
    [sessions, workspaces],
  );
  const waiting = active.some((entry) => entry.waiting > 0);
  const running = active.some((entry) => entry.running);
  // Colour says what kind of attention the badge is asking for.
  const tone: "rose" | "amber" | "emerald" = waiting
    ? "rose"
    : running
      ? "amber"
      : "emerald";
  return { active, waiting, running, tone };
}

export function attentionToneClass(tone: "rose" | "amber" | "emerald") {
  if (tone === "rose") return "bg-rose-500 text-rose-50";
  if (tone === "amber") return "bg-amber-400 text-neutral-950";
  return "bg-emerald-500 text-neutral-950";
}

function AttentionDot({
  count,
  tone,
}: {
  count: number;
  tone: "rose" | "amber" | "emerald";
}) {
  if (count === 0) return null;
  return (
    <span
      aria-hidden
      className={cn(
        "absolute -top-0.5 -right-1 flex h-[15px] min-w-[15px] items-center justify-center rounded-full px-1 font-mono text-[9px] leading-none font-semibold ring-2 ring-neutral-950",
        attentionToneClass(tone),
      )}
    >
      {count > 9 ? "9+" : count}
    </span>
  );
}

/**
 * Phone navigation. The icon rail is a desktop pattern — on a phone it just
 * eats the width the conversation needs, so the same destinations live in a
 * thumb-sized bar along the bottom.
 */
export function MobileTabBar() {
  const sidebarOpen = useShellStore((state) => state.sidebarOpen);
  const toggleSidebar = useShellStore((state) => state.toggleSidebar);
  const { active, tone } = useAgentAttention();

  return (
    <nav
      aria-label="Main navigation"
      className="shrink-0 border-t border-neutral-800/80 bg-neutral-950/95 pb-[env(safe-area-inset-bottom)] backdrop-blur-md lg:hidden"
    >
      <ul className="flex items-stretch">
        <li className="flex-1">
          <button
            type="button"
            onClick={toggleSidebar}
            aria-expanded={sidebarOpen}
            aria-controls="workspace-sidebar"
            className={cn(
              "flex h-14 w-full flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors",
              sidebarOpen
                ? "text-emerald-300"
                : "text-neutral-500 active:text-neutral-200",
            )}
          >
            <span
              className={cn(
                "flex h-7 w-12 items-center justify-center rounded-full transition-colors",
                sidebarOpen && "bg-emerald-500/15",
              )}
            >
              <FolderOpen className="size-[18px]" aria-hidden />
            </span>
            Spaces
          </button>
        </li>

        {NAV_ITEMS.map(({ to, label, icon: Icon }) => {
          const count = to === "/chat" ? active.length : 0;
          return (
            <li key={to} className="flex-1">
              <NavLink
                to={to}
                aria-label={
                  count > 0 ? `${label} · ${count} conversations` : label
                }
                className={({ isActive }) =>
                  cn(
                    "flex h-14 w-full flex-col items-center justify-center gap-1 text-[10px] font-medium transition-colors",
                    isActive
                      ? "text-emerald-300"
                      : "text-neutral-500 active:text-neutral-200",
                  )
                }
              >
                {({ isActive }) => (
                  <>
                    <span
                      className={cn(
                        "relative flex h-7 w-12 items-center justify-center rounded-full transition-colors",
                        isActive && "bg-emerald-500/15",
                      )}
                    >
                      <Icon className="size-[18px]" aria-hidden />
                      <AttentionDot count={count} tone={tone} />
                    </span>
                    {label}
                  </>
                )}
              </NavLink>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
