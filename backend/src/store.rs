use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowRecord {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub latest_version: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkflowVersionRecord {
    pub id: i64,
    pub workflow_id: String,
    pub version: i64,
    pub toml_content: String,
    pub comment: Option<String>,
    pub created_at: i64,
    pub created_by: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunRecord {
    pub id: String,
    pub workflow_id: String,
    pub workflow_version: i64,
    pub status: String,
    pub item_key: Option<String>,
    pub triggered_by: String,
    pub trigger_payload: serde_json::Value,
    pub error: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StepRecord {
    pub id: i64,
    pub run_id: String,
    pub node_id: String,
    pub step_index: i64,
    pub status: String,
    pub input: serde_json::Value,
    pub output: serde_json::Value,
    pub error: Option<String>,
    pub agent_conversation_id: Option<String>,
    pub started_at: i64,
    pub finished_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GateRecord {
    pub id: String,
    pub run_id: String,
    pub node_id: String,
    pub status: String,
    pub prompt: String,
    pub channel: String,
    pub respond_by: Option<i64>,
    pub resolved_at: Option<i64>,
    pub resolved_by: Option<String>,
    pub comment: Option<String>,
}

pub struct WorkflowStore {
    conn: Mutex<Connection>,
}

fn now_ms() -> i64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

pub fn parse_workflow_toml(toml_content: &str) -> Result<serde_json::Value, String> {
    let val: toml::Value =
        toml::from_str(toml_content).map_err(|e| format!("Failed to parse TOML syntax: {e}"))?;
    let mut json_val = serde_json::to_value(val).map_err(|e| e.to_string())?;
    let Some(obj) = json_val.as_object_mut() else {
        return Err("Invalid workflow TOML: expected top-level table".to_string());
    };
    if !obj.contains_key("schema") {
        obj.insert(
            "schema".to_string(),
            serde_json::Value::String("zero-code/workflow@1".to_string()),
        );
    }
    if !obj.contains_key("enabled") {
        obj.insert("enabled".to_string(), serde_json::Value::Bool(true));
    }
    if !obj.contains_key("nodes") {
        obj.insert("nodes".to_string(), serde_json::Value::Array(Vec::new()));
    }
    if !obj.contains_key("edges") {
        obj.insert("edges".to_string(), serde_json::Value::Array(Vec::new()));
    }
    let id = obj.get("id").and_then(|v| v.as_str()).unwrap_or("");
    if id.is_empty() {
        return Err("Workflow id is required".to_string());
    }
    let name = obj.get("name").and_then(|v| v.as_str()).unwrap_or("");
    if name.is_empty() {
        return Err("Workflow name is required".to_string());
    }
    Ok(json_val)
}

impl WorkflowStore {
    pub fn open(db_path: &Path) -> Arc<Self> {
        let conn = Connection::open(db_path).expect("failed to open SQLite database");
        conn.execute_batch(
            "
            PRAGMA journal_mode = WAL;
            PRAGMA foreign_keys = ON;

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
            ",
        )
        .expect("failed to initialize SQLite tables");

        Arc::new(Self {
            conn: Mutex::new(conn),
        })
    }

    pub fn save_workflow(
        &self,
        toml_content: &str,
        comment: Option<&str>,
        created_by: Option<&str>,
    ) -> Result<(String, i64), String> {
        let wf = parse_workflow_toml(toml_content)?;
        let id = wf
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        let name = wf
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or_default()
            .to_string();
        let enabled = wf.get("enabled").and_then(|v| v.as_bool()).unwrap_or(true);
        let now = now_ms();

        let conn = self.conn.lock().unwrap();
        let exists: Option<String> = conn
            .query_row(
                "SELECT id FROM workflows WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        if exists.is_none() {
            conn.execute(
                "INSERT INTO workflows (id, name, enabled, created_at, updated_at) VALUES (?1, ?2, ?3, ?4, ?5)",
                params![id, name, if enabled { 1 } else { 0 }, now, now],
            )
            .map_err(|e| e.to_string())?;
        } else {
            conn.execute(
                "UPDATE workflows SET name = ?1, enabled = ?2, updated_at = ?3 WHERE id = ?4",
                params![name, if enabled { 1 } else { 0 }, now, id],
            )
            .map_err(|e| e.to_string())?;
        }

        let current_max: i64 = conn
            .query_row(
                "SELECT COALESCE(MAX(version), 0) FROM workflow_versions WHERE workflow_id = ?1",
                params![id],
                |row| row.get(0),
            )
            .unwrap_or(0);

        if current_max > 0 {
            let latest_toml: Option<String> = conn
                .query_row(
                    "SELECT toml_content FROM workflow_versions WHERE workflow_id = ?1 AND version = ?2",
                    params![id, current_max],
                    |row| row.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;

            if let Some(existing_toml) = latest_toml {
                if existing_toml.trim() == toml_content.trim() {
                    return Ok((id, current_max));
                }
            }
        }

        let next_ver = current_max + 1;
        conn.execute(
            "INSERT INTO workflow_versions (workflow_id, version, toml_content, comment, created_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, next_ver, toml_content, comment, now, created_by],
        )
        .map_err(|e| e.to_string())?;

        Ok((id, next_ver))
    }

    pub fn get_workflow(&self, id: &str) -> Option<serde_json::Value> {
        let conn = self.conn.lock().unwrap();
        let row: Option<(i64, i64, String)> = conn
            .query_row(
                "SELECT w.enabled, v.version, v.toml_content
                 FROM workflows w
                 JOIN workflow_versions v ON w.id = v.workflow_id
                 WHERE w.id = ?1
                 ORDER BY v.version DESC
                 LIMIT 1",
                params![id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .optional()
            .ok()?;

        let (enabled, version, toml_content) = row?;
        let workflow = parse_workflow_toml(&toml_content).ok()?;
        Some(serde_json::json!({
            "workflow": workflow,
            "toml": toml_content,
            "version": version,
            "enabled": enabled == 1,
        }))
    }

    pub fn list_workflows(&self) -> Vec<WorkflowRecord> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT w.id, w.name, w.enabled, COALESCE(MAX(v.version), 0), w.created_at, w.updated_at
                 FROM workflows w
                 LEFT JOIN workflow_versions v ON w.id = v.workflow_id
                 GROUP BY w.id
                 ORDER BY w.updated_at DESC",
            )
            .unwrap();
        let rows = stmt
            .query_map([], |r| {
                Ok(WorkflowRecord {
                    id: r.get(0)?,
                    name: r.get(1)?,
                    enabled: r.get::<_, i64>(2)? == 1,
                    latest_version: r.get(3)?,
                    created_at: r.get(4)?,
                    updated_at: r.get(5)?,
                })
            })
            .unwrap();
        rows.flatten().collect()
    }

    pub fn delete_workflow(&self, id: &str) -> bool {
        let conn = self.conn.lock().unwrap();
        conn.execute("DELETE FROM workflows WHERE id = ?1", params![id])
            .map(|c| c > 0)
            .unwrap_or(false)
    }

    pub fn get_workflow_versions(&self, workflow_id: &str) -> Vec<WorkflowVersionRecord> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, workflow_id, version, toml_content, comment, created_at, created_by
                 FROM workflow_versions
                 WHERE workflow_id = ?1
                 ORDER BY version DESC",
            )
            .unwrap();
        stmt.query_map(params![workflow_id], |r| {
            Ok(WorkflowVersionRecord {
                id: r.get(0)?,
                workflow_id: r.get(1)?,
                version: r.get(2)?,
                toml_content: r.get(3)?,
                comment: r.get(4)?,
                created_at: r.get(5)?,
                created_by: r.get(6)?,
            })
        })
        .unwrap()
        .flatten()
        .collect()
    }

    pub fn rollback_workflow(
        &self,
        workflow_id: &str,
        target_version: i64,
        comment: Option<&str>,
    ) -> Result<(String, i64), String> {
        let toml_content: Option<String> = {
            let conn = self.conn.lock().unwrap();
            conn.query_row(
                "SELECT toml_content FROM workflow_versions WHERE workflow_id = ?1 AND version = ?2",
                params![workflow_id, target_version],
                |r| r.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?
        };
        let Some(toml) = toml_content else {
            return Err(format!(
                "Version {target_version} for workflow \"{workflow_id}\" not found"
            ));
        };
        let fallback_comment = format!("Rollback to v{target_version}");
        self.save_workflow(
            &toml,
            Some(comment.unwrap_or(&fallback_comment)),
            Some("rollback"),
        )
    }

    pub fn create_run(
        &self,
        workflow_id: &str,
        workflow_version: i64,
        triggered_by: &str,
        trigger_payload: &serde_json::Value,
        item_key: Option<&str>,
    ) -> String {
        let run_id = format!("run_{}_{}", now_ms(), &uuid::Uuid::new_v4().to_string()[..6]);
        let now = now_ms();
        let payload_str = serde_json::to_string(trigger_payload).unwrap_or_else(|_| "{}".to_string());
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "INSERT INTO runs (id, workflow_id, workflow_version, status, item_key, triggered_by, trigger_payload, started_at)
             VALUES (?1, ?2, ?3, 'running', ?4, ?5, ?6, ?7)",
            params![run_id, workflow_id, workflow_version, item_key, triggered_by, payload_str, now],
        );
        run_id
    }

    pub fn update_run_status(&self, run_id: &str, status: &str, error: Option<&str>) {
        let is_terminal = matches!(status, "succeeded" | "failed" | "cancelled");
        let finished_at = if is_terminal { Some(now_ms()) } else { None };
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "UPDATE runs SET status = ?1, error = COALESCE(?2, error), finished_at = COALESCE(?3, finished_at) WHERE id = ?4",
            params![status, error, finished_at, run_id],
        );
    }

    pub fn get_run(&self, run_id: &str) -> Option<RunRecord> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, workflow_id, workflow_version, status, item_key, triggered_by, trigger_payload, error, started_at, finished_at
             FROM runs WHERE id = ?1",
            params![run_id],
            |r| {
                let raw_payload: String = r.get(6)?;
                let trigger_payload = serde_json::from_str(&raw_payload).unwrap_or_else(|_| serde_json::json!({}));
                Ok(RunRecord {
                    id: r.get(0)?,
                    workflow_id: r.get(1)?,
                    workflow_version: r.get(2)?,
                    status: r.get(3)?,
                    item_key: r.get(4)?,
                    triggered_by: r.get(5)?,
                    trigger_payload,
                    error: r.get(7)?,
                    started_at: r.get(8)?,
                    finished_at: r.get(9)?,
                })
            },
        )
        .optional()
        .ok()?
    }

    pub fn list_runs(&self, workflow_id: Option<&str>, limit: i64, offset: i64) -> Vec<RunRecord> {
        let conn = self.conn.lock().unwrap();
        let sql = if workflow_id.is_some() {
            "SELECT id, workflow_id, workflow_version, status, item_key, triggered_by, trigger_payload, error, started_at, finished_at
             FROM runs WHERE workflow_id = ?1 ORDER BY started_at DESC LIMIT ?2 OFFSET ?3"
        } else {
            "SELECT id, workflow_id, workflow_version, status, item_key, triggered_by, trigger_payload, error, started_at, finished_at
             FROM runs ORDER BY started_at DESC LIMIT ?1 OFFSET ?2"
        };
        let mut stmt = conn.prepare(sql).unwrap();
        let map_row = |r: &rusqlite::Row<'_>| {
            let raw_payload: String = r.get(6)?;
            let trigger_payload =
                serde_json::from_str(&raw_payload).unwrap_or_else(|_| serde_json::json!({}));
            Ok(RunRecord {
                id: r.get(0)?,
                workflow_id: r.get(1)?,
                workflow_version: r.get(2)?,
                status: r.get(3)?,
                item_key: r.get(4)?,
                triggered_by: r.get(5)?,
                trigger_payload,
                error: r.get(7)?,
                started_at: r.get(8)?,
                finished_at: r.get(9)?,
            })
        };
        if let Some(wf_id) = workflow_id {
            stmt.query_map(params![wf_id, limit, offset], map_row)
                .unwrap()
                .flatten()
                .collect()
        } else {
            stmt.query_map(params![limit, offset], map_row)
                .unwrap()
                .flatten()
                .collect()
        }
    }

    pub fn record_step(
        &self,
        run_id: &str,
        node_id: &str,
        step_index: i64,
        status: &str,
        input: &serde_json::Value,
        output: Option<&serde_json::Value>,
    ) -> i64 {
        let now = now_ms();
        let finished_at = if matches!(status, "succeeded" | "failed" | "skipped") {
            Some(now)
        } else {
            None
        };
        let in_str = serde_json::to_string(input).unwrap_or_else(|_| "{}".to_string());
        let out_str = output.and_then(|v| serde_json::to_string(v).ok());
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "INSERT INTO run_steps (run_id, node_id, step_index, status, input, output, started_at, finished_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8)",
            params![run_id, node_id, step_index, status, in_str, out_str, now, finished_at],
        );
        conn.last_insert_rowid()
    }

    pub fn update_step(
        &self,
        step_id: i64,
        status: &str,
        output: Option<&serde_json::Value>,
        error: Option<&str>,
    ) {
        let now = now_ms();
        let finished_at = if matches!(status, "succeeded" | "failed" | "skipped") {
            Some(now)
        } else {
            None
        };
        let out_str = output.and_then(|v| serde_json::to_string(v).ok());
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "UPDATE run_steps SET status = ?1, output = COALESCE(?2, output), error = COALESCE(?3, error), finished_at = COALESCE(?4, finished_at) WHERE id = ?5",
            params![status, out_str, error, finished_at, step_id],
        );
    }

    pub fn get_run_steps(&self, run_id: &str) -> Vec<StepRecord> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, run_id, node_id, step_index, status, input, output, error, agent_conversation_id, started_at, finished_at
                 FROM run_steps WHERE run_id = ?1 ORDER BY step_index ASC",
            )
            .unwrap();
        stmt.query_map(params![run_id], |r| {
            let in_raw: Option<String> = r.get(5)?;
            let out_raw: Option<String> = r.get(6)?;
            Ok(StepRecord {
                id: r.get(0)?,
                run_id: r.get(1)?,
                node_id: r.get(2)?,
                step_index: r.get(3)?,
                status: r.get(4)?,
                input: in_raw
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or(serde_json::Value::Null),
                output: out_raw
                    .and_then(|s| serde_json::from_str(&s).ok())
                    .unwrap_or(serde_json::Value::Null),
                error: r.get(7)?,
                agent_conversation_id: r.get(8)?,
                started_at: r.get(9)?,
                finished_at: r.get(10)?,
            })
        })
        .unwrap()
        .flatten()
        .collect()
    }

    pub fn create_gate(&self, run_id: &str, node_id: &str, prompt: &str, channel: &str) -> String {
        let gate_id = format!("gate_{}_{}", now_ms(), &uuid::Uuid::new_v4().to_string()[..6]);
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "INSERT INTO gates (id, run_id, node_id, status, prompt, channel) VALUES (?1, ?2, ?3, 'waiting', ?4, ?5)",
            params![gate_id, run_id, node_id, prompt, channel],
        );
        gate_id
    }

    pub fn get_gate(&self, gate_id: &str) -> Option<GateRecord> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, run_id, node_id, status, prompt, channel, respond_by, resolved_at, resolved_by, comment FROM gates WHERE id = ?1",
            params![gate_id],
            |r| {
                Ok(GateRecord {
                    id: r.get(0)?,
                    run_id: r.get(1)?,
                    node_id: r.get(2)?,
                    status: r.get(3)?,
                    prompt: r.get(4)?,
                    channel: r.get(5)?,
                    respond_by: r.get(6)?,
                    resolved_at: r.get(7)?,
                    resolved_by: r.get(8)?,
                    comment: r.get(9)?,
                })
            },
        )
        .optional()
        .ok()?
    }

    pub fn list_pending_gates(&self) -> Vec<GateRecord> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, run_id, node_id, status, prompt, channel, respond_by, resolved_at, resolved_by, comment
                 FROM gates WHERE status = 'waiting' ORDER BY rowid DESC",
            )
            .unwrap();
        stmt.query_map([], |r| {
            Ok(GateRecord {
                id: r.get(0)?,
                run_id: r.get(1)?,
                node_id: r.get(2)?,
                status: r.get(3)?,
                prompt: r.get(4)?,
                channel: r.get(5)?,
                respond_by: r.get(6)?,
                resolved_at: r.get(7)?,
                resolved_by: r.get(8)?,
                comment: r.get(9)?,
            })
        })
        .unwrap()
        .flatten()
        .collect()
    }

    pub fn resolve_gate(
        &self,
        gate_id: &str,
        status: &str,
        resolved_by: &str,
        comment: Option<&str>,
    ) {
        let now = now_ms();
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "UPDATE gates SET status = ?1, resolved_at = ?2, resolved_by = ?3, comment = ?4 WHERE id = ?5",
            params![status, now, resolved_by, comment, gate_id],
        );
    }
}
