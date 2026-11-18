import { useCallback, useEffect, useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Gauge,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Timer,
  Workflow as WorkflowIcon,
} from "lucide-react";
import { Link } from "react-router";
import { cn } from "#/utils/utils";
import type { MonitorRunSummary } from "#/workflow/client/api";
import { RunDetail } from "./RunDetail";
import { RunList } from "./RunList";
import { useMonitorFeed } from "./use-monitor-feed";
import { formatDuration } from "./monitor-format";

const SELECTED_RUN_KEY = "zero-code:monitor:selected-run";

function KpiCard({
  label,
  value,
  hint,
  icon: Icon,
  tone = "neutral",
  active = false,
  onClick,
}: {
  label: string;
  value: string;
  hint?: string;
  icon: typeof Activity;
  tone?: "neutral" | "amber" | "violet" | "emerald" | "rose";
  active?: boolean;
  onClick?: () => void;
}) {
  const tones = {
    neutral: "text-neutral-300",
    amber: "text-amber-300",
    violet: "text-violet-300",
    emerald: "text-emerald-300",
    rose: "text-rose-300",
  } as const;
  const surfaces = {
    neutral: "border-neutral-800/80 bg-neutral-900/50",
    amber: "border-amber-500/25 bg-amber-500/[0.06]",
    violet: "border-violet-500/25 bg-violet-500/[0.06]",
    emerald: "border-emerald-500/25 bg-emerald-500/[0.06]",
    rose: "border-rose-500/25 bg-rose-500/[0.06]",
  } as const;

  const content = (
    <>
      <div className="flex items-center justify-between">
        <span className="text-[9px] font-semibold tracking-wider text-neutral-500 uppercase">
          {label}
        </span>
        <Icon className={cn("h-3.5 w-3.5", tones[tone])} />
      </div>
      <div
        className={cn(
          "mt-1 font-mono text-xl leading-none font-bold tabular-nums",
          tones[tone],
        )}
      >
        {value}
      </div>
      {hint ? (
        <div className="mt-1 truncate text-[10px] text-neutral-500">{hint}</div>
      ) : null}
    </>
  );

  if (!onClick)
    return (
      <div className={cn("rounded-xl border px-3 py-2.5", surfaces[tone])}>
        {content}
      </div>
    );

  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className={cn(
        "rounded-xl border px-3 py-2.5 text-left transition-colors hover:border-neutral-700",
        surfaces[tone],
        active && "ring-2 ring-sky-500/40",
      )}
    >
      {content}
    </button>
  );
}

function ConnectionPill({
  connection,
  at,
}: {
  connection: "connecting" | "live" | "reconnecting" | "polling";
  at: number;
}) {
  const meta =
    connection === "live"
      ? {
          label: "Live",
          dot: "bg-emerald-400",
          text: "text-emerald-300",
          pulse: true,
        }
      : connection === "polling"
        ? {
            label: "Polling",
            dot: "bg-amber-400",
            text: "text-amber-300",
            pulse: false,
          }
        : connection === "reconnecting"
          ? {
              label: "Reconnecting",
              dot: "bg-rose-400",
              text: "text-rose-300",
              pulse: true,
            }
          : {
              label: "Connecting",
              dot: "bg-neutral-500",
              text: "text-neutral-400",
              pulse: true,
            };
  return (
    <span
      className="flex items-center gap-1.5 rounded-full border border-neutral-800 bg-neutral-900/70 px-2.5 py-1 text-[10px] font-medium"
      title={`Last snapshot ${new Date(at).toLocaleTimeString()}`}
    >
      <span className="relative flex h-1.5 w-1.5">
        {meta.pulse ? (
          <span
            className={cn(
              "absolute inline-flex h-full w-full animate-ping rounded-full opacity-70",
              meta.dot,
            )}
          />
        ) : null}
        <span
          className={cn(
            "relative inline-flex h-1.5 w-1.5 rounded-full",
            meta.dot,
          )}
        />
      </span>
      <span className={meta.text}>{meta.label}</span>
    </span>
  );
}

export function RunMonitorPage({
  initialRunId = null,
}: {
  initialRunId?: string | null;
}) {
  const [statusFilter, setStatusFilter] = useState("all");
  const [workflowId, setWorkflowId] = useState("");
  const [selectedRunId, setSelectedRunId] = useState<string | null>(
    () =>
      initialRunId ??
      (typeof window === "undefined"
        ? null
        : window.localStorage.getItem(SELECTED_RUN_KEY)),
  );

  const filters = useMemo(
    () => ({
      workflowId: workflowId || undefined,
      status: statusFilter,
      limit: 100,
    }),
    [workflowId, statusFilter],
  );
  const { snapshot, connection, error, now, refresh } = useMonitorFeed(filters);

  const selectedRun = useMemo(
    () => snapshot?.runs.find((run) => run.id === selectedRunId) ?? null,
    [snapshot, selectedRunId],
  );

  // Auto-select the newest live run on first load, so the monitor opens on
  // something useful instead of an empty pane.
  useEffect(() => {
    if (selectedRunId || !snapshot || snapshot.runs.length === 0) return;
    const live = snapshot.runs.find(
      (run) => run.status === "running" || run.status === "waiting",
    );
    setSelectedRunId((live ?? snapshot.runs[0]).id);
  }, [selectedRunId, snapshot]);

  const select = useCallback((runId: string) => {
    setSelectedRunId(runId);
    try {
      window.localStorage.setItem(SELECTED_RUN_KEY, runId);
    } catch {
      // Private mode; selection just will not survive a reload.
    }
  }, []);

  const kpis = useMemo(() => {
    const runs: MonitorRunSummary[] = snapshot?.runs ?? [];
    const active = runs.filter(
      (run) => run.status === "running" || run.status === "waiting",
    );
    const today = snapshot?.today ?? {};
    const succeeded = today.succeeded ?? 0;
    const failed = today.failed ?? 0;
    const cancelled = today.cancelled ?? 0;
    const finishedToday = succeeded + failed + cancelled;
    const completed = runs.filter(
      (run) => run.status === "succeeded" && run.duration_ms !== null,
    );
    const avg =
      completed.length > 0
        ? completed.reduce((sum, run) => sum + (run.duration_ms ?? 0), 0) /
          completed.length
        : null;
    return {
      active: active.length,
      activeRun: active[0] ?? null,
      runningToday: today.running ?? 0,
      waiting: snapshot?.gates.length ?? 0,
      failedToday: failed,
      finishedToday,
      succeededToday: succeeded,
      successRate:
        finishedToday > 0
          ? Math.round((succeeded / finishedToday) * 100)
          : null,
      avg,
      total: snapshot?.totals.all ?? 0,
    };
  }, [snapshot]);

  return (
    <div className="flex h-full min-h-0 flex-col bg-neutral-950 text-neutral-100">
      {/* Header */}
      <header className="shrink-0 border-b border-neutral-800/80 px-4 py-3 lg:px-6">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <Activity className="h-4 w-4 text-emerald-400" />
              <h1 className="text-base font-semibold tracking-tight text-white">
                Workflow Monitor
              </h1>
              <ConnectionPill
                connection={connection}
                at={snapshot?.generated_at ?? now}
              />
            </div>
            <p className="mt-1 text-[11px] text-neutral-500">
              Live runs, the step executing right now, and every step payload
              for debugging.
            </p>
          </div>
          <div className="flex items-center gap-1.5">
            <Link
              to="/workflows"
              className="flex items-center gap-1.5 rounded-lg border border-neutral-800 px-2.5 py-1.5 text-[11px] font-medium text-neutral-300 hover:bg-neutral-800"
            >
              <WorkflowIcon className="h-3.5 w-3.5" />
              Workflows
            </Link>
            <button
              type="button"
              onClick={refresh}
              className="flex items-center gap-1.5 rounded-lg border border-neutral-800 px-2.5 py-1.5 text-[11px] font-medium text-neutral-300 hover:bg-neutral-800"
            >
              <RefreshCw className="h-3.5 w-3.5" />
              Refresh
            </button>
          </div>
        </div>

        {/* KPIs */}
        <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          <KpiCard
            label="Active"
            value={String(kpis.active)}
            hint={
              kpis.activeRun
                ? `${kpis.activeRun.workflow_name} · ${
                    kpis.activeRun.active_step?.node_id ?? "pending"
                  }`
                : "nothing running"
            }
            icon={Activity}
            tone={kpis.active > 0 ? "amber" : "neutral"}
            onClick={() => setStatusFilter("running")}
            active={statusFilter === "running"}
          />
          <KpiCard
            label="Gates"
            value={String(kpis.waiting)}
            hint={kpis.waiting > 0 ? "awaiting approval" : "none pending"}
            icon={ShieldCheck}
            tone={kpis.waiting > 0 ? "violet" : "neutral"}
            onClick={() => setStatusFilter("waiting")}
            active={statusFilter === "waiting"}
          />
          <KpiCard
            label="Success today"
            value={kpis.successRate === null ? "—" : `${kpis.successRate}%`}
            hint={`${kpis.succeededToday} of ${kpis.finishedToday} finished`}
            icon={CheckCircle2}
            tone={
              kpis.successRate === null
                ? "neutral"
                : kpis.successRate >= 80
                  ? "emerald"
                  : "amber"
            }
          />
          <KpiCard
            label="Failed today"
            value={String(kpis.failedToday)}
            hint={kpis.failedToday > 0 ? "needs a look" : "clean"}
            icon={AlertTriangle}
            tone={kpis.failedToday > 0 ? "rose" : "neutral"}
            onClick={() => setStatusFilter("failed")}
            active={statusFilter === "failed"}
          />
          <KpiCard
            label="Avg duration"
            value={formatDuration(kpis.avg)}
            hint="last 100 successful runs"
            icon={Timer}
          />
          <KpiCard
            label="Total runs"
            value={String(kpis.total)}
            hint={`${snapshot?.workflows.length ?? 0} workflows`}
            icon={Gauge}
            onClick={() => {
              setStatusFilter("all");
              setWorkflowId("");
            }}
          />
        </div>
      </header>

      {error ? (
        <div className="shrink-0 border-b border-rose-500/30 bg-rose-500/10 px-4 py-2 text-[11px] text-rose-300">
          {error}
        </div>
      ) : null}

      {/* Split: list + detail */}
      <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
        <div className="flex min-h-0 w-full flex-col border-neutral-800/80 lg:w-[340px] lg:shrink-0 lg:border-r xl:w-[380px]">
          {snapshot ? (
            <RunList
              runs={snapshot.runs}
              selectedRunId={selectedRunId}
              onSelect={select}
              now={now}
              statusFilter={statusFilter}
              onStatusFilterChange={setStatusFilter}
              workflowId={workflowId}
              onWorkflowChange={setWorkflowId}
              workflows={snapshot.workflows}
              totals={snapshot.totals}
            />
          ) : (
            <div className="flex flex-1 items-center justify-center gap-2 text-xs text-neutral-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              Loading runs…
            </div>
          )}
        </div>

        <div className="flex min-h-0 min-w-0 flex-1 flex-col border-t border-neutral-800/80 lg:border-t-0">
          {selectedRunId ? (
            <RunDetail
              key={selectedRunId}
              runId={selectedRunId}
              status={selectedRun?.status ?? "running"}
              fallbackNow={now}
              onChanged={refresh}
            />
          ) : (
            <div className="flex flex-1 flex-col items-center justify-center gap-2 px-6 text-center">
              <Activity className="h-9 w-9 text-neutral-700" />
              <p className="text-sm font-medium text-neutral-400">
                Select a run to inspect it
              </p>
              <p className="max-w-sm text-xs text-neutral-600">
                Step inputs, outputs, errors, durations and pending approvals
                all appear here, streamed while the run is in flight.
              </p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
