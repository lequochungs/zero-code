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
  const res = await fetch(`${API_BASE}/api/gates/${gateId}/resolve`, {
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
