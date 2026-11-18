import { useMemo, useState } from "react";
import {
  ArrowUpRight,
  ChevronRight,
  Filter,
  GitBranch,
  Search,
  UserRound,
} from "lucide-react";
import { cn } from "#/utils/utils";
import type { MonitorRunSummary, RunStatus } from "#/workflow/client/api";
import { StatusBadge } from "./StatusBadge";
import { StepStrip } from "./StepStrip";
import {
  describeRun,
  formatDuration,
  formatRelative,
  isRunActive,
  shortRunId,
} from "./monitor-format";

export interface RunListProps {
  runs: MonitorRunSummary[];
  selectedRunId: string | null;
  onSelect: (runId: string) => void;
  now: number;
  /** Filter chips shown above the list. */
  statusFilter: string;
  onStatusFilterChange: (status: string) => void;
  workflowId: string;
  onWorkflowChange: (workflowId: string) => void;
  workflows: { id: string; name: string }[];
  totals: Record<string, number>;
}

const STATUS_TABS: { value: RunStatus | "all"; label: string }[] = [
  { value: "all", label: "All" },
  { value: "running", label: "Running" },
  { value: "waiting", label: "Waiting" },
  { value: "succeeded", label: "Succeeded" },
  { value: "failed", label: "Failed" },
  { value: "cancelled", label: "Cancelled" },
];

export function RunList({
  runs,
  selectedRunId,
  onSelect,
  now,
  statusFilter,
  onStatusFilterChange,
  workflowId,
  onWorkflowChange,
  workflows,
  totals,
}: RunListProps) {
  const [search, setSearch] = useState("");
  const [activeOnly, setActiveOnly] = useState(false);

  const filtered = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return runs.filter((run) => {
      if (activeOnly && !isRunActive(run.status)) return false;
      if (!needle) return true;
      return (
        run.id.toLowerCase().includes(needle) ||
        run.workflow_name.toLowerCase().includes(needle) ||
        run.workflow_id.toLowerCase().includes(needle) ||
        (run.item_key ?? "").toLowerCase().includes(needle) ||
        (run.active_step?.node_id ?? "").toLowerCase().includes(needle) ||
        (run.failed_step?.node_id ?? "").toLowerCase().includes(needle)
      );
    });
  }, [runs, search, activeOnly]);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {/* Filters */}
      <div className="shrink-0 space-y-2.5 border-b border-neutral-800/80 px-4 py-3">
        <div className="flex items-center gap-2">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-neutral-500" />
            <input
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Search run, workflow, node, item…"
              aria-label="Search runs"
              className="w-full rounded-lg border border-neutral-800 bg-neutral-900/80 py-1.5 pr-2 pl-8 text-xs text-neutral-200 placeholder:text-neutral-500 focus:border-sky-500/60 focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => setActiveOnly((value) => !value)}
            aria-pressed={activeOnly}
            title="Only runs that are running or waiting"
            className={cn(
              "flex h-[30px] items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors",
              activeOnly
                ? "border-amber-500/40 bg-amber-500/15 text-amber-300"
                : "border-neutral-800 bg-neutral-900/80 text-neutral-400 hover:text-neutral-200",
            )}
          >
            <Filter className="h-3 w-3" />
            Live
          </button>
        </div>

        <div className="flex items-center gap-2">
          <label htmlFor="monitor-workflow-filter" className="sr-only">
            Filter by workflow
          </label>
          <select
            id="monitor-workflow-filter"
            value={workflowId}
            onChange={(event) => onWorkflowChange(event.target.value)}
            className="h-[30px] min-w-0 flex-1 rounded-lg border border-neutral-800 bg-neutral-900/80 px-2 text-[11px] text-neutral-300 focus:border-sky-500/60 focus:outline-none"
          >
            <option value="">All workflows</option>
            {workflows.map((workflow) => (
              <option key={workflow.id} value={workflow.id}>
                {workflow.name} · {workflow.id}
              </option>
            ))}
          </select>
        </div>

        <div
          className="flex items-center gap-1 overflow-x-auto"
          role="tablist"
          aria-label="Filter runs by status"
        >
          {STATUS_TABS.map((tab) => {
            const count =
              tab.value === "all"
                ? (totals.all ?? 0)
                : (totals[tab.value] ?? 0);
            const active = statusFilter === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => onStatusFilterChange(tab.value)}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                  active
                    ? "border-sky-500/40 bg-sky-500/15 text-sky-300"
                    : "border-neutral-800 bg-neutral-900/60 text-neutral-400 hover:text-neutral-200",
                )}
              >
                {tab.label}
                <span
                  className={cn(
                    "rounded-full px-1 font-mono text-[9px]",
                    active
                      ? "bg-sky-500/20 text-sky-200"
                      : "bg-neutral-800 text-neutral-500",
                  )}
                >
                  {count}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Rows */}
      <div className="min-h-0 flex-1 overflow-y-auto">
        {filtered.length === 0 ? (
          <div className="flex h-full flex-col items-center justify-center gap-2 px-6 py-16 text-center">
            <GitBranch className="h-8 w-8 text-neutral-700" />
            <p className="text-sm font-medium text-neutral-400">
              No runs match these filters
            </p>
            <p className="max-w-xs text-xs text-neutral-600">
              Trigger a workflow from the canvas or run it from the monitor to
              see live steps here.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-neutral-900">
            {filtered.map((run) => {
              const active = isRunActive(run.status);
              const selected = run.id === selectedRunId;
              return (
                <li key={run.id}>
                  <button
                    type="button"
                    onClick={() => onSelect(run.id)}
                    aria-current={selected ? "true" : undefined}
                    className={cn(
                      "group relative w-full px-4 py-3 text-left transition-colors",
                      selected
                        ? "bg-sky-500/[0.07]"
                        : "hover:bg-neutral-900/60",
                    )}
                  >
                    {selected ? (
                      <span className="absolute inset-y-0 left-0 w-[2px] bg-sky-400" />
                    ) : null}

                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5">
                          <StatusBadge status={run.status} size="xs" />
                          <span className="truncate text-xs font-semibold text-neutral-100">
                            {run.workflow_name}
                          </span>
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 font-mono text-[10px] text-neutral-500">
                          <span className="text-neutral-400">
                            {shortRunId(run.id)}
                          </span>
                          <span className="text-neutral-700">·</span>
                          <span>v{run.workflow_version}</span>
                          {run.item_key ? (
                            <>
                              <span className="text-neutral-700">·</span>
                              <span
                                className="max-w-[110px] truncate text-sky-400/80"
                                title={run.item_key}
                              >
                                {run.item_key}
                              </span>
                            </>
                          ) : null}
                        </div>
                      </div>
                      <div className="shrink-0 text-right">
                        <div
                          className={cn(
                            "font-mono text-[11px] tabular-nums",
                            active ? "text-amber-300" : "text-neutral-400",
                          )}
                        >
                          {formatDuration(
                            active && run.live_ms !== null
                              ? now - run.started_at
                              : run.duration_ms,
                          )}
                        </div>
                        <div className="mt-0.5 text-[10px] text-neutral-600">
                          {formatRelative(run.started_at, now)}
                        </div>
                      </div>
                    </div>

                    <p
                      className={cn(
                        "mt-1.5 truncate text-[11px]",
                        run.status === "failed" && run.failed_step
                          ? "text-rose-300/90"
                          : active
                            ? "text-amber-200/80"
                            : "text-neutral-500",
                      )}
                    >
                      {describeRun(run, now)}
                    </p>

                    <div className="mt-2 flex items-center gap-2">
                      <StepStrip run={run} className="flex-1" max={24} />
                      <span className="shrink-0 font-mono text-[9px] text-neutral-600">
                        {run.step_count}
                      </span>
                      <ChevronRight
                        className={cn(
                          "h-3.5 w-3.5 shrink-0 transition-transform",
                          selected
                            ? "translate-x-0 text-sky-400"
                            : "-translate-x-0.5 text-neutral-700 group-hover:translate-x-0 group-hover:text-neutral-400",
                        )}
                      />
                    </div>

                    <div className="mt-1.5 flex items-center gap-2 text-[10px] text-neutral-600">
                      <span className="flex items-center gap-1">
                        <UserRound className="h-2.5 w-2.5" />
                        {run.triggered_by}
                      </span>
                      <span className="flex items-center gap-1">
                        <ArrowUpRight className="h-2.5 w-2.5" />
                        {run.workflow_id}
                      </span>
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <div className="shrink-0 border-t border-neutral-800/80 px-4 py-1.5 text-[10px] text-neutral-600">
        {filtered.length} of {runs.length} run{runs.length === 1 ? "" : "s"}
        {statusFilter !== "all" ? ` · ${statusFilter}` : ""}
        {workflowId ? ` · ${workflowId}` : ""}
      </div>
    </div>
  );
}
