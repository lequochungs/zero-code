use rusqlite::{params, Connection, OptionalExtension};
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
        Self::open_with_chat_cleanup(db_path, true)
    }

    pub fn open_with_chat_cleanup(db_path: &Path, cleanup_chats: bool) -> Arc<Self> {
        let mut conn = Connection::open(db_path).expect("failed to open SQLite database");
        conn.busy_timeout(std::time::Duration::from_secs(5))
            .expect("Set SQLite busy timeout");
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
              agent_queue_managed INTEGER NOT NULL DEFAULT 0,
              FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS workflow_resource_claims (
              resource_key TEXT PRIMARY KEY,
              run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE
            );

            CREATE TABLE IF NOT EXISTS workflow_http_tokens (
              workflow_id TEXT PRIMARY KEY REFERENCES workflows(id) ON DELETE CASCADE,
              token_id TEXT NOT NULL,
              digest BLOB NOT NULL
            );

            CREATE TABLE IF NOT EXISTS workflow_http_runs (
              run_id TEXT PRIMARY KEY REFERENCES runs(id) ON DELETE CASCADE,
              token_id TEXT NOT NULL,
              response TEXT
            );
            CREATE TABLE IF NOT EXISTS run_retry_attempts (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
              node_id TEXT NOT NULL,
              config TEXT NOT NULL,
              previous_error TEXT,
              created_at INTEGER NOT NULL
            );

            CREATE TABLE IF NOT EXISTS workflow_agent_limit (
              id INTEGER PRIMARY KEY CHECK(id = 1),
              capacity INTEGER NOT NULL CHECK(capacity > 0)
            );
            INSERT OR IGNORE INTO workflow_agent_limit(id, capacity) VALUES (1, 2);
            CREATE TABLE IF NOT EXISTS workflow_agent_queue (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              run_id TEXT NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
              node_id TEXT NOT NULL,
              lock_path TEXT NOT NULL,
              state TEXT NOT NULL CHECK(state IN ('queued', 'running'))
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

            CREATE TABLE IF NOT EXISTS workflow_poll_state (
              workflow_id TEXT PRIMARY KEY,
              connector TEXT NOT NULL,
              last_cursor TEXT,
              last_polled_at INTEGER NOT NULL,
              FOREIGN KEY (workflow_id) REFERENCES workflows(id) ON DELETE CASCADE
            );
            ",
        )
        .expect("failed to initialize SQLite tables");
        let migration = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .expect("Lock workflow queue migration");
        let has_agent_queue_flag: bool = migration
            .query_row(
                "SELECT EXISTS(SELECT 1 FROM pragma_table_info('runs') WHERE name='agent_queue_managed')",
                [],
                |r| r.get(0),
            )
            .unwrap();
        if !has_agent_queue_flag {
            migration
                .execute(
                    "ALTER TABLE runs ADD COLUMN agent_queue_managed INTEGER NOT NULL DEFAULT 0",
                    [],
                )
                .expect("Add workflow agent queue migration flag");
        }
        migration.commit().expect("Commit workflow queue migration");

        // Nothing can be running yet: this process owns the in-memory sessions.
        // A leftover "running" row would make the UI spin forever again.
        if cleanup_chats {
            let _ = conn.execute(
                "UPDATE chat_conversations SET status = 'idle' WHERE status <> 'idle'",
                [],
            );
        }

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
        self.save_workflow_definition(toml_content, comment, created_by, false)
    }

    fn save_workflow_definition(
        &self,
        toml_content: &str,
        comment: Option<&str>,
        created_by: Option<&str>,
        preserve_enabled: bool,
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

        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let existing: Option<(i64, String)> = tx
            .query_row(
                "SELECT version, toml_content FROM workflow_versions
                 WHERE workflow_id = ?1 ORDER BY version DESC LIMIT 1",
                params![id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .map_err(|e| e.to_string())?;

        let next_ver = if let Some((version, latest_toml)) = existing {
            if latest_toml.trim() == toml_content.trim() {
                return Ok((id, version));
            }
            // Changing the TOML flag explicitly is still supported. Ordinary
            // edits and rollbacks preserve the runtime toggle.
            if !preserve_enabled
                && parse_workflow_toml(&latest_toml)?["enabled"].as_bool() != Some(enabled)
            {
                Self::update_workflow_enabled(&tx, &id, enabled)?;
            }
            tx.execute(
                "UPDATE workflows SET name = ?1, updated_at = ?2 WHERE id = ?3",
                params![name, now, id],
            )
            .map_err(|e| e.to_string())?;
            version + 1
        } else {
            tx.execute(
                "INSERT INTO workflows (id, name, enabled, created_at, updated_at)
                 VALUES (?1, ?2, ?3, ?4, ?4)
                 ON CONFLICT(id) DO UPDATE SET name = excluded.name, updated_at = excluded.updated_at",
                params![id, name, enabled, now],
            )
            .map_err(|e| e.to_string())?;
            1
        };

        tx.execute(
            "INSERT INTO workflow_versions (workflow_id, version, toml_content, comment, created_at, created_by) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![id, next_ver, toml_content, comment, now, created_by],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;

        Ok((id, next_ver))
    }

    pub fn set_workflow_enabled(&self, id: &str, enabled: bool) -> Result<bool, String> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let found = Self::update_workflow_enabled(&tx, id, enabled)?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok(found)
    }

    fn update_workflow_enabled(
        tx: &rusqlite::Transaction<'_>,
        id: &str,
        enabled: bool,
    ) -> Result<bool, String> {
        let previous: Option<bool> = tx
            .query_row(
                "SELECT enabled FROM workflows WHERE id = ?1",
                params![id],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        let Some(previous) = previous else {
            return Ok(false);
        };
        if previous != enabled {
            tx.execute(
                "UPDATE workflows SET enabled = ?1 WHERE id = ?2",
                params![enabled, id],
            )
            .map_err(|e| e.to_string())?;
            // Re-baseline GitHub on resume so events from the pause aren't replayed.
            tx.execute(
                "DELETE FROM workflow_poll_state WHERE workflow_id = ?1 AND connector = 'github'",
                params![id],
            )
            .map_err(|e| e.to_string())?;
        }
        Ok(true)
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

    pub fn get_workflow_at_version(
        &self,
        id: &str,
        workflow_version: i64,
    ) -> Option<serde_json::Value> {
        let conn = self.conn.lock().unwrap();
        let row: Option<(i64, String)> = conn
            .query_row(
                "SELECT w.enabled, v.toml_content
                 FROM workflows w
                 JOIN workflow_versions v ON w.id = v.workflow_id
                 WHERE w.id = ?1 AND v.version = ?2
                 LIMIT 1",
                params![id, workflow_version],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )
            .optional()
            .ok()?;
        let (enabled, toml_content) = row?;
        let workflow = parse_workflow_toml(&toml_content).ok()?;
        Some(serde_json::json!({
            "workflow": workflow,
            "toml": toml_content,
            "version": workflow_version,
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
        self.save_workflow_definition(
            &toml,
            Some(comment.unwrap_or(&fallback_comment)),
            Some("rollback"),
            true,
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
        let run_id = format!(
            "run_{}_{}",
            now_ms(),
            &uuid::Uuid::new_v4().to_string()[..6]
        );
        let now = now_ms();
        let payload_str =
            serde_json::to_string(trigger_payload).unwrap_or_else(|_| "{}".to_string());
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "INSERT INTO runs (id, workflow_id, workflow_version, status, item_key, triggered_by, trigger_payload, started_at, agent_queue_managed)
             VALUES (?1, ?2, ?3, 'running', ?4, ?5, ?6, ?7, 1)",
            params![run_id, workflow_id, workflow_version, item_key, triggered_by, payload_str, now],
        );
        run_id
    }

    /// An immediate transaction serializes claims across processes and workflows, including paused runs.
    pub fn create_claimed_run(
        &self,
        workflow_id: &str,
        version: i64,
        by: &str,
        payload: &serde_json::Value,
        item_key: Option<&str>,
        require_enabled: bool,
    ) -> Result<String, String> {
        self.create_claimed_run_with_http(
            workflow_id,
            version,
            by,
            payload,
            item_key,
            require_enabled,
            None,
        )
    }

    pub fn create_claimed_run_with_http(
        &self,
        workflow_id: &str,
        version: i64,
        by: &str,
        payload: &serde_json::Value,
        item_key: Option<&str>,
        require_enabled: bool,
        token_id: Option<&str>,
    ) -> Result<String, String> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        if require_enabled {
            let enabled: bool = tx
                .query_row(
                    "SELECT EXISTS(SELECT 1 FROM workflows WHERE id = ?1 AND enabled = 1)",
                    params![workflow_id],
                    |r| r.get(0),
                )
                .map_err(|e| e.to_string())?;
            if !enabled {
                return Err(format!("Workflow \"{workflow_id}\" is disabled or missing"));
            }
        }
        if let Some(key) = item_key {
            let exists: bool = tx.query_row("SELECT EXISTS(SELECT 1 FROM runs WHERE item_key=?1 AND status IN ('running','waiting'))",params![key], |r| r.get(0)).map_err(|e| e.to_string())?;
            if exists {
                return Err("This item already has an active workflow run".into());
            }
        }
        let id = format!("run_{}", uuid::Uuid::new_v4());
        tx.execute("INSERT INTO runs (id,workflow_id,workflow_version,status,item_key,triggered_by,trigger_payload,started_at,agent_queue_managed) VALUES (?1,?2,?3,'running',?4,?5,?6,?7,1)",params![id,workflow_id,version,item_key,by,payload.to_string(),now_ms()]).map_err(|e| e.to_string())?;
        if let Some(token_id) = token_id {
            let inserted = tx
                .execute(
                    "INSERT INTO workflow_http_runs(run_id,token_id)
                 SELECT ?1,token_id FROM workflow_http_tokens WHERE workflow_id=?2 AND token_id=?3",
                    params![id, workflow_id, token_id],
                )
                .map_err(|e| e.to_string())?;
            if inserted == 0 {
                return Err("HTTP token has been revoked".into());
            }
        }
        tx.commit().map_err(|e| e.to_string())?;
        Ok(id)
    }

    pub fn set_http_token(
        &self,
        workflow_id: &str,
        token: Option<(&str, &[u8])>,
    ) -> rusqlite::Result<()> {
        let conn = self.conn.lock().unwrap();
        if let Some((id, digest)) = token {
            conn.execute(
                "INSERT INTO workflow_http_tokens(workflow_id,token_id,digest) VALUES (?1,?2,?3)
                 ON CONFLICT(workflow_id) DO UPDATE SET token_id=excluded.token_id,digest=excluded.digest",
                params![workflow_id, id, digest],
            )?;
        } else {
            conn.execute(
                "DELETE FROM workflow_http_tokens WHERE workflow_id=?1",
                [workflow_id],
            )?;
        }
        Ok(())
    }

    pub fn http_token_id(
        &self,
        workflow_id: &str,
        digest: Option<&[u8]>,
    ) -> rusqlite::Result<Option<String>> {
        self.conn.lock().unwrap().query_row(
            "SELECT token_id FROM workflow_http_tokens WHERE workflow_id=?1 AND (?2 IS NULL OR digest=?2)",
            params![workflow_id, digest], |row| row.get(0),
        ).optional()
    }

    pub fn http_run_result(
        &self,
        workflow_id: &str,
        run_id: &str,
        token_id: &str,
    ) -> rusqlite::Result<Option<(String, Option<String>)>> {
        self.conn.lock().unwrap().query_row(
            "SELECT r.status, CASE WHEN r.status IN ('succeeded','failed') AND r.error IS NULL THEN h.response END
             FROM runs r JOIN workflow_http_runs h ON r.id=h.run_id
             JOIN workflow_http_tokens t ON t.workflow_id=r.workflow_id AND t.token_id=h.token_id
             WHERE r.workflow_id=?1 AND r.id=?2 AND h.token_id=?3",
            params![workflow_id, run_id, token_id], |row| Ok((row.get(0)?, row.get(1)?)),
        ).optional()
    }

    pub fn set_http_run_response(&self, run_id: &str, response: &str) -> rusqlite::Result<()> {
        self.conn.lock().unwrap().execute(
            "UPDATE workflow_http_runs SET response=?2 WHERE run_id=?1",
            params![run_id, response],
        )?;
        Ok(())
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

    pub fn claim_resource(&self, run_id: &str, resource: &str) -> Result<(), String> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        tx.execute(
            "DELETE FROM workflow_resource_claims WHERE run_id IN
             (SELECT id FROM runs WHERE status NOT IN ('running','waiting'))",
            [],
        )
        .map_err(|e| e.to_string())?;
        let owner: Option<String> = tx
            .query_row(
                "SELECT run_id FROM workflow_resource_claims WHERE resource_key=?1",
                params![resource],
                |row| row.get(0),
            )
            .optional()
            .map_err(|e| e.to_string())?;
        if owner.is_some_and(|owner| owner != run_id) {
            return Err(format!("Another active run owns {resource}"));
        }
        tx.execute(
            "INSERT OR IGNORE INTO workflow_resource_claims(resource_key,run_id) VALUES (?1,?2)",
            params![resource, run_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn retry_config(&self, run_id: &str) -> serde_json::Value {
        self.conn
            .lock()
            .unwrap()
            .query_row(
                "SELECT config FROM run_retry_attempts WHERE run_id=?1 ORDER BY id DESC LIMIT 1",
                params![run_id],
                |r| r.get::<_, String>(0),
            )
            .optional()
            .ok()
            .flatten()
            .and_then(|raw| serde_json::from_str(&raw).ok())
            .unwrap_or_else(|| serde_json::json!({}))
    }

    pub fn claim_retry(
        &self,
        run_id: &str,
        node_id: &str,
        resources: &[String],
        config: &serde_json::Value,
    ) -> Result<(), String> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let (status, key, error): (String, Option<String>, Option<String>) = tx
            .query_row(
                "SELECT status,item_key,error FROM runs WHERE id=?1",
                params![run_id],
                |r| Ok((r.get(0)?, r.get(1)?, r.get(2)?)),
            )
            .map_err(|e| e.to_string())?;
        if status != "failed" {
            return Err("Only failed workflow runs can be retried".into());
        }
        let busy: bool = tx.query_row(
            "SELECT EXISTS(SELECT 1 FROM runs WHERE id!=?1 AND item_key=?2 AND status IN ('running','waiting'))",
            params![run_id,key], |r| r.get(0),
        ).map_err(|e| e.to_string())?;
        if busy {
            return Err("This item already has an active workflow run".into());
        }
        tx.execute(
            "DELETE FROM workflow_resource_claims WHERE run_id IN (SELECT id FROM runs WHERE status NOT IN ('running','waiting'))",
            [],
        ).map_err(|e| e.to_string())?;
        for resource in resources {
            let owner: Option<String> = tx
                .query_row(
                    "SELECT run_id FROM workflow_resource_claims WHERE resource_key=?1",
                    params![resource],
                    |r| r.get(0),
                )
                .optional()
                .map_err(|e| e.to_string())?;
            if owner.is_some_and(|owner| owner != run_id) {
                return Err(format!("Another active run owns {resource}"));
            }
            tx.execute(
                "INSERT OR IGNORE INTO workflow_resource_claims(resource_key,run_id) VALUES (?1,?2)",
                params![resource,run_id],
            ).map_err(|e| e.to_string())?;
        }
        tx.execute(
            "INSERT INTO run_retry_attempts(run_id,node_id,config,previous_error,created_at) VALUES (?1,?2,?3,?4,?5)",
            params![run_id,node_id,config.to_string(),error,now_ms()],
        ).map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE runs SET status='running',error=NULL,finished_at=NULL,agent_queue_managed=1 WHERE id=?1",
            params![run_id],
        ).map_err(|e| e.to_string())?;
        tx.execute(
            "UPDATE workflow_http_runs SET response=NULL WHERE run_id=?1",
            [run_id],
        )
        .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())
    }

    pub fn set_workflow_agent_limit(&self, capacity: usize) -> Result<(), String> {
        if capacity == 0 || capacity > 10_000 {
            return Err("WORKFLOW_MAX_CONCURRENT_AGENTS must be between 1 and 10000".into());
        }
        self.conn
            .lock()
            .unwrap()
            .execute(
                "UPDATE workflow_agent_limit SET capacity=?1 WHERE id=1",
                params![capacity as i64],
            )
            .map_err(|e| e.to_string())?;
        Ok(())
    }

    pub fn enqueue_workflow_agent(
        &self,
        run_id: &str,
        node_id: &str,
        lock_path: &Path,
    ) -> Result<i64, String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO workflow_agent_queue(run_id,node_id,lock_path,state) VALUES (?1,?2,?3,'queued')",
            params![run_id, node_id, lock_path.to_str().ok_or("Invalid agent lock path")?],
        ).map_err(|e| e.to_string())?;
        let id = conn.last_insert_rowid();
        // A resumed run now executes under the new queue-aware runner.
        conn.execute(
            "UPDATE runs SET agent_queue_managed=1 WHERE id=?1",
            params![run_id],
        )
        .map_err(|e| e.to_string())?;
        Ok(id)
    }

    /// Atomic FIFO admission across all backend processes sharing this store.
    /// An OS lock keeps each ticket alive; a crashed process releases it.
    pub fn try_start_workflow_agent(&self, ticket: i64) -> Result<(bool, usize, usize), String> {
        let mut conn = self.conn.lock().unwrap();
        let tx = conn
            .transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)
            .map_err(|e| e.to_string())?;
        let rows: Vec<(i64, String)> = {
            let mut stmt = tx
                .prepare("SELECT id,lock_path FROM workflow_agent_queue")
                .map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
        };
        for (id, path) in rows {
            let abandoned = match std::fs::OpenOptions::new()
                .read(true)
                .write(true)
                .open(&path)
            {
                Ok(file) => match file.try_lock() {
                    Ok(()) => true,
                    Err(std::fs::TryLockError::WouldBlock) => false,
                    Err(error) => return Err(format!("Cannot inspect agent ticket lock: {error}")),
                },
                Err(error) if error.kind() == std::io::ErrorKind::NotFound => true,
                Err(error) => return Err(format!("Cannot inspect agent ticket: {error}")),
            };
            if abandoned {
                tx.execute("DELETE FROM workflow_agent_queue WHERE id=?1", params![id])
                    .map_err(|e| e.to_string())?;
                let _ = std::fs::remove_file(path);
            }
        }
        let capacity: usize = tx
            .query_row(
                "SELECT capacity FROM workflow_agent_limit WHERE id=1",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let state: String = tx
            .query_row(
                "SELECT state FROM workflow_agent_queue WHERE id=?1",
                params![ticket],
                |r| r.get(0),
            )
            .map_err(|e| format!("Agent queue ticket unavailable: {e}"))?;
        if state == "running" {
            tx.commit().map_err(|e| e.to_string())?;
            return Ok((true, 0, capacity));
        }
        let running: usize = tx
            .query_row(
                "SELECT count(*) FROM workflow_agent_queue WHERE state='running'",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        // Older workers cannot acquire tickets. During a rolling upgrade,
        // reserve capacity until their existing workflow runs finish.
        let legacy_runs: Vec<(i64, String)> = {
            let mut stmt = tx.prepare(
                "SELECT r.started_at,v.toml_content FROM runs r
                 JOIN workflow_versions v ON v.workflow_id=r.workflow_id AND v.version=r.workflow_version
                 WHERE r.agent_queue_managed=0 AND r.status='running'"
            ).map_err(|e| e.to_string())?;
            let rows = stmt
                .query_map([], |r| Ok((r.get(0)?, r.get(1)?)))
                .map_err(|e| e.to_string())?;
            rows.collect::<Result<_, _>>().map_err(|e| e.to_string())?
        };
        let legacy_active = legacy_runs.iter().any(|(started, definition)| {
            let Ok(workflow) = parse_workflow_toml(definition) else {
                return true;
            };
            let minutes = workflow["limits"]["max_run_minutes"]
                .as_i64()
                .unwrap_or(60)
                .clamp(1, 1440);
            now_ms() < started.saturating_add(minutes * 60_000)
                && workflow["nodes"]
                    .as_array()
                    .is_some_and(|nodes| nodes.iter().any(|n| n["type"] == "agent"))
        });
        let first: i64 = tx
            .query_row(
                "SELECT id FROM workflow_agent_queue WHERE state='queued' ORDER BY id LIMIT 1",
                [],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        let admitted = !legacy_active && running < capacity && first == ticket;
        if admitted {
            tx.execute(
                "UPDATE workflow_agent_queue SET state='running' WHERE id=?1",
                params![ticket],
            )
            .map_err(|e| e.to_string())?;
        }
        let position: usize = tx
            .query_row(
                "SELECT count(*) FROM workflow_agent_queue WHERE state='queued' AND id<=?1",
                params![ticket],
                |r| r.get(0),
            )
            .map_err(|e| e.to_string())?;
        tx.commit().map_err(|e| e.to_string())?;
        Ok((admitted, position, capacity))
    }

    pub fn release_workflow_agent(&self, ticket: i64) {
        let _ = self.conn.lock().unwrap().execute(
            "DELETE FROM workflow_agent_queue WHERE id=?1",
            params![ticket],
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

    /// Monitor view: recent runs, optionally pinned to one workflow or status.
    pub fn list_runs_scoped(
        &self,
        workflow_id: Option<&str>,
        status: Option<&str>,
        limit: i64,
        offset: i64,
    ) -> Vec<RunRecord> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, workflow_id, workflow_version, status, item_key, triggered_by, trigger_payload, error, started_at, finished_at
                 FROM runs
                 WHERE (?1 IS NULL OR workflow_id = ?1)
                   AND (?2 IS NULL OR status = ?2)
                 ORDER BY started_at DESC LIMIT ?3 OFFSET ?4",
            )
            .unwrap();
        stmt.query_map(params![workflow_id, status, limit, offset], |r| {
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
        })
        .unwrap()
        .flatten()
        .collect()
    }

    /// Steps for several runs at once, ordered by run then step index.
    pub fn get_run_steps_for_runs(&self, run_ids: &[String]) -> Vec<StepRecord> {
        if run_ids.is_empty() {
            return Vec::new();
        }
        let conn = self.conn.lock().unwrap();
        let placeholders = std::iter::repeat("?")
            .take(run_ids.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT id, run_id, node_id, step_index, status, input, output, error, agent_conversation_id, started_at, finished_at
             FROM run_steps WHERE run_id IN ({placeholders})
             ORDER BY run_id ASC, step_index ASC, id ASC"
        );
        let mut stmt = conn.prepare(&sql).unwrap();
        let rows = stmt.query_map(rusqlite::params_from_iter(run_ids.iter()), |r| {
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
        });
        match rows {
            Ok(rows) => rows.flatten().collect(),
            Err(_) => Vec::new(),
        }
    }

    /// `(run_id, node_id, step_index, status)` for the given runs, in step order.
    /// The monitor needs the traversal itself, not just the last row, so it can
    /// draw a live progress bar and the mini status strip per run.
    pub fn run_step_points(&self, run_ids: &[String]) -> Vec<(String, String, i64, String)> {
        if run_ids.is_empty() {
            return Vec::new();
        }
        let conn = self.conn.lock().unwrap();
        let placeholders = std::iter::repeat("?")
            .take(run_ids.len())
            .collect::<Vec<_>>()
            .join(",");
        let sql = format!(
            "SELECT run_id, node_id, step_index, status FROM run_steps
             WHERE run_id IN ({placeholders}) ORDER BY run_id ASC, step_index ASC, id ASC"
        );
        let mut stmt = conn.prepare(&sql).unwrap();
        let rows = stmt.query_map(rusqlite::params_from_iter(run_ids.iter()), |r| {
            Ok((
                r.get::<_, String>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, i64>(2)?,
                r.get::<_, String>(3)?,
            ))
        });
        match rows {
            Ok(rows) => rows.flatten().collect(),
            Err(_) => Vec::new(),
        }
    }

    /// Every gate that ever belonged to a run, newest first.
    pub fn gates_for_run(&self, run_id: &str) -> Vec<GateRecord> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT id, run_id, node_id, status, prompt, channel, respond_by, resolved_at, resolved_by, comment
                 FROM gates WHERE run_id = ?1 ORDER BY rowid ASC",
            )
            .unwrap();
        stmt.query_map(params![run_id], |r| {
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

    /// `status -> count`, scoped to one workflow and/or a start-time window.
    /// The monitor chips must agree with the filtered table, so the same
    /// scoping that lists the runs also counts them.
    pub fn run_status_counts(
        &self,
        workflow_id: Option<&str>,
        since_ms: Option<i64>,
    ) -> Vec<(String, i64)> {
        let conn = self.conn.lock().unwrap();
        let mut stmt = conn
            .prepare(
                "SELECT status, COUNT(*) FROM runs
                 WHERE (?1 IS NULL OR workflow_id = ?1)
                   AND (?2 IS NULL OR started_at >= ?2)
                 GROUP BY status",
            )
            .unwrap();
        stmt.query_map(params![workflow_id, since_ms], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)?))
        })
        .unwrap()
        .flatten()
        .collect()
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
        let finished_at = if matches!(status, "succeeded" | "failed" | "skipped" | "cancelled") {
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
        let finished_at = if matches!(status, "succeeded" | "failed" | "skipped" | "cancelled") {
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

    pub fn finish_running_steps(&self, run_id: &str, status: &str, error: Option<&str>) {
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "UPDATE run_steps SET status = ?1, error = COALESCE(?2, error), finished_at = ?3
             WHERE run_id = ?4 AND status IN ('running','waiting')",
            params![status, error, now_ms(), run_id],
        );
    }

    pub fn create_gate(&self, run_id: &str, node_id: &str, prompt: &str, channel: &str) -> String {
        let gate_id = format!(
            "gate_{}_{}",
            now_ms(),
            &uuid::Uuid::new_v4().to_string()[..6]
        );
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

    pub fn list_conversations_for_workspace(
        &self,
        workspace_id: &str,
    ) -> Vec<ChatConversationRecord> {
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
        // Message IDs from adapters/turn buffers are only unique within a chat.
        let id = format!("{conversation_id}:{id}");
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

    /// True until the first user message gives the conversation its name.
    ///
    /// The agent is told to keep that name as an explicit title, which also
    /// stops the adapter from asking its own model for one.
    pub fn conversation_is_unnamed(&self, conversation_id: &str) -> bool {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT COUNT(1) FROM chat_messages WHERE conversation_id = ?1 AND kind = 'user'",
            params![conversation_id],
            |row| row.get::<_, i64>(0),
        )
        .map(|count| count == 0)
        .unwrap_or(true)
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

    pub fn delete_conversation(&self, id: &str) -> bool {
        let conn = self.conn.lock().unwrap();
        let _ = conn.execute(
            "DELETE FROM chat_messages WHERE conversation_id = ?1",
            params![id],
        );
        let affected = conn
            .execute("DELETE FROM chat_conversations WHERE id = ?1", params![id])
            .unwrap_or(0);
        affected > 0
    }

    pub fn get_poll_cursor(&self, workflow_id: &str) -> Option<(Option<String>, i64)> {
        let conn = self.conn.lock().unwrap();
        conn.query_row(
            "SELECT last_cursor, last_polled_at FROM workflow_poll_state WHERE workflow_id = ?1",
            params![workflow_id],
            |r| Ok((r.get(0)?, r.get(1)?)),
        )
        .optional()
        .ok()
        .flatten()
    }

    pub fn update_poll_cursor(
        &self,
        workflow_id: &str,
        connector: &str,
        cursor: Option<&str>,
        timestamp: i64,
    ) -> Result<(), String> {
        let conn = self.conn.lock().unwrap();
        conn.execute(
            "INSERT INTO workflow_poll_state (workflow_id, connector, last_cursor, last_polled_at)
             SELECT ?1, ?2, ?3, ?4 WHERE EXISTS (
                 SELECT 1 FROM workflows WHERE id = ?1 AND enabled = 1
             )
             ON CONFLICT(workflow_id) DO UPDATE SET
                connector = excluded.connector,
                last_cursor = excluded.last_cursor,
                last_polled_at = excluded.last_polled_at",
            params![workflow_id, connector, cursor, timestamp],
        )
        .map_err(|e| e.to_string())?;
        Ok(())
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
    fn keeps_transcript_order_and_resets_stale_running_status() {
        let path = temp_db("msgs");
        let store = WorkflowStore::open(&path);
        store.upsert_conversation(
            "s", "w", "t", "codex", None, None, None, None, None, "running",
        );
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

    #[test]
    fn message_ids_are_scoped_to_their_conversation() {
        let path = temp_db("message-isolation");
        let store = WorkflowStore::open(&path);
        for id in ["a", "b"] {
            store.upsert_conversation(id, "w", "", "codex", None, None, None, None, None, "idle");
        }
        store.add_chat_message("m0", "a", "agent", "A answer", None);
        store.add_chat_message("m0", "b", "agent", "B answer", None);
        store.add_chat_message("m0", "b", "agent", "B updated", None);
        assert_eq!(store.get_chat_messages("a")[0].text, "A answer");
        let b = store.get_chat_messages("b");
        assert_eq!(b.len(), 1);
        assert_eq!(b[0].text, "B updated");
        drop(store);
        std::fs::remove_file(&path).ok();
    }

    #[test]
    fn a_conversation_is_unnamed_until_its_first_user_turn() {
        let path = temp_db("unnamed");
        let store = WorkflowStore::open(&path);
        store.upsert_conversation("s", "w", "", "codex", None, None, None, None, None, "idle");

        assert!(store.conversation_is_unnamed("s"));
        // Agent output does not name a thread; only a user turn does.
        store.add_chat_message("a", "s", "agent", "hello", None);
        assert!(store.conversation_is_unnamed("s"));
        store.add_chat_message("u", "s", "user", "hi", None);
        assert!(!store.conversation_is_unnamed("s"));

        std::fs::remove_file(&path).ok();
    }
}

#[cfg(test)]
mod workflow_claim_tests {
    use super::*;
    #[test]
    fn retry_is_atomic_reclaims_resources_and_keeps_failure_history() {
        let path = std::env::temp_dir().join(format!("zc-retry-{}.db", uuid::Uuid::new_v4()));
        let store = WorkflowStore::open(&path);
        store
            .save_workflow("id='fixture'\nname='Fixture'\n", None, None)
            .unwrap();
        let run = store
            .create_claimed_run(
                "fixture",
                1,
                "test",
                &serde_json::json!({}),
                Some("issue#1"),
                true,
            )
            .unwrap();
        store.update_run_status(&run, "failed", Some("quota exhausted"));
        store.upsert_conversation(
            "active-chat",
            "workspace",
            "",
            "codex",
            None,
            None,
            None,
            None,
            None,
            "running",
        );
        let other = WorkflowStore::open_with_chat_cleanup(&path, false);
        assert_eq!(
            store.get_conversation("active-chat").unwrap().status,
            "running"
        );
        let busy = other
            .create_claimed_run(
                "fixture",
                1,
                "test",
                &serde_json::json!({}),
                Some("issue#1"),
                true,
            )
            .unwrap();
        assert!(store
            .claim_retry(&run, "implement", &[], &serde_json::json!({}))
            .is_err());
        other.update_run_status(&busy, "succeeded", None);
        let owner = other
            .create_claimed_run(
                "fixture",
                1,
                "test",
                &serde_json::json!({}),
                Some("issue#2"),
                true,
            )
            .unwrap();
        let resources = vec!["github:pr:fixture/project#17".to_string()];
        other.claim_resource(&owner, &resources[0]).unwrap();
        assert!(store
            .claim_retry(&run, "implement", &resources, &serde_json::json!({}))
            .is_err());
        other.update_run_status(&owner, "succeeded", None);
        let config = serde_json::json!({"agent_model":"available-model","llm_provider":"test"});
        store
            .claim_retry(&run, "implement", &resources, &config)
            .unwrap();
        assert!(other
            .claim_retry(&run, "implement", &resources, &config)
            .is_err());
        let resumed = store.get_run(&run).unwrap();
        assert_eq!(resumed.status, "running");
        assert!(resumed.error.is_none());
        assert!(resumed.finished_at.is_none());
        assert_eq!(store.retry_config(&run), config);
        let conn = Connection::open(&path).unwrap();
        let previous: String = conn
            .query_row(
                "SELECT previous_error FROM run_retry_attempts WHERE run_id=?1",
                params![run],
                |r| r.get(0),
            )
            .unwrap();
        assert_eq!(previous, "quota exhausted");
        drop((store, other, conn));
        std::fs::remove_file(path).unwrap();
    }

    #[test]
    fn pr_claims_exclude_other_runs_and_release_terminal_owners() {
        let path = std::env::temp_dir().join(format!("zc-resource-{}.db", uuid::Uuid::new_v4()));
        let store = WorkflowStore::open(&path);
        store
            .save_workflow("id='fixture'\nname='Fixture'\n", None, None)
            .unwrap();
        let a = store
            .create_claimed_run(
                "fixture",
                1,
                "test",
                &serde_json::json!({}),
                Some("issue#1"),
                true,
            )
            .unwrap();
        let b = store
            .create_claimed_run(
                "fixture",
                1,
                "test",
                &serde_json::json!({}),
                Some("issue#2"),
                true,
            )
            .unwrap();
        let other_connection = WorkflowStore::open(&path);
        store.claim_resource(&a, "github:pr:owner/repo#17").unwrap();
        store.claim_resource(&a, "github:pr:owner/repo#17").unwrap();
        assert!(other_connection
            .claim_resource(&b, "github:pr:owner/repo#17")
            .is_err());
        other_connection
            .claim_resource(&b, "github:pr:owner/repo#18")
            .unwrap();
        store.update_run_status(&a, "waiting", None);
        assert!(other_connection
            .claim_resource(&b, "github:pr:owner/repo#17")
            .is_err());
        store.update_run_status(&a, "succeeded", None);
        other_connection
            .claim_resource(&b, "github:pr:owner/repo#17")
            .unwrap();
        std::fs::remove_file(path).unwrap();
    }
    #[test]
    fn active_and_paused_items_cannot_be_claimed_twice() {
        let path = std::env::temp_dir().join(format!("zc-claim-{}.db", uuid::Uuid::new_v4()));
        let store = WorkflowStore::open(&path);
        store
            .save_workflow(
                "id = 'fixture'\nname = 'Fixture'\nenabled = true\n",
                None,
                None,
            )
            .unwrap();
        let payload = serde_json::json!({});
        let id = store
            .create_claimed_run("fixture", 1, "test", &payload, Some("repo#7"), true)
            .unwrap();
        assert!(store
            .create_claimed_run("fixture", 1, "test", &payload, Some("repo#7"), true)
            .is_err());
        store
            .save_workflow(
                "id = 'fixture-copy'\nname = 'Fixture copy'\nenabled = true\n",
                None,
                None,
            )
            .unwrap();
        assert!(store
            .create_claimed_run("fixture-copy", 1, "test", &payload, Some("repo#7"), true)
            .is_err());
        store.update_run_status(&id, "waiting", None);
        assert!(store
            .create_claimed_run("fixture", 1, "test", &payload, Some("repo#7"), true)
            .is_err());
        store.update_run_status(&id, "succeeded", None);
        assert!(store
            .create_claimed_run("fixture", 1, "test", &payload, Some("repo#7"), true)
            .is_ok());
        drop(store);
        let _ = std::fs::remove_file(path);
    }
}
