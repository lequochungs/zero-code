import { useMemo } from "react";
import {
  Activity,
  CheckCircle2,
  ChevronLeft,
  Clock,
  Loader2,
  Timer,
  XCircle,
} from "lucide-react";
import { cn } from "#/utils/utils";
import type { MonitorRunSummary } from "#/workflow/client/api";
import type { MonitorFeed } from "./use-monitor-feed";
import {
  describeRun,
  formatDuration,
  formatRelative,
  nodeLabel,
  shortRunId,
} from "./monitor-format";
import { StatusBadge } from "./StatusBadge";
import { StepStrip } from "./StepStrip";

export interface WorkflowMonitorPanelProps {
  /** Shared SSE feed; the canvas highlights nodes from the same snapshot. */
  feed: MonitorFeed;
  /** Node id to scroll the canvas to when a step is clicked. */
  onFocusNode?: (nodeId: string) => void;
  onOpenRun: (runId: string) => void;
  onCollapse: () => void;
}

/**
 * The in-canvas monitor rail. It shares the SSE feed with the full monitor
 * page, but stays narrow and focuses on the workflow being edited: live runs
 * on top, then the traversal of the selected run, so the canvas ring and this
 * list always describe the same step.
 */
export function WorkflowMonitorPanel({
  feed,
  onFocusNode,
  onOpenRun,
  onCollapse,
}: WorkflowMonitorPanelProps) {
  const { snapshot, connection, now } = feed;

  const runs = snapshot?.runs ?? [];
  const live = runs.filter(
    (run) => run.status === "running" || run.status === "waiting",
  );
  const recent = runs.filter(
    (run) => run.status !== "running" && run.status !== "waiting",
  );
  const focus = live[0] ?? recent[0] ?? null;
  const earlier = recent.filter((run) => run.id !== focus?.id);

  const steps = useMemo(() => {
    if (!focus) return [];
    const seen = new Map<string, MonitorRunSummary["steps"][number]>();
    for (const step of focus.steps) seen.set(step.node_id, step);
    return Array.from(seen.values());
  }, [focus]);

  return (
    <div className="flex h-full w-full flex-col border-l border-neutral-800/80 bg-neutral-950/95 backdrop-blur-md">
      <div className="flex shrink-0 items-center justify-between border-b border-neutral-800/80 px-3 py-2">
        <div className="flex items-center gap-2">
          <Activity className="h-3.5 w-3.5 text-emerald-400" />
          <span className="text-xs font-semibold text-neutral-200">Run</span>
          <span
            className={cn(
              "h-1.5 w-1.5 rounded-full",
              connection === "live"
                ? "bg-emerald-400"
                : connection === "polling"
                  ? "bg-amber-400"
                  : "bg-rose-400",
            )}
            title={connection}
          />
        </div>
        <button
          type="button"
          onClick={onCollapse}
          title="Hide the run monitor"
          className="rounded p-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
        >
          <ChevronLeft className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        {focus ? (
          <div className="space-y-3 p-3">
            {/* Focused run */}
            <div>
              <div className="flex items-center justify-between gap-2">
                <StatusBadge status={focus.status} size="xs" />
                <span className="font-mono text-[10px] text-neutral-500">
                  {formatDuration(
                    focus.status === "running" || focus.status === "waiting"
                      ? now - focus.started_at
                      : focus.duration_ms,
                  )}
                </span>
              </div>
              <button
                type="button"
                onClick={() => onOpenRun(focus.id)}
                className="mt-1.5 block w-full text-left"
              >
                <p className="font-mono text-[10px] text-neutral-500 hover:text-sky-300">
                  {shortRunId(focus.id)} →
                </p>
              </button>
              <p className="mt-1 text-[11px] text-neutral-300">
                {describeRun(focus, now)}
              </p>
              <StepStrip run={focus} className="mt-2" max={20} />
            </div>

            {/* Node-by-node */}
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="text-[9px] font-semibold tracking-wider text-neutral-500 uppercase">
                  Steps
                </span>
                <span className="font-mono text-[9px] text-neutral-600">
                  {focus.visited_nodes.length}/{focus.node_count}
                </span>
              </div>
              <ol className="space-y-1">
                {steps.map((step) => {
                  const label = nodeLabel(step.node_id, focus.nodes);
                  const duration =
                    step.finished_at !== null
                      ? step.finished_at - step.started_at
                      : step.status === "running"
                        ? now - step.started_at
                        : null;
                  return (
                    <li key={step.id}>
                      <button
                        type="button"
                        onClick={() => onFocusNode?.(step.node_id)}
                        className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-neutral-900"
                      >
                        {step.status === "succeeded" ? (
                          <CheckCircle2 className="h-3 w-3 shrink-0 text-emerald-400" />
                        ) : step.status === "failed" ? (
                          <XCircle className="h-3 w-3 shrink-0 text-rose-400" />
                        ) : step.status === "running" ? (
                          <Loader2 className="h-3 w-3 shrink-0 animate-spin text-amber-300" />
                        ) : step.status === "waiting" ? (
                          <Timer className="h-3 w-3 shrink-0 text-violet-300" />
                        ) : (
                          <Clock className="h-3 w-3 shrink-0 text-neutral-600" />
                        )}
                        <span className="min-w-0 flex-1 truncate text-[11px] text-neutral-300">
                          {label}
                        </span>
                        <span className="shrink-0 font-mono text-[9px] text-neutral-600">
                          {formatDuration(duration)}
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ol>
            </div>
          </div>
        ) : (
          <div className="px-3 py-8 text-center">
            <Activity className="mx-auto h-7 w-7 text-neutral-700" />
            <p className="mt-2 text-[11px] text-neutral-500">
              No runs for this workflow yet
            </p>
            <p className="mt-1 text-[10px] text-neutral-600">
              Use Test Run to see live steps here and highlight them on the
              canvas.
            </p>
          </div>
        )}

        {/* History */}
        {earlier.length > 0 && focus ? (
          <div className="border-t border-neutral-800/80 px-3 py-2">
            <span className="text-[9px] font-semibold tracking-wider text-neutral-500 uppercase">
              Earlier runs
            </span>
            <ul className="mt-1 space-y-0.5">
              {earlier.slice(0, 8).map((run) => (
                <li key={run.id}>
                  <button
                    type="button"
                    onClick={() => onOpenRun(run.id)}
                    className="flex w-full items-center gap-1.5 rounded-md px-1.5 py-1 text-left hover:bg-neutral-900"
                  >
                    <span
                      className={cn(
                        "h-1.5 w-1.5 shrink-0 rounded-full",
                        run.status === "succeeded"
                          ? "bg-emerald-400"
                          : run.status === "failed"
                            ? "bg-rose-400"
                            : "bg-neutral-600",
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate font-mono text-[10px] text-neutral-400">
                      {shortRunId(run.id)}
                    </span>
                    <span className="shrink-0 text-[9px] text-neutral-600">
                      {formatRelative(run.started_at, now)}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
      </div>
    </div>
  );
}
