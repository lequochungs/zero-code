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

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatConversationRecord {
    pub id: String,
    pub workspace_id: String,
    pub title: String,
    pub provider: String,
    pub model: Option<String>,
    pub thinking: Option<String>,
    pub config: Option<String>,
    pub config_options: Option<String>,
    pub models: Option<String>,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ChatMessageRecord {
    pub id: String,
    pub conversation_id: String,
    pub kind: String,
    pub text: String,
    pub metadata: Option<String>,
    pub created_at: i64,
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
            ",
        )
        .expect("failed to initialize SQLite tables");

        // Nothing can be running yet: this process owns the in-memory sessions.
        // A leftover "running" row would make the UI spin forever again.
        let _ = conn.execute(
            "UPDATE chat_conversations SET status = 'idle' WHERE status <> 'idle'",
            [],
        );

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

    // --- Chat Conversations & Messages ---

    pub fn upsert_conversation(
        &self,
        id: &str,
        workspace_id: &str,
        title: &str,
        provider: &str,
        model: Option<&str>,
        thinking: Option<&str>,
        config: Option<&str>,
        config_options: Option<&str>,
        models: Option<&str>,
        status: &str,
    ) {
        let now = now_ms();
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "INSERT INTO chat_conversations (id, workspace_id, title, provider, model, thinking, config, config_options, models, status, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?11)
             ON CONFLICT(id) DO UPDATE SET
                title = CASE
                    WHEN excluded.title IS NULL OR excluded.title = '' THEN chat_conversations.title
                    ELSE excluded.title
                END,
                provider = excluded.provider,
                model = COALESCE(excluded.model, chat_conversations.model),
                thinking = COALESCE(excluded.thinking, chat_conversations.thinking),
                config = COALESCE(excluded.config, chat_conversations.config),
                config_options = COALESCE(excluded.config_options, chat_conversations.config_options),
                models = COALESCE(excluded.models, chat_conversations.models),
                status = excluded.status,
                updated_at = excluded.updated_at",
            params![id, workspace_id, title, provider, model, thinking, config, config_options, models, status, now],
        );
    }

    pub fn update_conversation_status(&self, id: &str, status: &str) {
        let now = now_ms();
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "UPDATE chat_conversations SET status = ?1, updated_at = ?2 WHERE id = ?3",
            params![status, now, id],
        );
    }

    pub fn update_conversation_config(
        &self,
        id: &str,
        model: Option<&str>,
        thinking: Option<&str>,
        config: Option<&str>,
        config_options: Option<&str>,
        models: Option<&str>,
    ) {
        let now = now_ms();
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "UPDATE chat_conversations SET
                model = COALESCE(?1, model),
                thinking = COALESCE(?2, thinking),
                config = COALESCE(?3, config),
                config_options = COALESCE(?4, config_options),
                models = COALESCE(?5, models),
                updated_at = ?6
             WHERE id = ?7",
            params![model, thinking, config, config_options, models, now, id],
        );
    }

    pub fn get_conversation(&self, id: &str) -> Option<ChatConversationRecord> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, workspace_id, title, provider, model, thinking, config, config_options, models, status, created_at, updated_at
             FROM chat_conversations WHERE id = ?1",
            params![id],
            |row| {
                Ok(ChatConversationRecord {
                    id: row.get(0)?,
                    workspace_id: row.get(1)?,
                    title: row.get(2)?,
                    provider: row.get(3)?,
                    model: row.get(4)?,
                    thinking: row.get(5)?,
                    config: row.get(6)?,
                    config_options: row.get(7)?,
                    models: row.get(8)?,
                    status: row.get(9)?,
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            },
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn list_conversations_for_workspace(&self, workspace_id: &str) -> Vec<ChatConversationRecord> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, workspace_id, title, provider, model, thinking, config, config_options, models, status, created_at, updated_at
                 FROM chat_conversations WHERE workspace_id = ?1 ORDER BY updated_at DESC",
            )
            .unwrap();
        let rows = stmt
            .query_map(params![workspace_id], |row| {
                Ok(ChatConversationRecord {
                    id: row.get(0)?,
                    workspace_id: row.get(1)?,
                    title: row.get(2)?,
                    provider: row.get(3)?,
                    model: row.get(4)?,
                    thinking: row.get(5)?,
                    config: row.get(6)?,
                    config_options: row.get(7)?,
                    models: row.get(8)?,
                    status: row.get(9)?,
                    created_at: row.get(10)?,
                    updated_at: row.get(11)?,
                })
            })
            .unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }

    pub fn add_chat_message(
        &self,
        id: &str,
        conversation_id: &str,
        kind: &str,
        text: &str,
        metadata: Option<&str>,
    ) {
        let now = now_ms();
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "INSERT INTO chat_messages (id, conversation_id, kind, text, metadata, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)
             ON CONFLICT(id) DO UPDATE SET
                text = excluded.text,
                metadata = excluded.metadata",
            params![id, conversation_id, kind, text, metadata, now],
        );
        let _ = conn.execute(
            "UPDATE chat_conversations SET updated_at = ?1 WHERE id = ?2",
            params![now, conversation_id],
        );
        if kind == "user" {
            let _ = conn.execute(
                "UPDATE chat_conversations
                   SET title = substr(replace(replace(?1, char(10), ' '), char(13), ' '), 1, 80)
                 WHERE id = ?2 AND (title IS NULL OR title = '')",
                params![text, conversation_id],
            );
        }
    }

    pub fn get_chat_messages(&self, conversation_id: &str) -> Vec<ChatMessageRecord> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, conversation_id, kind, text, metadata, created_at
                 FROM chat_messages WHERE conversation_id = ?1 ORDER BY created_at ASC, rowid ASC",
            )
            .unwrap();
        let rows = stmt
            .query_map(params![conversation_id], |row| {
                Ok(ChatMessageRecord {
                    id: row.get(0)?,
                    conversation_id: row.get(1)?,
                    kind: row.get(2)?,
                    text: row.get(3)?,
                    metadata: row.get(4)?,
                    created_at: row.get(5)?,
                })
            })
            .unwrap();
        rows.filter_map(|r| r.ok()).collect()
    }

    /// Insert a conversation exactly as an old transcript recorded it.
    /// Existing rows win, so re-running an import never rewrites history.
    #[allow(clippy::too_many_arguments)]
    pub fn import_conversation(
        &self,
        id: &str,
        workspace_id: &str,
        provider: &str,
        model: Option<&str>,
        thinking: Option<&str>,
        config: Option<&str>,
        created_at: i64,
        updated_at: i64,
    ) {
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "INSERT OR IGNORE INTO chat_conversations
                (id, workspace_id, title, provider, model, thinking, config, config_options, models, status, created_at, updated_at)
             VALUES (?1, ?2, '', ?3, ?4, ?5, ?6, NULL, NULL, 'idle', ?7, ?8)",
            params![id, workspace_id, provider, model, thinking, config, created_at, updated_at],
        );
        // A row can exist without a transcript when a thread was merely opened
        // before the import ran; adopt its metadata instead of leaving it blank.
        let _ = conn.execute(
            "UPDATE chat_conversations
                SET provider = ?2,
                    model = COALESCE(?3, model),
                    thinking = COALESCE(?4, thinking),
                    config = COALESCE(?5, config),
                    created_at = ?6,
                    updated_at = ?7
              WHERE id = ?1
                AND NOT EXISTS (SELECT 1 FROM chat_messages WHERE conversation_id = ?1)",
            params![id, provider, model, thinking, config, created_at, updated_at],
        );
    }

    pub fn conversation_has_messages(&self, id: &str) -> bool {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT EXISTS(SELECT 1 FROM chat_messages WHERE conversation_id = ?1)",
            params![id],
            |row| row.get::<_, i64>(0),
        )
        .map(|count| count == 1)
        .unwrap_or(false)
    }

    pub fn import_conversation_title(&self, id: &str, title: &str) {
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "UPDATE chat_conversations SET title = ?1 WHERE id = ?2 AND (title IS NULL OR title = '')",
            params![title, id],
        );
    }

    /// Append one message with the timestamp the transcript recorded.
    pub fn import_chat_message(
        &self,
        id: &str,
        conversation_id: &str,
        kind: &str,
        text: &str,
        metadata: Option<&str>,
        created_at: i64,
    ) {
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "INSERT OR IGNORE INTO chat_messages (id, conversation_id, kind, text, metadata, created_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, conversation_id, kind, text, metadata, created_at],
        );
        if kind == "user" {
            let _ = conn.execute(
                "UPDATE chat_conversations
                   SET title = substr(replace(replace(?1, char(10), ' '), char(13), ' '), 1, 80)
                 WHERE id = ?2 AND (title IS NULL OR title = '')",
                params![text, conversation_id],
            );
        }
    }

    pub fn delete_conversation(&self, id: &str) -> bool {
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute("DELETE FROM chat_messages WHERE conversation_id = ?1", params![id]);
        let affected = conn
            .execute("DELETE FROM chat_conversations WHERE id = ?1", params![id])
            .unwrap_or(0);
        affected > 0
    }
}

#[cfg(test)]
mod chat_store_tests {
    use super::WorkflowStore;

    fn temp_db(tag: &str) -> std::path::PathBuf {
        let nanos = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        std::env::temp_dir().join(format!("zero-code-{tag}-{nanos}.db"))
    }

    #[test]
    fn round_trips_conversation_with_model_and_thinking() {
        let path = temp_db("conv");
        let store = WorkflowStore::open(&path);

        store.upsert_conversation(
            "sess-1",
            "ws-1",
            "",
            "codex",
            Some("gpt-5"),
            Some("high"),
            Some(r#"{"model":"gpt-5"}"#),
            Some("[]"),
            Some("[]"),
            "idle",
        );

        let conv = store.get_conversation("sess-1").expect("conversation");
        assert_eq!(conv.workspace_id, "ws-1");
        assert_eq!(conv.model.as_deref(), Some("gpt-5"));
        assert_eq!(conv.thinking.as_deref(), Some("high"));

        // The first user prompt becomes the title.
        store.add_chat_message("u1", "sess-1", "user", "Fix the chart bug", None);
        let conv = store.get_conversation("sess-1").expect("conversation");
        assert_eq!(conv.title, "Fix the chart bug");

        // Reopening must not clobber it, and must not lose the model either.
        store.upsert_conversation(
            "sess-1", "ws-1", "", "codex", None, None, None, None, None, "idle",
        );
        let conv = store.get_conversation("sess-1").expect("conversation");
        assert_eq!(conv.title, "Fix the chart bug");
        assert_eq!(conv.model.as_deref(), Some("gpt-5"));
        assert_eq!(conv.thinking.as_deref(), Some("high"));

        assert_eq!(store.list_conversations_for_workspace("ws-1").len(), 1);
        assert!(store.delete_conversation("sess-1"));
        assert!(store.get_chat_messages("sess-1").is_empty());
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn import_adopts_a_row_left_behind_by_opening_a_thread() {
        let path = temp_db("adopt");
        let store = WorkflowStore::open(&path);
        // Reopening a thread before the import ran used to create a bare row.
        store.upsert_conversation("s1", "w", "", "codex", None, None, None, None, None, "idle");

        store.import_conversation(
            "s1", "w", "codex", Some("gpt-6.1-sol"), Some("high"), None, 1000, 2000,
        );
        let conv = store.get_conversation("s1").expect("conversation");
        assert_eq!(conv.model.as_deref(), Some("gpt-6.1-sol"));
        assert_eq!(conv.thinking.as_deref(), Some("high"));
        assert_eq!((conv.created_at, conv.updated_at), (1000, 2000));
        assert!(!store.conversation_has_messages("s1"));

        // Once a transcript exists the import must leave the row alone.
        store.import_chat_message("m1", "s1", "user", "hello", None, 1000);
        assert!(store.conversation_has_messages("s1"));
        store.import_conversation(
            "s1", "w", "codex", Some("other"), None, None, 5000, 6000,
        );
        let conv = store.get_conversation("s1").expect("conversation");
        assert_eq!(conv.model.as_deref(), Some("gpt-6.1-sol"));
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn keeps_transcript_order_and_resets_stale_running_status() {
        let path = temp_db("msgs");
        let store = WorkflowStore::open(&path);
        store.upsert_conversation("s", "w", "t", "codex", None, None, None, None, None, "running");
        store.add_chat_message("a", "s", "user", "hi", None);
        store.add_chat_message("b", "s", "agent", "hello", None);

        let kinds: Vec<String> = store
            .get_chat_messages("s")
            .into_iter()
            .map(|m| format!("{}:{}", m.kind, m.text))
            .collect();
        assert_eq!(kinds, vec!["user:hi", "agent:hello"]);

        // A fresh process owns the sessions: leftover "running" is stale.
        drop(store);
        let reopened = WorkflowStore::open(&path);
        assert_eq!(
            reopened.get_conversation("s").expect("conversation").status,
            "idle"
        );
        std::fs::remove_file(&path).ok();
    }
}
