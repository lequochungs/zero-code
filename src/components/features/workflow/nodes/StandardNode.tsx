import React from "react";
import { Handle, Position, type NodeProps } from "@xyflow/react";
import { NodeIcon } from "./NodeIcon";
import type { WorkflowNode } from "../../../../workflow/core/types";
import { Check, AlertCircle, Loader2, Trash2 } from "lucide-react";
import { useReactFlow } from "@xyflow/react";

interface NodeVisualMeta {
  category: string;
  categoryLabel: string;
  gradient: string;
  borderColor: string;
  glowColor: string;
}

function getNodeVisualMeta(type: string): NodeVisualMeta {
  switch (type) {
    case "workspace":
    case "worktree":
      return {
        category: type,
        categoryLabel: type.toUpperCase(),
        gradient: "from-teal-500 to-cyan-600",
        borderColor: "group-hover:border-teal-500/50",
        glowColor: "rgba(20,184,166,0.2)",
      };
    case "trigger":
      return {
        category: "trigger",
        categoryLabel: "TRIGGER",
        gradient: "from-emerald-500 to-teal-600",
        borderColor: "group-hover:border-emerald-500/50",
        glowColor: "rgba(16, 185, 129, 0.2)",
      };
    case "const":
      return {
        category: "const",
        categoryLabel: "CONST",
        gradient: "from-blue-600 to-indigo-700",
        borderColor: "group-hover:border-blue-500/50",
        glowColor: "rgba(59, 130, 246, 0.2)",
      };
    case "code":
      return {
        category: "code",
        categoryLabel: "CODE",
        gradient: "from-amber-600 to-rose-600",
        borderColor: "group-hover:border-amber-500/50",
        glowColor: "rgba(245, 158, 11, 0.2)",
      };
    case "condition":
      return {
        category: "logic",
        categoryLabel: "CONDITION",
        gradient: "from-amber-500 to-orange-600",
        borderColor: "group-hover:border-amber-500/50",
        glowColor: "rgba(245, 158, 11, 0.2)",
      };
    case "llm":
      return {
        category: "ai",
        categoryLabel: "LLM CHAT",
        gradient: "from-fuchsia-500 to-indigo-600",
        borderColor: "group-hover:border-fuchsia-500/50",
        glowColor: "rgba(217, 70, 239, 0.2)",
      };
    case "agent":
      return {
        category: "agent",
        categoryLabel: "AGENT",
        gradient: "from-violet-500 to-indigo-600",
        borderColor: "group-hover:border-violet-500/50",
        glowColor: "rgba(139, 92, 246, 0.2)",
      };
    case "action":
      return {
        category: "action",
        categoryLabel: "ACTION",
        gradient: "from-cyan-500 to-blue-600",
        borderColor: "group-hover:border-cyan-500/50",
        glowColor: "rgba(6, 182, 212, 0.2)",
      };
    case "subflow":
      return {
        category: "subflow",
        categoryLabel: "SUBFLOW",
        gradient: "from-teal-500 to-emerald-700",
        borderColor: "group-hover:border-teal-500/50",
        glowColor: "rgba(20, 184, 166, 0.2)",
      };
    case "wait":
      return {
        category: "wait",
        categoryLabel: "DELAY",
        gradient: "from-amber-600 to-yellow-600",
        borderColor: "group-hover:border-amber-500/50",
        glowColor: "rgba(245, 158, 11, 0.2)",
      };
    case "loop":
      return {
        category: "loop",
        categoryLabel: "LOOP",
        gradient: "from-fuchsia-600 to-pink-600",
        borderColor: "group-hover:border-fuchsia-500/50",
        glowColor: "rgba(217, 70, 239, 0.2)",
      };
    case "parallel":
      return {
        category: "parallel",
        categoryLabel: "PARALLEL",
        gradient: "from-purple-600 to-violet-800",
        borderColor: "group-hover:border-purple-500/50",
        glowColor: "rgba(168, 85, 247, 0.2)",
      };
    case "gate":
      return {
        category: "gate",
        categoryLabel: "APPROVAL",
        gradient: "from-pink-500 to-rose-600",
        borderColor: "group-hover:border-pink-500/50",
        glowColor: "rgba(236, 72, 153, 0.2)",
      };
    default:
      return {
        category: "end",
        categoryLabel: "END",
        gradient: "from-slate-600 to-neutral-700",
        borderColor: "group-hover:border-slate-500/50",
        glowColor: "rgba(148, 163, 184, 0.2)",
      };
  }
}

/**
 * A soft ring behind a node while a run is on it: amber pulse for the step
 * executing now, violet for a gate, a steady tint once the node settled. It is
 * absolutely positioned and non-interactive, so it never blocks a drag.
 */
function RunStatusHalo({
  status,
}: {
  status?: "pending" | "running" | "succeeded" | "failed" | "waiting";
}) {
  if (!status) return null;
  const tone =
    status === "running"
      ? "bg-amber-400/12 shadow-[0_0_28px_6px_rgba(251,191,36,0.22)] animate-pulse"
      : status === "waiting"
        ? "bg-violet-400/12 shadow-[0_0_28px_6px_rgba(167,139,250,0.22)]"
        : status === "failed"
          ? "bg-rose-500/10 shadow-[0_0_24px_4px_rgba(244,63,94,0.18)]"
          : status === "succeeded"
            ? "bg-emerald-500/[0.07]"
            : null;
  if (!tone) return null;
  return (
    <span
      aria-hidden
      className={`pointer-events-none absolute -inset-2 rounded-3xl ${tone}`}
    />
  );
}

export function StandardNode(props: NodeProps) {
  const { deleteElements } = useReactFlow();

  const handleDeleteSelf = (e: React.MouseEvent) => {
    e.stopPropagation();
    deleteElements({ nodes: [{ id: props.id }] });
  };
  const node = props.data as unknown as WorkflowNode & {
    _status?: "pending" | "running" | "succeeded" | "failed" | "waiting";
    _error?: string;
    _compact?: boolean;
    /** Times the current run landed on this node (loops / retries). */
    _visits?: number;
  };

  const meta = getNodeVisualMeta(node.type);
  const categoryLabel =
    node.type === "end" && node.http_response
      ? "HTTP RESPONSE"
      : node.type === "trigger" && node.connector === "http"
        ? "HTTP REQUEST"
        : meta.categoryLabel;

  // Extract primary subtitle and parameters
  let subtitle = "";
  const chips: { label: string; value: string }[] = [];

  if (node.type === "workspace") {
    subtitle = node.repository || "Select repository";
  } else if (node.type === "worktree") {
    subtitle = `Isolate from ${node.workspace_from || "Workspace node"}`;
  } else if (node.type === "subflow") {
    subtitle = `Run: ${node.workflow_id} (v${node.version || "latest"})`;
  } else if (node.type === "wait") {
    subtitle = node.duration
      ? `Wait ${node.duration}`
      : `Until ${node.until || "specified time"}`;
    if (node.duration) chips.push({ label: "duration", value: node.duration });
  } else if (node.type === "loop") {
    subtitle = `For ${node.as} in ${node.over}`;
    chips.push({ label: "over", value: node.over.slice(0, 30) });
  } else if (node.type === "parallel") {
    subtitle = `Fork ${node.branches?.length || 2} branches (join: ${node.join || "all"})`;
  } else if (node.type === "const") {
    subtitle = "Static Values";
    if (node.values) {
      for (const [k, v] of Object.entries(node.values).slice(0, 2)) {
        chips.push({
          label: k,
          value: typeof v === "object" ? JSON.stringify(v) : String(v),
        });
      }
    }
  } else if (node.type === "code") {
    subtitle = `Script (${node.language || "javascript"})`;
    if (node.code) {
      chips.push({
        label: "code",
        value: node.code.trim().split("\n")[0].slice(0, 40),
      });
    }
  } else if (node.type === "trigger") {
    subtitle = `${node.connector} • ${node.event}`;
  } else if (node.type === "condition") {
    subtitle = "Evaluate Condition";
    chips.push({ label: "expr", value: node.expr });
  } else if (node.type === "agent") {
    subtitle = `${node.provider || "codex"} engine`;
    const modelLabel = [node.llm_provider, node.model]
      .filter(Boolean)
      .join(" · ");
    if (modelLabel) {
      chips.push({ label: "model", value: modelLabel });
    }
    chips.push({
      label: "dir",
      value: node.workspace_from
        ? `linked:${node.workspace_from}`
        : "app workspace",
    });
    if (node.prompt) {
      chips.push({ label: "prompt", value: node.prompt.slice(0, 50) });
    }
  } else if (node.type === "action") {
    subtitle = `${node.connector}.${node.action}`;
    if (node.with) {
      for (const [k, v] of Object.entries(node.with).slice(0, 2)) {
        chips.push({ label: k, value: String(v) });
      }
    }
  } else if (node.type === "gate") {
    subtitle = `Channel: ${node.channel || "inbox"}`;
    if (node.prompt) {
      chips.push({ label: "question", value: node.prompt.slice(0, 50) });
    }
  } else if (node.type === "end") {
    subtitle = node.http_response
      ? `HTTP ${node.http_response.status ?? (node.status === "failed" ? 500 : 200)}`
      : `Terminates (${node.status || "success"})`;
  }

  // Execution state rings
  let statusRing = "";
  if (node._status === "running") {
    statusRing =
      "ring-2 ring-amber-400 shadow-[0_0_20px_rgba(251,191,36,0.3)] animate-pulse";
  } else if (node._status === "succeeded") {
    statusRing =
      "ring-2 ring-emerald-500 shadow-[0_0_20px_rgba(16,185,129,0.3)]";
  } else if (node._status === "failed") {
    statusRing = "ring-2 ring-rose-500 shadow-[0_0_20px_rgba(244,63,94,0.3)]";
  } else if (node._status === "waiting") {
    statusRing =
      "ring-2 ring-purple-500 shadow-[0_0_20px_rgba(168,85,247,0.3)]";
  }

  const isCondition = node.type === "condition";
  const hasInput = node.type !== "trigger";
  const hasOutput = node.type !== "end";

  const isCompact = Boolean(node._compact);

  if (isCompact) {
    return (
      <div
        title="Drag node to reposition"
        className={`group relative flex w-[184px] min-w-[184px] max-w-[184px] cursor-grab select-none items-center gap-2.5 rounded-2xl border bg-neutral-900/95 px-3 py-2 text-neutral-100 shadow-xl backdrop-blur-md transition-all duration-200 active:cursor-grabbing ${
          props.selected
            ? "border-sky-400 ring-2 ring-sky-400/50 scale-105 shadow-2xl"
            : `border-neutral-800 ${meta.borderColor} hover:scale-102`
        } ${statusRing}`}
      >
        <RunStatusHalo status={node._status} />
        {hasInput && !isCondition && (
          <Handle
            type="target"
            position={Position.Left}
            className="!h-3 !w-3 !-left-1.5 !rounded-full !border-2 !border-neutral-900 !bg-neutral-400 hover:!bg-sky-400 transition-colors"
          />
        )}
        {isCondition && (
          <>
            <Handle
              type="target"
              id="in_a"
              position={Position.Left}
              className="!h-2.5 !w-2.5 !-left-1.5 !top-3 !rounded-full !border-2 !border-neutral-900 !bg-sky-500"
            />
            <Handle
              type="target"
              id="in_b"
              position={Position.Left}
              className="!h-2.5 !w-2.5 !-left-1.5 !bottom-3 !rounded-full !border-2 !border-neutral-900 !bg-indigo-500"
            />
          </>
        )}

        <div
          className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${meta.gradient} text-white shadow-md`}
        >
          <NodeIcon
            type={node.type}
            connector={
              "connector" in node
                ? (node as { connector?: string }).connector
                : undefined
            }
            provider={
              "provider" in node
                ? (node as { provider?: string }).provider
                : undefined
            }
            className="h-4.5 w-4.5"
          />
        </div>

        <div className="min-w-0 pr-1">
          <div className="flex items-center gap-1">
            <h4 className="truncate text-xs font-bold text-white max-w-[85px]">
              {node.name || node.id}
            </h4>
            {node._visits && node._visits > 1 ? (
              <span
                className="shrink-0 rounded-full bg-neutral-800 px-1 font-mono text-[8px] text-neutral-400"
                title={`Visited ${node._visits} times in this run`}
              >
                ×{node._visits}
              </span>
            ) : null}
            <button
              type="button"
              onClick={handleDeleteSelf}
              className="nodrag opacity-0 group-hover:opacity-100 transition-opacity p-0.5 rounded text-neutral-400 hover:text-rose-400 hover:bg-neutral-800"
              title="Delete this node"
            >
              <Trash2 className="h-2.5 w-2.5" />
            </button>
          </div>
          <p className="truncate text-[10px] text-neutral-400 max-w-[100px]">
            {categoryLabel}
          </p>
        </div>

        {hasOutput && !isCondition && (
          <Handle
            type="source"
            position={Position.Right}
            className="!h-3 !w-3 !-right-1.5 !rounded-full !border-2 !border-neutral-900 !bg-neutral-400 hover:!bg-sky-400 transition-colors"
          />
        )}

        {isCondition && (
          <>
            <Handle
              type="source"
              id="true"
              position={Position.Right}
              className="!h-2.5 !w-2.5 !-right-1.5 !top-3 !rounded-full !border-2 !border-neutral-900 !bg-emerald-500"
            />
            <Handle
              type="source"
              id="false"
              position={Position.Right}
              className="!h-2.5 !w-2.5 !-right-1.5 !bottom-3 !rounded-full !border-2 !border-neutral-900 !bg-rose-500"
            />
          </>
        )}
      </div>
    );
  }

  return (
    <div
      title="Drag node to reposition"
      className={`group relative w-72 cursor-grab select-none rounded-2xl border bg-neutral-900/95 p-3.5 text-neutral-100 shadow-xl backdrop-blur-md transition-all duration-200 active:cursor-grabbing ${
        props.selected
          ? "border-sky-400 ring-2 ring-sky-400/40 shadow-2xl scale-[1.02]"
          : `border-neutral-800 ${meta.borderColor}`
      } ${statusRing}`}
    >
      <RunStatusHalo status={node._status} />

      {/* Target Handle (Left) */}
      {hasInput && !isCondition && (
        <Handle
          type="target"
          position={Position.Left}
          className="!h-3.5 !w-3.5 !-left-2 !rounded-full !border-2 !border-neutral-900 !bg-neutral-400 hover:!bg-sky-400 transition-colors"
        />
      )}

      {/* Condition Node dual target handles (Input A & Input B) */}
      {isCondition && !isCompact && (
        <>
          <div className="absolute -left-14 top-4 flex items-center gap-1 text-[10px] font-bold text-sky-400">
            <Handle
              type="target"
              id="in_a"
              position={Position.Left}
              className="!h-3.5 !w-3.5 !-left-2 !top-4 !rounded-full !border-2 !border-neutral-900 !bg-sky-500 hover:!scale-125 transition-transform"
            />
            <span>IN A</span>
          </div>
          <div className="absolute -left-14 bottom-4 flex items-center gap-1 text-[10px] font-bold text-indigo-400">
            <Handle
              type="target"
              id="in_b"
              position={Position.Left}
              className="!h-3.5 !w-3.5 !-left-2 !bottom-4 !rounded-full !border-2 !border-neutral-900 !bg-indigo-500 hover:!scale-125 transition-transform"
            />
            <span>IN B</span>
          </div>
        </>
      )}

      {isCondition && isCompact && (
        <>
          <Handle
            type="target"
            id="in_a"
            position={Position.Left}
            className="!h-2.5 !w-2.5 !-left-1.5 !top-3 !rounded-full !border-2 !border-neutral-900 !bg-sky-500"
          />
          <Handle
            type="target"
            id="in_b"
            position={Position.Left}
            className="!h-2.5 !w-2.5 !-left-1.5 !bottom-3 !rounded-full !border-2 !border-neutral-900 !bg-indigo-500"
          />
        </>
      )}

      {/* Header */}
      <div className="flex items-center gap-3">
        {/* Prominent Architectural Icon */}
        <div
          className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${meta.gradient} text-white shadow-md`}
        >
          <NodeIcon
            type={node.type}
            connector={
              "connector" in node
                ? (node as { connector?: string }).connector
                : undefined
            }
            provider={
              "provider" in node
                ? (node as { provider?: string }).provider
                : undefined
            }
            className="h-5 w-5"
          />
        </div>

        {/* Title & Subtitle */}
        <div className="min-w-0 flex-1">
          <div className="flex items-center justify-between gap-1">
            <h4 className="truncate text-xs font-bold text-white">
              {node.name || node.id}
            </h4>
            {node._visits && node._visits > 1 ? (
              <span
                className="shrink-0 rounded-full bg-neutral-800 px-1.5 py-0.5 font-mono text-[9px] text-neutral-400"
                title={`Visited ${node._visits} times in this run`}
              >
                ×{node._visits}
              </span>
            ) : null}
            <button
              type="button"
              onClick={handleDeleteSelf}
              className="nodrag opacity-0 group-hover:opacity-100 transition-opacity p-0.5 rounded text-neutral-400 hover:text-rose-400 hover:bg-neutral-800"
              title="Delete this node"
            >
              <Trash2 className="h-3 w-3" />
            </button>
            <span className="rounded-full bg-neutral-800/80 px-2 py-0.5 text-[9px] font-semibold tracking-wider text-neutral-300">
              {categoryLabel}
            </span>
          </div>
          <p className="truncate text-[11px] text-neutral-400 mt-0.5">
            {subtitle}
          </p>
        </div>
      </div>

      {/* Parameter Chips */}
      {chips.length > 0 && (
        <div className="mt-3 space-y-1.5 border-t border-neutral-800/80 pt-2.5">
          {chips.map((c, i) => (
            <div
              key={i}
              className="flex items-center gap-1.5 truncate rounded-lg bg-neutral-950/70 px-2 py-1 font-mono text-[11px]"
            >
              <span className="font-semibold text-neutral-400">{c.label}:</span>
              <span className="truncate text-neutral-300">{c.value}</span>
            </div>
          ))}
        </div>
      )}

      {/* Execution Status Badge */}
      {node._status && (
        <div className="mt-2 flex items-center justify-between border-t border-neutral-800/60 pt-2 text-[10px]">
          <span className="text-neutral-500 uppercase font-medium">Status</span>
          <span className="flex items-center gap-1 font-semibold uppercase">
            {node._status === "succeeded" && (
              <>
                <Check className="h-3 w-3 text-emerald-400" />
                <span className="text-emerald-400">Done</span>
              </>
            )}
            {node._status === "running" && (
              <>
                <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
                <span className="text-amber-400">Running</span>
              </>
            )}
            {node._status === "failed" && (
              <>
                <AlertCircle className="h-3 w-3 text-rose-400" />
                <span className="text-rose-400">Failed</span>
              </>
            )}
            {node._status === "waiting" && (
              <span className="text-purple-400">Waiting Approval</span>
            )}
          </span>
        </div>
      )}

      {/* Source Handles (Right) */}
      {hasOutput && !isCondition && (
        <Handle
          type="source"
          position={Position.Right}
          className="!h-3.5 !w-3.5 !-right-2 !rounded-full !border-2 !border-neutral-900 !bg-neutral-400 hover:!bg-sky-400 transition-colors"
        />
      )}

      {/* Condition Node dual handles (True / False) */}
      {isCondition && (
        <>
          <div className="absolute -right-12 top-4 flex items-center gap-1 text-[10px] font-bold text-emerald-400">
            <span>MATCH</span>
            <Handle
              type="source"
              id="true"
              position={Position.Right}
              className="!h-3.5 !w-3.5 !-right-2 !top-4 !rounded-full !border-2 !border-neutral-900 !bg-emerald-500"
            />
          </div>
          <div className="absolute -right-14 bottom-4 flex items-center gap-1 text-[10px] font-bold text-rose-400">
            <span>ELSE</span>
            <Handle
              type="source"
              id="false"
              position={Position.Right}
              className="!h-3.5 !w-3.5 !-right-2 !bottom-4 !rounded-full !border-2 !border-neutral-900 !bg-rose-500"
            />
          </div>
        </>
      )}
    </div>
  );
}
