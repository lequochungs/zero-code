import React from "react";
import { Handle, Position } from "@xyflow/react";

interface BaseNodeShellProps {
  id: string;
  selected?: boolean;
  title: string;
  subtitle?: string;
  badge?: string;
  icon: React.ReactNode;
  accentColor?: string;
  hasInput?: boolean;
  hasOutput?: boolean;
  status?: "pending" | "running" | "succeeded" | "failed" | "waiting";
  children?: React.ReactNode;
}

export function BaseNodeShell({
  selected,
  title,
  subtitle,
  badge,
  icon,
  accentColor = "#3b82f6",
  hasInput = true,
  hasOutput = true,
  status,
  children,
}: BaseNodeShellProps) {
  let statusBorder = "";
  if (status === "running") {
    statusBorder = "ring-2 ring-amber-400 animate-pulse";
  } else if (status === "succeeded") {
    statusBorder = "ring-2 ring-emerald-500";
  } else if (status === "failed") {
    statusBorder = "ring-2 ring-rose-500";
  } else if (status === "waiting") {
    statusBorder = "ring-2 ring-purple-500";
  }

  return (
    <div
      className={`relative min-w-[200px] max-w-[280px] rounded-xl border bg-neutral-900 text-neutral-100 shadow-lg transition-all ${
        selected
          ? "border-sky-500 ring-2 ring-sky-500/30"
          : "border-neutral-700/80"
      } ${statusBorder}`}
    >
      {hasInput && (
        <Handle
          type="target"
          position={Position.Top}
          className="!h-3 !w-3 !rounded-full !border-2 !border-neutral-900 !bg-neutral-400"
        />
      )}

      {/* Header */}
      <div className="flex items-center gap-2.5 border-b border-neutral-800 px-3 py-2.5">
        <div
          className="flex h-7 w-7 items-center justify-center rounded-lg text-white"
          style={{ backgroundColor: accentColor }}
        >
          {icon}
        </div>
        <div className="flex-1 truncate">
          <div className="truncate text-xs font-semibold text-neutral-100">
            {title}
          </div>
          {subtitle && (
            <div className="truncate text-[10px] text-neutral-400">
              {subtitle}
            </div>
          )}
        </div>
        {badge && (
          <span className="rounded bg-neutral-800 px-1.5 py-0.5 text-[10px] font-medium text-neutral-300">
            {badge}
          </span>
        )}
      </div>

      {/* Body */}
      {children && (
        <div className="p-2.5 text-xs text-neutral-300">{children}</div>
      )}

      {hasOutput && (
        <Handle
          type="source"
          position={Position.Bottom}
          className="!h-3 !w-3 !rounded-full !border-2 !border-neutral-900 !bg-neutral-400"
        />
      )}
    </div>
  );
}
