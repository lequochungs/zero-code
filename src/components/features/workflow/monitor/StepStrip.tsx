import { useMemo } from "react";
import { cn } from "#/utils/utils";
import type { MonitorRunSummary } from "#/workflow/client/api";
import { STEP_STATUS_META, latestStepPerNode } from "./monitor-format";

/**
 * The whole traversal of a run as a strip of 3px bars: completed steps green,
 * the live step pulsing amber, failures rose. Hovering a bar names the node, so
 * a long run still reads at a glance inside a table row.
 */
export function StepStrip({
  run,
  className,
  max = 28,
}: {
  run: MonitorRunSummary;
  className?: string;
  max?: number;
}) {
  const latest = useMemo(() => latestStepPerNode(run.steps), [run.steps]);
  const nodes = run.steps.length > 0 ? run.steps.map((s) => s.node_id) : [];
  const ordered = useMemo(() => {
    // Show the traversal order, but collapse repeats of the same node so a
    // loop does not drown the strip in one colour.
    const seen = new Set<string>();
    const list: string[] = [];
    for (const nodeId of nodes) {
      if (seen.has(nodeId)) continue;
      seen.add(nodeId);
      list.push(nodeId);
    }
    return list;
  }, [nodes]);

  if (ordered.length === 0) {
    return (
      <div
        className={cn("h-1.5 w-full rounded-full bg-neutral-800/70", className)}
        aria-hidden
      />
    );
  }

  const visible = ordered.slice(0, max);
  const hidden = ordered.length - visible.length;

  return (
    <div
      className={cn("flex items-center gap-[3px]", className)}
      role="img"
      aria-label={`${ordered.length} nodes visited`}
    >
      {visible.map((nodeId) => {
        const step = latest.get(nodeId);
        const status = step?.status ?? "pending";
        const meta = STEP_STATUS_META[status];
        return (
          <span
            key={nodeId}
            title={`${nodeId} · ${meta.label}`}
            className={cn(
              "h-1.5 flex-1 rounded-full transition-all",
              meta.dot,
              status === "running" && "animate-pulse",
              status === "pending" && "opacity-40",
            )}
          />
        );
      })}
      {hidden > 0 ? (
        <span className="ml-1 shrink-0 font-mono text-[9px] text-neutral-500">
          +{hidden}
        </span>
      ) : null}
    </div>
  );
}
