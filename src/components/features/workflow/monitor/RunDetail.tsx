import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  Ban,
  CheckCircle2,
  CircleDashed,
  Clock,
  ExternalLink,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Timer,
  UserRound,
  XCircle,
} from "lucide-react";
import { Link } from "react-router";
import { cn } from "#/utils/utils";
import {
  cancelRun,
  fetchMonitorRun,
  resolveGate,
  type MonitorRunDetail,
  type RunStatus,
  type StepStatus,
} from "#/workflow/client/api";
import { JsonBlock } from "./JsonBlock";
import { StatusBadge } from "./StatusBadge";
import {
  describeRun,
  formatDateTime,
  formatDuration,
  nodeLabel,
  shortRunId,
  STEP_STATUS_META,
} from "./monitor-format";
import { useNow } from "./use-monitor-feed";

function StepIcon({ status }: { status: StepStatus }) {
  switch (status) {
    case "running":
      return <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-300" />;
    case "succeeded":
      return <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />;
    case "failed":
      return <XCircle className="h-3.5 w-3.5 text-rose-400" />;
    case "waiting":
      return <Timer className="h-3.5 w-3.5 text-violet-300" />;
    case "skipped":
      return <Ban className="h-3.5 w-3.5 text-neutral-600" />;
    default:
      return <CircleDashed className="h-3.5 w-3.5 text-neutral-600" />;
  }
}

function Metric({
  label,
  value,
  tone = "neutral",
  mono = true,
}: {
  label: string;
  value: string;
  tone?: "neutral" | "amber" | "rose" | "emerald";
  mono?: boolean;
}) {
  const tones = {
    neutral: "text-neutral-200",
    amber: "text-amber-300",
    rose: "text-rose-300",
    emerald: "text-emerald-300",
  } as const;
  return (
    <div className="rounded-lg border border-neutral-800/70 bg-neutral-900/40 px-2.5 py-1.5">
      <div className="text-[9px] font-medium tracking-wide text-neutral-500 uppercase">
        {label}
      </div>
      <div
        className={cn(
          "mt-0.5 truncate text-xs font-semibold",
          mono && "font-mono tabular-nums",
          tones[tone],
        )}
        title={value}
      >
        {value}
      </div>
    </div>
  );
}

export function RunDetail({
  runId,
  status,
  fallbackNow,
  onChanged,
}: {
  runId: string;
  /** Live status from the snapshot, so the header reacts before the fetch. */
  status: RunStatus;
  fallbackNow: number;
  onChanged: () => void;
}) {
  const [detail, setDetail] = useState<MonitorRunDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const now = useNow(1000);
  const active = status === "running" || status === "waiting";

  const load = useCallback(
    (silent = false) => {
      if (!silent) setError(null);
      fetchMonitorRun(runId)
        .then((data) => setDetail(data))
        .catch((err: unknown) =>
          setError(err instanceof Error ? err.message : String(err)),
        );
    },
    [runId],
  );

  useEffect(() => {
    setDetail(null);
    load();
  }, [load]);

  // While the run is live, poll the detail so outputs appear as steps finish.
  useEffect(() => {
    if (!active) return undefined;
    const timer = window.setInterval(() => load(true), 1500);
    return () => window.clearInterval(timer);
  }, [active, load]);

  const summary = detail?.summary;
  const steps = detail?.steps ?? [];
  const gates = detail?.gates ?? [];

  const totals = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const step of steps)
      counts[step.status] = (counts[step.status] ?? 0) + 1;
    return counts;
  }, [steps]);

  const handleCancel = async () => {
    setBusy(true);
    try {
      await cancelRun(runId);
      load();
      onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleGate = async (gateId: string, approved: boolean) => {
    setBusy(true);
    try {
      await resolveGate(gateId, approved);
      load();
      onChanged();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (error && !detail) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-2 p-6 text-center">
        <AlertTriangle className="h-7 w-7 text-rose-400" />
        <p className="text-xs text-rose-300">{error}</p>
        <button
          type="button"
          onClick={() => load()}
          className="mt-1 rounded-lg border border-neutral-700 px-3 py-1.5 text-[11px] text-neutral-300 hover:bg-neutral-800"
        >
          Retry
        </button>
      </div>
    );
  }

  if (!detail || !summary) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-neutral-500">
        <Loader2 className="h-4 w-4 animate-spin" />
        Loading run…
      </div>
    );
  }

  const pendingGates = gates.filter((gate) => gate.status === "waiting");

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Header */}
      <div className="shrink-0 border-b border-neutral-800/80 px-4 py-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <StatusBadge status={detail.run.status} />
              <h2 className="truncate text-sm font-semibold text-white">
                {summary.workflow_name}
              </h2>
              <span className="rounded bg-neutral-800/80 px-1.5 py-0.5 font-mono text-[10px] text-neutral-400">
                v{summary.workflow_version}
              </span>
            </div>
            <p className="mt-1 font-mono text-[10px] text-neutral-500">
              {detail.run.id}
            </p>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={() => load()}
              title="Reload run details"
              className="rounded-lg border border-neutral-800 p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
            >
              <RefreshCw className="h-3.5 w-3.5" />
            </button>
            <Link
              to={`/workflows/${summary.workflow_id}`}
              title="Open the workflow canvas"
              className="rounded-lg border border-neutral-800 p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </Link>
            {active ? (
              <button
                type="button"
                disabled={busy}
                onClick={handleCancel}
                className="flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/10 px-2.5 py-1.5 text-[11px] font-medium text-rose-300 hover:bg-rose-500/20 disabled:opacity-50"
              >
                <Ban className="h-3 w-3" />
                Cancel
              </button>
            ) : null}
          </div>
        </div>

        <p
          className={cn(
            "mt-2 text-xs",
            detail.run.status === "failed"
              ? "text-rose-300"
              : active
                ? "text-amber-200"
                : "text-neutral-400",
          )}
        >
          {describeRun(summary, now || fallbackNow)}
        </p>

        <div className="mt-2.5 grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          <Metric
            label={active ? "Elapsed" : "Duration"}
            value={formatDuration(
              active && summary.live_ms !== null
                ? (now || fallbackNow) - summary.started_at
                : summary.duration_ms,
            )}
            tone={active ? "amber" : "neutral"}
          />
          <Metric label="Steps" value={String(summary.step_count)} />
          <Metric
            label="Nodes"
            value={`${summary.visited_nodes.length}/${summary.node_count}`}
          />
          <Metric
            label="Started"
            value={formatDateTime(summary.started_at)}
            mono={false}
          />
        </div>

        <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10px] text-neutral-500">
          <span className="flex items-center gap-1">
            <UserRound className="h-2.5 w-2.5" />
            {summary.triggered_by}
          </span>
          {summary.item_key ? (
            <span className="rounded bg-sky-500/10 px-1.5 py-0.5 font-mono text-sky-300">
              item: {summary.item_key}
            </span>
          ) : null}
          {summary.finished_at ? (
            <span className="flex items-center gap-1">
              <Clock className="h-2.5 w-2.5" />
              finished {formatDateTime(summary.finished_at)}
            </span>
          ) : null}
        </div>

        {/* Step outcome summary */}
        <div className="mt-2 flex flex-wrap gap-1.5">
          {(
            [
              "succeeded",
              "running",
              "waiting",
              "failed",
              "skipped",
            ] as StepStatus[]
          )
            .filter((key) => (totals[key] ?? 0) > 0)
            .map((key) => (
              <span
                key={key}
                className={cn(
                  "inline-flex items-center gap-1 rounded-full border px-1.5 py-0.5 text-[9px] font-medium",
                  STEP_STATUS_META[key].chip,
                )}
              >
                {STEP_STATUS_META[key].label} {totals[key]}
              </span>
            ))}
        </div>
      </div>

      <div className="min-h-0 flex-1 space-y-3 overflow-y-auto px-4 py-3">
        {error ? (
          <p
            role="alert"
            className="rounded-lg border border-rose-500/30 bg-rose-500/10 px-2.5 py-2 text-[11px] text-rose-300"
          >
            {error}
          </p>
        ) : null}

        {detail.run.error ? (
          <div className="rounded-lg border border-rose-500/40 bg-rose-500/10 p-2.5">
            <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-rose-300 uppercase">
              <AlertTriangle className="h-3 w-3" />
              Run error
            </div>
            <p className="mt-1 font-mono text-[11px] break-words whitespace-pre-wrap text-rose-200">
              {detail.run.error}
            </p>
          </div>
        ) : null}

        {pendingGates.length > 0 ? (
          <div className="space-y-2">
            {pendingGates.map((gate) => (
              <div
                key={gate.id}
                className="rounded-lg border border-violet-500/40 bg-violet-500/10 p-2.5"
              >
                <div className="flex items-center gap-1.5 text-[10px] font-semibold tracking-wide text-violet-300 uppercase">
                  <ShieldCheck className="h-3 w-3" />
                  Approval needed · {gate.node_id}
                </div>
                <p className="mt-1 text-[11px] text-violet-100">
                  {gate.prompt}
                </p>
                <div className="mt-2 flex items-center gap-2">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleGate(gate.id, true)}
                    className="rounded-md bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                  >
                    Approve
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => handleGate(gate.id, false)}
                    className="rounded-md border border-neutral-700 px-2.5 py-1 text-[11px] font-medium text-neutral-300 hover:bg-neutral-800 disabled:opacity-50"
                  >
                    Reject
                  </button>
                </div>
              </div>
            ))}
          </div>
        ) : null}

        <JsonBlock label="Trigger payload" value={detail.run.trigger_payload} />

        {/* Timeline */}
        <div>
          <div className="mb-1.5 flex items-center justify-between">
            <h3 className="text-[10px] font-semibold tracking-wider text-neutral-400 uppercase">
              Step timeline
            </h3>
            <span className="font-mono text-[10px] text-neutral-600">
              {steps.length}
            </span>
          </div>

          {steps.length === 0 ? (
            <p className="rounded-lg border border-dashed border-neutral-800 px-3 py-4 text-center text-[11px] text-neutral-600">
              No steps recorded yet.
            </p>
          ) : (
            <ol className="relative space-y-1.5 border-l border-neutral-800 pl-3">
              {steps.map((step, index) => {
                const duration =
                  step.finished_at !== null
                    ? step.finished_at - step.started_at
                    : step.status === "running"
                      ? (now || fallbackNow) - step.started_at
                      : null;
                const label = nodeLabel(step.node_id, summary.nodes);
                return (
                  <li key={step.id} className="relative">
                    <span
                      className={cn(
                        "absolute top-2 -left-[18px] flex h-3 w-3 items-center justify-center rounded-full ring-2 ring-neutral-950",
                        STEP_STATUS_META[step.status].dot,
                        step.status === "running" && "animate-pulse",
                      )}
                    />
                    <div
                      className={cn(
                        "rounded-lg border px-2.5 py-2",
                        step.status === "failed"
                          ? "border-rose-500/30 bg-rose-500/5"
                          : step.status === "running"
                            ? "border-amber-500/30 bg-amber-500/5"
                            : "border-neutral-800/80 bg-neutral-900/40",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex min-w-0 items-center gap-1.5">
                          <StepIcon status={step.status} />
                          <span className="truncate text-[11px] font-semibold text-neutral-200">
                            {label}
                          </span>
                          <span className="shrink-0 font-mono text-[9px] text-neutral-600">
                            #{index}
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <span className="font-mono text-[9px] text-neutral-500">
                            {formatDuration(duration)}
                          </span>
                          <span
                            className={cn(
                              "rounded px-1 py-0.5 text-[9px] font-medium",
                              STEP_STATUS_META[step.status].chip,
                            )}
                          >
                            {STEP_STATUS_META[step.status].label}
                          </span>
                        </div>
                      </div>
                      {step.error ? (
                        <p className="mt-1 font-mono text-[10px] break-words whitespace-pre-wrap text-rose-300">
                          {step.error}
                        </p>
                      ) : null}
                      <div className="mt-1.5 space-y-1">
                        <JsonBlock
                          label="Output"
                          value={step.output}
                          defaultOpen={step.status === "failed"}
                          tone={step.status === "failed" ? "error" : "neutral"}
                          maxHeight={220}
                          emptyLabel="no output"
                        />
                        <JsonBlock
                          label="Input context"
                          value={step.input}
                          maxHeight={220}
                          emptyLabel="no context"
                        />
                      </div>
                    </div>
                  </li>
                );
              })}
            </ol>
          )}
        </div>

        {gates.length > 0 ? (
          <div>
            <h3 className="mb-1.5 text-[10px] font-semibold tracking-wider text-neutral-400 uppercase">
              Approvals
            </h3>
            <div className="space-y-1">
              {gates.map((gate) => (
                <div
                  key={gate.id}
                  className="rounded-lg border border-neutral-800/80 bg-neutral-900/40 px-2.5 py-1.5"
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[11px] text-neutral-300">
                      {gate.node_id}
                    </span>
                    <span className="shrink-0 font-mono text-[9px] text-neutral-500">
                      {gate.status}
                      {gate.resolved_by ? ` · ${gate.resolved_by}` : ""}
                    </span>
                  </div>
                  <p className="mt-0.5 text-[10px] text-neutral-500">
                    {gate.prompt}
                  </p>
                  {gate.comment ? (
                    <p className="mt-0.5 text-[10px] text-neutral-400">
                      “{gate.comment}”
                    </p>
                  ) : null}
                </div>
              ))}
            </div>
          </div>
        ) : null}

        <p className="pt-1 pb-2 font-mono text-[9px] text-neutral-700">
          {shortRunId(detail.run.id)} · snapshot {formatDateTime(detail.now)}
        </p>
      </div>
    </div>
  );
}
