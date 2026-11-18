import type {
  MonitorRunSummary,
  MonitorStepPoint,
  RunStatus,
  StepStatus,
} from "#/workflow/client/api";

/** "820ms" · "4.2s" · "2m 14s" · "1h 04m" — compact enough for a table cell. */
export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  const totalSeconds = ms / 1000;
  if (totalSeconds < 60) {
    return totalSeconds < 10
      ? `${totalSeconds.toFixed(1)}s`
      : `${Math.round(totalSeconds)}s`;
  }
  const seconds = Math.floor(totalSeconds % 60);
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 60) return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

export function formatRelative(ts: number, now = Date.now()): string {
  const delta = Math.max(0, now - ts);
  if (delta < 5_000) return "just now";
  if (delta < 60_000) return `${Math.floor(delta / 1000)}s ago`;
  if (delta < 3_600_000) return `${Math.floor(delta / 60_000)}m ago`;
  if (delta < 86_400_000) return `${Math.floor(delta / 3_600_000)}h ago`;
  return `${Math.floor(delta / 86_400_000)}d ago`;
}

export function formatClock(ts: number): string {
  return new Intl.DateTimeFormat(undefined, {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(ts));
}

export function formatDateTime(ts: number): string {
  return new Intl.DateTimeFormat(undefined, {
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date(ts));
}

export interface StatusMeta {
  label: string;
  /** Text colour utility for the label. */
  text: string;
  /** Filled dot / icon colour. */
  dot: string;
  /** Chip background + border. */
  chip: string;
  /** Ring/halo around a node marker. */
  ring: string;
}

export const RUN_STATUS_META: Record<RunStatus, StatusMeta> = {
  running: {
    label: "Running",
    text: "text-amber-300",
    dot: "bg-amber-400",
    chip: "bg-amber-500/10 text-amber-300 border-amber-500/30",
    ring: "ring-amber-400/50",
  },
  waiting: {
    label: "Waiting",
    text: "text-violet-300",
    dot: "bg-violet-400",
    chip: "bg-violet-500/10 text-violet-300 border-violet-500/30",
    ring: "ring-violet-400/50",
  },
  succeeded: {
    label: "Succeeded",
    text: "text-emerald-300",
    dot: "bg-emerald-400",
    chip: "bg-emerald-500/10 text-emerald-300 border-emerald-500/30",
    ring: "ring-emerald-400/50",
  },
  failed: {
    label: "Failed",
    text: "text-rose-300",
    dot: "bg-rose-400",
    chip: "bg-rose-500/10 text-rose-300 border-rose-500/30",
    ring: "ring-rose-400/50",
  },
  cancelled: {
    label: "Cancelled",
    text: "text-neutral-400",
    dot: "bg-neutral-500",
    chip: "bg-neutral-700/30 text-neutral-300 border-neutral-600/50",
    ring: "ring-neutral-500/40",
  },
};

export const STEP_STATUS_META: Record<StepStatus, StatusMeta> = {
  pending: {
    label: "Queued",
    text: "text-neutral-500",
    dot: "bg-neutral-600",
    chip: "bg-neutral-800/60 text-neutral-400 border-neutral-700/60",
    ring: "ring-neutral-700/40",
  },
  running: RUN_STATUS_META.running,
  waiting: RUN_STATUS_META.waiting,
  succeeded: RUN_STATUS_META.succeeded,
  failed: RUN_STATUS_META.failed,
  skipped: {
    label: "Skipped",
    text: "text-neutral-500",
    dot: "bg-neutral-700",
    chip: "bg-neutral-800/50 text-neutral-500 border-neutral-700/50",
    ring: "ring-neutral-700/30",
  },
};

export function isRunActive(status: RunStatus): boolean {
  return status === "running" || status === "waiting";
}

/** The last step that touched each node, so a node shows its newest outcome. */
export function latestStepPerNode(
  steps: MonitorStepPoint[],
): Map<string, MonitorStepPoint> {
  const map = new Map<string, MonitorStepPoint>();
  for (const step of steps) map.set(step.node_id, step);
  return map;
}

export function nodeLabel(
  nodeId: string,
  nodes: { id: string; name: string | null }[],
): string {
  const node = nodes.find((candidate) => candidate.id === nodeId);
  return node?.name || nodeId;
}

export function nodeType(
  nodeId: string,
  nodes: { id: string; type: string | null }[],
): string {
  return nodes.find((candidate) => candidate.id === nodeId)?.type || "";
}

/**
 * Where the run is right now, in one line: active node, waiting gate, the
 * failing step, or its final resting state.
 */
export function describeRun(run: MonitorRunSummary, now = Date.now()): string {
  if (run.active_step) {
    const label = nodeLabel(run.active_step.node_id, run.nodes);
    return `Running ${label} · ${formatDuration(
      Math.max(run.active_step.elapsed_ms, now - run.active_step.started_at),
    )}`;
  }
  if (run.waiting_step)
    return `Waiting for approval at ${nodeLabel(run.waiting_step.node_id, run.nodes)}`;
  if (run.failed_step)
    return `Failed at ${nodeLabel(run.failed_step.node_id, run.nodes)}`;
  if (run.status === "succeeded")
    return `Completed ${run.step_count} step${run.step_count === 1 ? "" : "s"}`;
  if (run.status === "cancelled") return "Cancelled";
  return "Not started";
}

export function shortRunId(runId: string): string {
  const compact = runId.replace(/^run_/, "");
  return compact.length > 8 ? compact.slice(0, 8) : compact;
}
