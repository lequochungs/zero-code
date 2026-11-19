import { DatabaseSync } from "node:sqlite";
import { parseToml } from "../core/parse.ts";
import { WORKFLOW_TEMPLATES } from "../core/templates.ts";
import type { Workflow } from "../core/types.ts";

export interface WorkflowRecord {
  id: string;
  name: string;
  enabled: boolean;
  latest_version: number;
  created_at: number;
  updated_at: number;
}

export interface WorkflowVersionRecord {
  id: number;
  workflow_id: string;
  version: number;
  toml_content: string;
  comment: string | null;
  created_at: number;
  created_by: string | null;
}

export interface RunRecord {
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

export interface StepRecord {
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

export interface GateRecord {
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

export class WorkflowStore {
  private db: DatabaseSync;

  constructor(dbPath: string = ":memory:") {
    this.db = new DatabaseSync(dbPath);
    this.init();
  }

  public close(): void {
    this.db.close();
  }

  private init(): void {
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS workflows (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workflow_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        workflow_id TEXT NOT NULL,
        version INTEGER NOT NULL,
        toml_content TEXT NOT NULL,
        comment TEXT,
        created_at INTEGER NOT NULL,
        created_by TEXT,
        FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE,
        UNIQUE (workflow_id, version)
      );

      CREATE TABLE IF NOT EXISTS runs (
        id TEXT PRIMARY KEY,
        workflow_id TEXT NOT NULL,
        workflow_version INTEGER NOT NULL,
        status TEXT NOT NULL,
        item_key TEXT,
        triggered_by TEXT NOT NULL,
        trigger_payload TEXT NOT NULL,
        error TEXT,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS run_steps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        run_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        step_index INTEGER NOT NULL,
        status TEXT NOT NULL,
        input TEXT,
        output TEXT,
        error TEXT,
        agent_conversation_id TEXT,
        started_at INTEGER NOT NULL,
        finished_at INTEGER,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS gates (
        id TEXT PRIMARY KEY,
        run_id TEXT NOT NULL,
        node_id TEXT NOT NULL,
        status TEXT NOT NULL,
        prompt TEXT NOT NULL,
        channel TEXT NOT NULL DEFAULT 'inbox',
        respond_by INTEGER,
        resolved_at INTEGER,
        resolved_by TEXT,
        comment TEXT,
        FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_workflow_versions_wf ON workflow_versions(workflow_id);
      CREATE INDEX IF NOT EXISTS idx_runs_wf ON runs(workflow_id);
      CREATE INDEX IF NOT EXISTS idx_runs_status ON runs(status);
      CREATE INDEX IF NOT EXISTS idx_runs_item ON runs(workflow_id, item_key);
      CREATE INDEX IF NOT EXISTS idx_run_steps_run ON run_steps(run_id);
      CREATE INDEX IF NOT EXISTS idx_gates_run ON gates(run_id);
      CREATE INDEX IF NOT EXISTS idx_gates_status ON gates(status);

      CREATE TABLE IF NOT EXISTS chat_conversations (
        id TEXT PRIMARY KEY,
        workspace_id TEXT NOT NULL,
        title TEXT NOT NULL,
        provider TEXT NOT NULL,
        model TEXT,
        thinking TEXT,
        config TEXT,
        config_options TEXT,
        models TEXT,
        status TEXT NOT NULL DEFAULT 'idle',
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_chat_conversations_ws ON chat_conversations(workspace_id, updated_at DESC);

      CREATE TABLE IF NOT EXISTS chat_messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        metadata TEXT,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (conversation_id) REFERENCES chat_conversations(id) ON DELETE CASCADE
      );
      CREATE INDEX IF NOT EXISTS idx_chat_messages_conv ON chat_messages(conversation_id, created_at ASC);

      -- Nothing is running yet: this process owns the in-memory sessions.
      UPDATE chat_conversations SET status = 'idle' WHERE status <> 'idle';
    `);

    const countRow = this.db
      .prepare("SELECT COUNT(*) as count FROM workflows")
      .get() as { count: number } | undefined;

    if (!countRow || countRow.count === 0) {
      for (const tmpl of WORKFLOW_TEMPLATES) {
        this.saveWorkflow(
          tmpl.toml,
          `Starter template: ${tmpl.name}`,
          "system",
        );
      }
    }
  }

  public saveWorkflow(
    tomlContent: string,
    comment?: string,
    createdBy?: string,
  ): { id: string; version: number } {
    return this.saveWorkflowDefinition(tomlContent, comment, createdBy, false);
  }

  private saveWorkflowDefinition(
    tomlContent: string,
    comment: string | undefined,
    createdBy: string | undefined,
    preserveEnabled: boolean,
  ): { id: string; version: number } {
    const wf = parseToml(tomlContent);
    const now = Date.now();
    const existing = this.getWorkflow(wf.id);
    const currentVersion = existing?.version ?? 0;

    if (existing?.toml.trim() === tomlContent.trim()) {
      return { id: wf.id, version: currentVersion };
    }

    if (!existing) {
      this.db
        .prepare(
          "INSERT INTO workflows (id, name, enabled, created_at, updated_at) VALUES (?, ?, ?, ?, ?)",
        )
        .run(wf.id, wf.name, wf.enabled ? 1 : 0, now, now);
    } else {
      this.db
        .prepare(
          "UPDATE workflows SET name = ?, enabled = COALESCE(?, enabled), updated_at = ? WHERE id = ?",
        )
        .run(
          wf.name,
          !preserveEnabled && existing.workflow.enabled !== wf.enabled
            ? Number(wf.enabled)
            : null,
          now,
          wf.id,
        );
    }

    const nextVer = currentVersion + 1;
    this.db
      .prepare(
        "INSERT INTO workflow_versions (workflow_id, version, toml_content, comment, created_at, created_by) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(
        wf.id,
        nextVer,
        tomlContent,
        comment || null,
        now,
        createdBy || null,
      );

    return { id: wf.id, version: nextVer };
  }

  public setWorkflowEnabled(id: string, enabled: boolean): boolean {
    const result = this.db
      .prepare("UPDATE workflows SET enabled = ? WHERE id = ?")
      .run(Number(enabled), id);
    return Number(result.changes) > 0;
  }

  public getWorkflow(id: string): {
    workflow: Workflow;
    toml: string;
    version: number;
    enabled: boolean;
  } | null {
    const row = this.db
      .prepare(
        `
        SELECT w.id, w.name, w.enabled, v.version, v.toml_content
        FROM workflows w
        JOIN workflow_versions v ON w.id = v.workflow_id
        WHERE w.id = ?
        ORDER BY v.version DESC
        LIMIT 1
      `,
      )
      .get(id) as
      | {
          id: string;
          name: string;
          enabled: number;
          version: number;
          toml_content: string;
        }
      | undefined;

    if (!row) return null;

    return {
      workflow: parseToml(row.toml_content),
      toml: row.toml_content,
      version: row.version,
      enabled: row.enabled === 1,
    };
  }

  public listWorkflows(): WorkflowRecord[] {
    const rows = this.db
      .prepare(
        `
        SELECT 
          w.id,
          w.name,
          w.enabled,
          COALESCE(MAX(v.version), 0) as latest_version,
          w.created_at,
          w.updated_at
        FROM workflows w
        LEFT JOIN workflow_versions v ON w.id = v.workflow_id
        GROUP BY w.id
        ORDER BY w.updated_at DESC
      `,
      )
      .all() as Array<{
      id: string;
      name: string;
      enabled: number;
      latest_version: number;
      created_at: number;
      updated_at: number;
    }>;

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      enabled: r.enabled === 1,
      latest_version: r.latest_version,
      created_at: r.created_at,
      updated_at: r.updated_at,
    }));
  }

  public deleteWorkflow(id: string): boolean {
    const res = this.db.prepare("DELETE FROM workflows WHERE id = ?").run(id);
    return res.changes > 0;
  }

  public getWorkflowVersions(id: string): WorkflowVersionRecord[] {
    const rows = this.db
      .prepare(
        `
        SELECT id, workflow_id, version, toml_content, comment, created_at, created_by
        FROM workflow_versions
        WHERE workflow_id = ?
        ORDER BY version DESC
      `,
      )
      .all(id) as Array<{
      id: number;
      workflow_id: string;
      version: number;
      toml_content: string;
      comment: string | null;
      created_at: number;
      created_by: string | null;
    }>;

    return rows;
  }

  public getWorkflowVersion(id: string, version: number): string | null {
    const row = this.db
      .prepare(
        "SELECT toml_content FROM workflow_versions WHERE workflow_id = ? AND version = ?",
      )
      .get(id, version) as { toml_content: string } | undefined;

    return row?.toml_content ?? null;
  }

  public rollbackWorkflow(
    id: string,
    targetVersion: number,
    comment?: string,
  ): { id: string; version: number } {
    const targetToml = this.getWorkflowVersion(id, targetVersion);
    if (!targetToml) {
      throw new Error(
        `Version ${targetVersion} of workflow "${id}" does not exist`,
      );
    }

    const rollbackComment = comment || `Rollback to version ${targetVersion}`;
    return this.saveWorkflowDefinition(
      targetToml,
      rollbackComment,
      "system",
      true,
    );
  }

  // --- Run operations ---

  public createRun(
    workflowId: string,
    version: number,
    triggeredBy: string,
    triggerPayload: Record<string, unknown>,
    itemKey?: string,
  ): string {
    const runId = `run_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const now = Date.now();

    this.db
      .prepare(
        "INSERT INTO runs (id, workflow_id, workflow_version, status, item_key, triggered_by, trigger_payload, error, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        runId,
        workflowId,
        version,
        "running",
        itemKey || null,
        triggeredBy,
        JSON.stringify(triggerPayload),
        null,
        now,
      );

    return runId;
  }

  public getRun(runId: string): RunRecord | null {
    const row = this.db
      .prepare("SELECT * FROM runs WHERE id = ?")
      .get(runId) as
      | {
          id: string;
          workflow_id: string;
          workflow_version: number;
          status: string;
          item_key: string | null;
          triggered_by: string;
          trigger_payload: string;
          error: string | null;
          started_at: number;
          finished_at: number | null;
        }
      | undefined;

    if (!row) return null;

    return {
      id: row.id,
      workflow_id: row.workflow_id,
      workflow_version: row.workflow_version,
      status: row.status as RunRecord["status"],
      item_key: row.item_key,
      triggered_by: row.triggered_by,
      trigger_payload: JSON.parse(row.trigger_payload),
      error: row.error,
      started_at: row.started_at,
      finished_at: row.finished_at,
    };
  }

  public listRuns(filters?: {
    workflowId?: string;
    status?: string;
    limit?: number;
    offset?: number;
  }): RunRecord[] {
    let sql = "SELECT * FROM runs WHERE 1=1";
    const params: (string | number | null)[] = [];

    if (filters?.workflowId) {
      sql += " AND workflow_id = ?";
      params.push(filters.workflowId);
    }
    if (filters?.status) {
      sql += " AND status = ?";
      params.push(filters.status);
    }

    sql += " ORDER BY started_at DESC LIMIT ? OFFSET ?";
    params.push(filters?.limit ?? 50, filters?.offset ?? 0);

    const rows = this.db.prepare(sql).all(...params) as Array<{
      id: string;
      workflow_id: string;
      workflow_version: number;
      status: string;
      item_key: string | null;
      triggered_by: string;
      trigger_payload: string;
      error: string | null;
      started_at: number;
      finished_at: number | null;
    }>;

    return rows.map((row) => ({
      id: row.id,
      workflow_id: row.workflow_id,
      workflow_version: row.workflow_version,
      status: row.status as RunRecord["status"],
      item_key: row.item_key,
      triggered_by: row.triggered_by,
      trigger_payload: JSON.parse(row.trigger_payload),
      error: row.error,
      started_at: row.started_at,
      finished_at: row.finished_at,
    }));
  }

  public updateRunStatus(
    runId: string,
    status: RunRecord["status"],
    error?: string,
  ): void {
    const now = Date.now();
    const isFinished =
      status === "succeeded" || status === "failed" || status === "cancelled";

    if (isFinished) {
      this.db
        .prepare(
          "UPDATE runs SET status = ?, error = ?, finished_at = ? WHERE id = ?",
        )
        .run(status, error || null, now, runId);
    } else {
      this.db
        .prepare("UPDATE runs SET status = ?, error = ? WHERE id = ?")
        .run(status, error || null, runId);
    }
  }

  public findActiveRunByItemKey(
    workflowId: string,
    itemKey: string,
  ): RunRecord | null {
    const row = this.db
      .prepare(
        "SELECT * FROM runs WHERE workflow_id = ? AND item_key = ? AND status IN ('running', 'waiting') LIMIT 1",
      )
      .get(workflowId, itemKey) as
      | {
          id: string;
          workflow_id: string;
          workflow_version: number;
          status: string;
          item_key: string | null;
          triggered_by: string;
          trigger_payload: string;
          error: string | null;
          started_at: number;
          finished_at: number | null;
        }
      | undefined;

    if (!row) return null;

    return {
      id: row.id,
      workflow_id: row.workflow_id,
      workflow_version: row.workflow_version,
      status: row.status as RunRecord["status"],
      item_key: row.item_key,
      triggered_by: row.triggered_by,
      trigger_payload: JSON.parse(row.trigger_payload),
      error: row.error,
      started_at: row.started_at,
      finished_at: row.finished_at,
    };
  }

  public cancelActiveRunsByItemKey(workflowId: string, itemKey: string): void {
    const now = Date.now();
    this.db
      .prepare(
        "UPDATE runs SET status = 'cancelled', error = 'Cancelled by newer run with same item key', finished_at = ? WHERE workflow_id = ? AND item_key = ? AND status IN ('running', 'waiting')",
      )
      .run(now, workflowId, itemKey);
  }

  // --- Step operations ---

  public recordStep(
    runId: string,
    nodeId: string,
    stepIndex: number,
    status: StepRecord["status"],
    input?: unknown,
    output?: unknown,
    error?: string,
    agentConversationId?: string,
  ): number {
    const now = Date.now();
    const res = this.db
      .prepare(
        "INSERT INTO run_steps (run_id, node_id, step_index, status, input, output, error, agent_conversation_id, started_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      )
      .run(
        runId,
        nodeId,
        stepIndex,
        status,
        input !== undefined ? JSON.stringify(input) : null,
        output !== undefined ? JSON.stringify(output) : null,
        error || null,
        agentConversationId || null,
        now,
      );

    return Number(res.lastInsertRowid);
  }

  public updateStep(
    stepId: number,
    status: StepRecord["status"],
    output?: unknown,
    error?: string,
  ): void {
    const now = Date.now();
    this.db
      .prepare(
        "UPDATE run_steps SET status = ?, output = ?, error = ?, finished_at = ? WHERE id = ?",
      )
      .run(
        status,
        output !== undefined ? JSON.stringify(output) : null,
        error || null,
        now,
        stepId,
      );
  }

  public getRunSteps(runId: string): StepRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM run_steps WHERE run_id = ? ORDER BY step_index ASC, id ASC",
      )
      .all(runId) as Array<{
      id: number;
      run_id: string;
      node_id: string;
      step_index: number;
      status: string;
      input: string | null;
      output: string | null;
      error: string | null;
      agent_conversation_id: string | null;
      started_at: number;
      finished_at: number | null;
    }>;

    return rows.map((r) => ({
      id: r.id,
      run_id: r.run_id,
      node_id: r.node_id,
      step_index: r.step_index,
      status: r.status as StepRecord["status"],
      input: r.input ? JSON.parse(r.input) : undefined,
      output: r.output ? JSON.parse(r.output) : undefined,
      error: r.error,
      agent_conversation_id: r.agent_conversation_id,
      started_at: r.started_at,
      finished_at: r.finished_at,
    }));
  }

  // --- Gate operations ---

  public createGate(
    runId: string,
    nodeId: string,
    prompt: string,
    channel: string = "inbox",
    timeoutMs?: number,
  ): string {
    const gateId = `gate_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
    const respondBy = timeoutMs ? Date.now() + timeoutMs : null;

    this.db
      .prepare(
        "INSERT INTO gates (id, run_id, node_id, status, prompt, channel, respond_by) VALUES (?, ?, ?, 'waiting', ?, ?, ?)",
      )
      .run(gateId, runId, nodeId, prompt, channel, respondBy);

    return gateId;
  }

  public getGate(gateId: string): GateRecord | null {
    const row = this.db
      .prepare("SELECT * FROM gates WHERE id = ?")
      .get(gateId) as GateRecord | undefined;

    return row || null;
  }

  public listPendingGates(): GateRecord[] {
    const rows = this.db
      .prepare(
        "SELECT * FROM gates WHERE status = 'waiting' ORDER BY rowid ASC",
      )
      .all() as unknown as GateRecord[];

    return rows;
  }

  public resolveGate(
    gateId: string,
    status: "approved" | "rejected",
    resolvedBy?: string,
    comment?: string,
  ): boolean {
    const now = Date.now();
    const res = this.db
      .prepare(
        "UPDATE gates SET status = ?, resolved_at = ?, resolved_by = ?, comment = ? WHERE id = ? AND status = 'waiting'",
      )
      .run(status, now, resolvedBy || "user", comment || null, gateId);

    return res.changes > 0;
  }
}
