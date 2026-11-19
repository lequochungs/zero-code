import type { Workflow } from "../core/types.ts";

export interface WorkflowSummary {
  id: string;
  name: string;
  enabled: boolean;
  latest_version: number;
  created_at: number;
  updated_at: number;
}

export interface WorkflowDetails {
  workflow: Workflow;
  toml: string;
  version: number;
  enabled: boolean;
}

export interface WorkflowVersionItem {
  id: number;
  workflow_id: string;
  version: number;
  toml_content: string;
  comment: string | null;
  created_at: number;
  created_by: string | null;
}

export interface RunItem {
  id: string;
  workflow_id: string;
  workflow_version: number;
  status: "running" | "waiting" | "succeeded" | "failed" | "cancelled";
  item_key: string | null;
  triggered_by: string;
  trigger_payload: Record<string, unknown>;
  error: string | null;
  started_at: number;
  finished_at: number | null;
}

export interface RunStepItem {
  id: number;
  run_id: string;
  node_id: string;
  step_index: number;
  status:
    "pending" | "running" | "succeeded" | "failed" | "waiting" | "skipped";
  input: unknown;
  output: unknown;
  error: string | null;
  agent_conversation_id: string | null;
  started_at: number;
  finished_at: number | null;
}

export interface GateItem {
  id: string;
  run_id: string;
  node_id: string;
  status: "waiting" | "approved" | "rejected" | "timed_out";
  prompt: string;
  channel: string;
  respond_by: number | null;
  resolved_at: number | null;
  resolved_by: string | null;
  comment: string | null;
}

const API_BASE = "";

export async function fetchWorkflows(): Promise<WorkflowSummary[]> {
  const res = await fetch(`${API_BASE}/api/workflows`);
  if (!res.ok) throw new Error("Failed to load workflows");
  const data = (await res.json()) as { workflows: WorkflowSummary[] };
  return data.workflows;
}

export async function fetchWorkflow(id: string): Promise<WorkflowDetails> {
  const res = await fetch(`${API_BASE}/api/workflows/${id}`);
  if (!res.ok) throw new Error(`Failed to load workflow ${id}`);
  return (await res.json()) as WorkflowDetails;
}

export async function saveWorkflow(
  toml: string,
  comment?: string,
): Promise<{ id: string; version: number }> {
  const res = await fetch(`${API_BASE}/api/workflows`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ toml, comment }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Failed to save workflow");
  }
  return (await res.json()) as { id: string; version: number };
}

export async function deleteWorkflow(id: string): Promise<boolean> {
  const res = await fetch(`${API_BASE}/api/workflows/${id}`, {
    method: "DELETE",
  });
  if (!res.ok) throw new Error(`Failed to delete workflow ${id}`);
  const data = (await res.json()) as { success: boolean };
  return data.success;
}

export async function setWorkflowEnabled(
  id: string,
  enabled: boolean,
): Promise<{ enabled: boolean }> {
  const res = await fetch(
    `${API_BASE}/api/workflows/${encodeURIComponent(id)}`,
    {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ enabled }),
    },
  );
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Failed to change workflow status");
  }
  return (await res.json()) as { enabled: boolean };
}

export async function fetchWorkflowVersions(
  id: string,
): Promise<WorkflowVersionItem[]> {
  const res = await fetch(`${API_BASE}/api/workflows/${id}/versions`);
  if (!res.ok) throw new Error(`Failed to load versions for ${id}`);
  const data = (await res.json()) as { versions: WorkflowVersionItem[] };
  return data.versions;
}

export async function rollbackWorkflowVersion(
  id: string,
  version: number,
  comment?: string,
): Promise<{ id: string; version: number }> {
  const res = await fetch(`${API_BASE}/api/workflows/${id}/rollback`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ version, comment }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Failed to rollback workflow");
  }
  return (await res.json()) as { id: string; version: number };
}

export async function triggerWorkflowRun(
  id: string,
  payload: Record<string, unknown> = {},
): Promise<{ run: RunItem }> {
  const res = await fetch(`${API_BASE}/api/workflows/${id}/run`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ payload }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Failed to trigger run");
  }
  return (await res.json()) as { run: RunItem };
}

export async function fetchRuns(filters?: {
  workflowId?: string;
  status?: string;
}): Promise<RunItem[]> {
  const query = new URLSearchParams();
  if (filters?.workflowId) query.set("workflow_id", filters.workflowId);
  if (filters?.status) query.set("status", filters.status);
  const res = await fetch(`${API_BASE}/api/runs?${query.toString()}`);
  if (!res.ok) throw new Error("Failed to load runs");
  const data = (await res.json()) as { runs: RunItem[] };
  return data.runs;
}

export async function fetchRunDetails(
  runId: string,
): Promise<{ run: RunItem; steps: RunStepItem[] }> {
  const res = await fetch(`${API_BASE}/api/runs/${runId}`);
  if (!res.ok) throw new Error(`Failed to load run ${runId}`);
  return (await res.json()) as { run: RunItem; steps: RunStepItem[] };
}

export async function cancelRun(runId: string): Promise<boolean> {
  const res = await fetch(`${API_BASE}/api/runs/${runId}/cancel`, {
    method: "POST",
  });
  if (!res.ok) throw new Error(`Failed to cancel run ${runId}`);
  const data = (await res.json()) as { success: boolean };
  return data.success;
}

export async function fetchPendingGates(): Promise<GateItem[]> {
  const res = await fetch(`${API_BASE}/api/gates`);
  if (!res.ok) throw new Error("Failed to load gates");
  const data = (await res.json()) as { gates: GateItem[] };
  return data.gates;
}

export async function resolveGate(
  gateId: string,
  approved: boolean,
  comment?: string,
): Promise<{ success: boolean; run?: RunItem }> {
  const res = await fetch(`/api/gates/${gateId}/resolve`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ approved, comment }),
  });
  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(err.error || "Failed to resolve gate");
  }
  return (await res.json()) as { success: boolean; run?: RunItem };
}

// --- Run monitor -----------------------------------------------------------

export type RunStatus = RunItem["status"];
export type StepStatus = RunStepItem["status"];

export interface MonitorStepPoint {
  id: number;
  node_id: string;
  step_index: number;
  status: StepStatus;
  error: string | null;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
}

export interface MonitorNodeRef {
  id: string;
  type: string | null;
  name: string | null;
  ui?: { x: number; y: number } | null;
}

export interface MonitorRunSummary {
  id: string;
  workflow_id: string;
  workflow_name: string;
  workflow_version: number;
  status: RunStatus;
  item_key: string | null;
  triggered_by: string;
  error: string | null;
  started_at: number;
  finished_at: number | null;
  duration_ms: number | null;
  live_ms: number | null;
  step_count: number;
  node_count: number;
  visited_nodes: string[];
  nodes: MonitorNodeRef[];
  steps: MonitorStepPoint[];
  active_step: {
    node_id: string;
    step_index: number;
    started_at: number;
    elapsed_ms: number;
  } | null;
  waiting_step: {
    node_id: string;
    step_index: number;
    started_at: number;
  } | null;
  failed_step: {
    node_id: string;
    step_index: number;
    error: string | null;
    started_at: number;
  } | null;
  last_step: { node_id: string; status: StepStatus; step_index: number } | null;
}

export interface MonitorWorkflowOption {
  id: string;
  name: string;
  enabled: boolean;
  version: number;
}

export interface MonitorGate {
  id: string;
  run_id: string;
  node_id: string;
  prompt: string;
  channel: string;
  status: GateItem["status"];
}

export interface MonitorSnapshot {
  generated_at: number;
  runs: MonitorRunSummary[];
  totals: Record<string, number>;
  today: Record<string, number>;
  workflows: MonitorWorkflowOption[];
  gates: MonitorGate[];
}

export interface MonitorRunDetail {
  run: RunItem;
  summary: MonitorRunSummary;
  steps: RunStepItem[];
  gates: GateItem[];
  edges: Array<{ from: string; to: string; when?: string }>;
  workflow: Workflow | null;
  now: number;
}

export interface MonitorFilters {
  workflowId?: string;
  status?: string;
  limit?: number;
}

function monitorQuery(filters?: MonitorFilters): string {
  const query = new URLSearchParams();
  if (filters?.workflowId) query.set("workflow_id", filters.workflowId);
  if (filters?.status && filters.status !== "all")
    query.set("status", filters.status);
  if (filters?.limit) query.set("limit", String(filters.limit));
  return query.toString();
}

export async function fetchMonitorSnapshot(
  filters?: MonitorFilters,
): Promise<MonitorSnapshot> {
  const res = await fetch(`/api/monitor?${monitorQuery(filters)}`);
  if (!res.ok) throw new Error("Failed to load the run monitor");
  return (await res.json()) as MonitorSnapshot;
}

export async function fetchMonitorRun(
  runId: string,
): Promise<MonitorRunDetail> {
  const res = await fetch(`/api/monitor/runs/${runId}`);
  if (!res.ok) throw new Error(`Failed to load run ${runId}`);
  return (await res.json()) as MonitorRunDetail;
}

/**
 * Live monitor feed. EventSource reconnects on its own, so the caller only has
 * to close it. Resolves to an unsubscribe function.
 */
export function openMonitorStream(
  filters: MonitorFilters | undefined,
  handlers: {
    onSnapshot: (snapshot: MonitorSnapshot) => void;
    onStateChange?: (state: "live" | "reconnecting") => void;
  },
): () => void {
  const source = new EventSource(
    `/api/monitor/stream?${monitorQuery(filters)}`,
  );
  source.addEventListener("snapshot", (event) => {
    try {
      handlers.onSnapshot(
        JSON.parse((event as MessageEvent).data) as MonitorSnapshot,
      );
      handlers.onStateChange?.("live");
    } catch {
      // A malformed frame is dropped; the next tick replaces it.
    }
  });
  source.onerror = () => handlers.onStateChange?.("reconnecting");
  return () => source.close();
}

export interface CompleteLLMRequest {
  provider?: string;
  model?: string;
  prompt: string;
  system_prompt?: string;
  temperature?: number;
  output_format?: "json";
}

export interface CompleteLLMResponse {
  text: string;
  summary?: string;
  model: string;
  provider: string;
  data?: unknown;
}

export async function completeLLM(
  req: CompleteLLMRequest,
): Promise<CompleteLLMResponse> {
  const res = await fetch("/api/providers/complete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(req),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `LLM request failed: HTTP ${res.status}`);
  }
  return data as CompleteLLMResponse;
}
