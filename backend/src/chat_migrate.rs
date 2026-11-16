//! One-time import of the conversation history the agent CLIs keep on disk.
//!
//! `chat_conversations` / `chat_messages` are the source of truth for the
//! sidebar, so history that only exists inside `codex`/`agy` stores has to be
//! copied over once. Codex keeps one JSONL rollout per thread, which is cheap
//! to parse; AGY only stores protobuf blobs, so its threads are read through
//! the adapter's own `session/load` replay instead of guessing a binary format.

use crate::acp::{
    kill_acp_child, resolve_provider_command, spawn_acp_command, turn_rows_with_user,
};
use crate::store::WorkflowStore;
use serde_json::Value;
use std::collections::HashMap;
use std::io::BufRead;
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;

const RPC_TIMEOUT: Duration = Duration::from_secs(60);

/// Import every registered workspace in the background; never blocks startup.
/// Import a workspace's Codex rollouts at most once per process.
///
/// Cheap enough to call from a listing request: it only reads each rollout's
/// header line and skips threads that already have a transcript.
pub fn ensure_codex_workspace(store: &WorkflowStore, workspace_id: &str, path: &str) {
    static DONE: std::sync::OnceLock<std::sync::Mutex<std::collections::HashSet<String>>> =
        std::sync::OnceLock::new();
    let done = DONE.get_or_init(|| std::sync::Mutex::new(std::collections::HashSet::new()));
    if !done.lock().unwrap().insert(workspace_id.to_string()) {
        return;
    }
    let imported = migrate_codex(store, &[(workspace_id.to_string(), path.to_string())]);
    if imported > 0 {
        println!("[chat-migrate] codex: imported {imported} conversations for {workspace_id}");
    }
}

pub fn spawn(store: Arc<WorkflowStore>, workspaces: Vec<(String, String)>) {
    tokio::spawn(async move {
        let store_blocking = store.clone();
        let list = workspaces.clone();
        let codex = tokio::task::spawn_blocking(move || migrate_codex(&store_blocking, &list))
            .await
            .unwrap_or_default();
        if codex > 0 {
            println!("[chat-migrate] codex: imported {codex} conversations");
        }
        for (workspace_id, path) in workspaces {
            match import_via_adapter(&store, &workspace_id, &path, "agy").await {
                Ok(0) => {}
                Ok(n) => println!("[chat-migrate] agy: imported {n} conversations"),
                Err(err) => println!("[chat-migrate] agy: skipped ({err})"),
            }
        }
    });
}

/// Import the history of one workspace right away (used after adding a folder).
pub async fn migrate_workspace(store: &Arc<WorkflowStore>, workspace_id: &str, path: &str) -> usize {
    let store_blocking = store.clone();
    let (ws_id, ws_path) = (workspace_id.to_string(), path.to_string());
    let codex = tokio::task::spawn_blocking(move || {
        migrate_codex(&store_blocking, &[(ws_id, ws_path)])
    })
    .await
    .unwrap_or_default();
    if codex > 0 {
        println!("[chat-migrate] codex: imported {codex} conversations");
    }
    let mut total = codex;
    if let Ok(n) = import_via_adapter(store, workspace_id, path, "agy").await {
        if n > 0 {
            println!("[chat-migrate] agy: imported {n} conversations");
        }
        total += n;
    }
    total
}

// ---------------------------------------------------------------------------
// Codex rollouts
// ---------------------------------------------------------------------------

struct CodexSession {
    id: String,
    cwd: String,
    started_ms: i64,
    updated_ms: i64,
}

fn codex_sessions_root() -> Option<PathBuf> {
    let home = std::env::var("CODEX_HOME")
        .ok()
        .map(PathBuf::from)
        .or_else(|| std::env::var("HOME").ok().map(|h| Path::new(&h).join(".codex")))?;
    let sessions = home.join("sessions");
    sessions.is_dir().then_some(sessions)
}

fn collect_rollouts(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        if path.is_dir() {
            collect_rollouts(&path, out);
        } else if path
            .file_name()
            .and_then(|n| n.to_str())
            .is_some_and(|n| n.starts_with("rollout-") && n.ends_with(".jsonl"))
        {
            out.push(path);
        }
    }
}

/// Read only the header line: that is enough to know the id and the folder.
fn peek_session(path: &Path) -> Option<CodexSession> {
    let file = std::fs::File::open(path).ok()?;
    let mut reader = std::io::BufReader::new(file);
    let mut line = String::new();
    for _ in 0..5 {
        line.clear();
        if reader.read_line(&mut line).ok()? == 0 {
            return None;
        }
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if value.get("type").and_then(|v| v.as_str()) != Some("session_meta") {
            continue;
        }
        let payload = value.get("payload")?;
        let id = payload
            .get("id")
            .or_else(|| payload.get("session_id"))
            .and_then(|v| v.as_str())?
            .to_string();
        let cwd = payload.get("cwd").and_then(|v| v.as_str())?.to_string();
        let started_ms = payload
            .get("timestamp")
            .and_then(|v| v.as_str())
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.timestamp_millis())
            .unwrap_or(0);
        let updated_ms = std::fs::metadata(path)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(started_ms);
        return Some(CodexSession {
            id,
            cwd,
            started_ms: if started_ms > 0 { started_ms } else { updated_ms },
            updated_ms,
        });
    }
    None
}

fn migrate_codex(store: &WorkflowStore, workspaces: &[(String, String)]) -> usize {
    let Some(root) = codex_sessions_root() else {
        return 0;
    };
    let mut files = Vec::new();
    collect_rollouts(&root, &mut files);

    let mut imported = 0;
    for (workspace_id, workspace_path) in workspaces {
        let want = std::fs::canonicalize(workspace_path)
            .unwrap_or_else(|_| PathBuf::from(workspace_path));
        for file in &files {
            let Some(session) = peek_session(file) else {
                continue;
            };
            let Ok(cwd) = std::fs::canonicalize(&session.cwd) else {
                continue;
            };
            if cwd != want || store.conversation_has_messages(&session.id) {
                continue;
            }
            if import_codex_file(store, workspace_id, file, &session) {
                imported += 1;
            }
        }
    }
    imported
}

struct Row {
    kind: String,
    text: String,
    meta: Option<String>,
}

fn import_codex_file(
    store: &WorkflowStore,
    workspace_id: &str,
    file: &Path,
    session: &CodexSession,
) -> bool {
    let Ok(file_handle) = std::fs::File::open(file) else {
        return false;
    };
    let mut rows: Vec<Row> = Vec::new();
    let mut tools: HashMap<String, usize> = HashMap::new();
    let mut model: Option<String> = None;
    let mut thinking: Option<String> = None;

    for line in std::io::BufReader::new(file_handle).lines() {
        let Ok(line) = line else {
            continue;
        };
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        match value.get("type").and_then(|v| v.as_str()) {
            Some("turn_context") => {
                let payload = value.get("payload").unwrap_or(&Value::Null);
                if let Some(m) = payload.get("model").and_then(|v| v.as_str()) {
                    model = Some(m.to_string());
                }
                let effort = payload
                    .get("effort")
                    .or_else(|| payload.get("reasoning_effort"))
                    .and_then(|v| v.as_str())
                    .filter(|e| *e != "none");
                if let Some(e) = effort {
                    thinking = Some(e.to_string());
                }
            }
            Some("response_item") => {
                let payload = value.get("payload").unwrap_or(&Value::Null);
                match payload.get("type").and_then(|v| v.as_str()) {
                    Some("message") => {
                        let role = payload.get("role").and_then(|v| v.as_str()).unwrap_or("");
                        let text = content_text(payload.get("content"));
                        let text = text.trim();
                        if text.is_empty() {
                            continue;
                        }
                        match role {
                            "user" if !is_harness_text(text) => rows.push(Row {
                                kind: "user".into(),
                                text: strip_context_blocks(text),
                                meta: None,
                            }),
                            "assistant" => rows.push(Row {
                                kind: "agent".into(),
                                text: text.to_string(),
                                meta: None,
                            }),
                            _ => {}
                        }
                    }
                    Some("reasoning") => {
                        let text = content_text(payload.get("summary"));
                        let text = if text.trim().is_empty() {
                            content_text(payload.get("content"))
                        } else {
                            text
                        };
                        if !text.trim().is_empty() {
                            rows.push(Row {
                                kind: "thought".into(),
                                text: text.trim().to_string(),
                                meta: None,
                            });
                        }
                    }
                    Some("function_call") | Some("custom_tool_call") => {
                        let Some(call_id) = payload
                            .get("call_id")
                            .or_else(|| payload.get("id"))
                            .and_then(|v| v.as_str())
                        else {
                            continue;
                        };
                        let name = payload.get("name").and_then(|v| v.as_str()).unwrap_or("tool");
                        let raw_input = payload
                            .get("arguments")
                            .or_else(|| payload.get("input"))
                            .cloned()
                            .unwrap_or(Value::Null);
                        let meta = serde_json::json!({
                            "sessionUpdate": "tool_call",
                            "toolCallId": call_id,
                            "title": name,
                            "kind": payload.get("namespace").and_then(|v| v.as_str()).unwrap_or("tool"),
                            "status": "completed",
                            "rawInput": raw_input,
                        });
                        tools.insert(call_id.to_string(), rows.len());
                        rows.push(Row {
                            kind: "tool".into(),
                            text: String::new(),
                            meta: Some(meta.to_string()),
                        });
                    }
                    Some("function_call_output") | Some("custom_tool_call_output") => {
                        let Some(call_id) = payload.get("call_id").and_then(|v| v.as_str()) else {
                            continue;
                        };
                        let Some(index) = tools.get(call_id).copied() else {
                            continue;
                        };
                        let output = payload.get("output").cloned().unwrap_or(Value::Null);
                        let output = if output.is_string() {
                            output
                        } else {
                            Value::String(content_text(Some(&output)))
                        };
                        if let Some(meta) = rows[index].meta.as_mut() {
                            if let Ok(mut parsed) = serde_json::from_str::<Value>(meta) {
                                parsed["rawOutput"] = output;
                                *meta = parsed.to_string();
                            }
                        }
                    }
                    _ => {}
                }
            }
            _ => {}
        }
    }

    if rows.is_empty() || !rows.iter().any(|row| row.kind == "user") {
        return false;
    }
    let config = config_json(model.as_deref(), thinking.as_deref());
    store.import_conversation(
        &session.id,
        workspace_id,
        "codex",
        model.as_deref(),
        thinking.as_deref(),
        config.as_deref(),
        session.started_ms,
        session.updated_ms,
    );
    for (index, row) in rows.iter().enumerate() {
        store.import_chat_message(
            &format!("mig-{}-{index}", session.id),
            &session.id,
            &row.kind,
            &row.text,
            row.meta.as_deref(),
            session.started_ms + index as i64,
        );
    }
    true
}

/// Current value of one `configOptions` entry in a `session/load` result.
fn config_current(result: &Value, ids: &[&str]) -> Option<String> {
    let options = result.get("configOptions")?.as_array()?;
    for option in options {
        let id = option.get("id").and_then(|v| v.as_str())?;
        if ids.contains(&id) {
            if let Some(value) = option.get("currentValue").and_then(|v| v.as_str()) {
                return Some(value.to_string());
            }
        }
    }
    None
}

fn config_json(model: Option<&str>, thinking: Option<&str>) -> Option<String> {
    let mut map = serde_json::Map::new();
    if let Some(model) = model {
        map.insert("model".into(), Value::String(model.to_string()));
    }
    if let Some(thinking) = thinking {
        map.insert("reasoning_effort".into(), Value::String(thinking.to_string()));
    }
    (!map.is_empty()).then(|| Value::Object(map).to_string())
}

/// Join the text of an ACP content array or of a `summary` array.
fn content_text(content: Option<&Value>) -> String {
    let Some(items) = content.and_then(|v| v.as_array()) else {
        return content.and_then(|v| v.as_str()).unwrap_or_default().to_string();
    };
    items
        .iter()
        .filter_map(|item| item.get("text").and_then(|t| t.as_str()))
        .collect::<Vec<_>>()
        .join("")
}

/// Messages the harness injects for itself, not something a person typed.
fn is_harness_text(text: &str) -> bool {
    const PREFIXES: [&str; 10] = [
        "# AGENTS.md instructions",
        "# Files mentioned by the user",
        "<environment_context>",
        "<app-context>",
        "<turn_aborted>",
        "<user_instructions>",
        "The following is the Codex agent history",
        "<INSTRUCTIONS>",
        "System: You are an expert coding assistant",
        "You are an expert coding assistant",
    ];
    let text = text.trim_start();
    PREFIXES.iter().any(|prefix| text.starts_with(prefix))
}

/// Drop context blocks the harness appends to an otherwise real prompt.
fn strip_context_blocks(text: &str) -> String {
    let mut out = text.to_string();
    for marker in ["<environment_context>", "<app-context>", "<user_instructions>"] {
        if let Some(index) = out.find(marker) {
            out.truncate(index);
        }
    }
    out.trim().to_string()
}

// ---------------------------------------------------------------------------
// Any ACP adapter (used for AGY, whose store is protobuf)
// ---------------------------------------------------------------------------

async fn import_via_adapter(
    store: &Arc<WorkflowStore>,
    workspace_id: &str,
    workspace_path: &str,
    provider: &str,
) -> Result<usize, String> {
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt};

    let (command, args, extra_env) = resolve_provider_command(provider);
    let mut child = spawn_acp_command(&command, &args, workspace_path, &extra_env, false)
        .map_err(|e| format!("{command} not available: {e}"))?;
    let mut stdin = child.stdin.take().ok_or("no stdin")?;
    let stdout = child.stdout.take().ok_or("no stdout")?;
    let mut lines = tokio::io::BufReader::new(stdout).lines();

    let mut next_id: u64 = 1;
    let call = |method: &str, params: Value, id: u64| {
        let payload = serde_json::json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": method,
            "params": params,
        });
        format!("{payload}\n")
    };

    let init = call(
        "initialize",
        serde_json::json!({
            "protocolVersion": 1,
            "clientCapabilities": {},
            "clientInfo": { "name": "zero-code-rust", "version": "0.1.0" }
        }),
        0,
    );
    stdin.write_all(init.as_bytes()).await.map_err(|e| e.to_string())?;
    wait_for_response(&mut lines, 0).await?;

    next_id += 1;
    let list_id = next_id;
    let list = call(
        "session/list",
        serde_json::json!({ "cwd": workspace_path, "cursor": Value::Null }),
        list_id,
    );
    stdin.write_all(list.as_bytes()).await.map_err(|e| e.to_string())?;
    let listed = wait_for_response(&mut lines, list_id).await?;

    let mut imported = 0;
    let sessions = listed
        .get("sessions")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    for session in sessions {
        let Some(session_id) = session.get("sessionId").and_then(|v| v.as_str()) else {
            continue;
        };
        let same_folder = session
            .get("cwd")
            .and_then(|v| v.as_str())
            .map_or(true, |cwd| cwd == workspace_path);
        if !same_folder || store.conversation_has_messages(session_id) {
            continue;
        }

        next_id += 1;
        let load_id = next_id;
        let load = call(
            "session/load",
            serde_json::json!({
                "sessionId": session_id,
                "cwd": workspace_path,
                "mcpServers": [],
            }),
            load_id,
        );
        stdin.write_all(load.as_bytes()).await.map_err(|e| e.to_string())?;

        let mut updates: Vec<Value> = Vec::new();
        let load_result: Value = loop {
            let next = tokio::time::timeout(RPC_TIMEOUT, lines.next_line())
                .await
                .map_err(|_| "session/load timed out".to_string())?;
            let Ok(Some(line)) = next else {
                return Err("adapter closed during session/load".into());
            };
            let Ok(value) = serde_json::from_str::<Value>(&line) else {
                continue;
            };
            if value.get("method").and_then(|m| m.as_str()) == Some("session/update") {
                if let Some(update) = value.get("params").and_then(|p| p.get("update")) {
                    updates.push(update.clone());
                }
                continue;
            }
            if value.get("id").and_then(|v| v.as_u64()) == Some(load_id) {
                if let Some(error) = value.get("error") {
                    return Err(format!("session/load failed: {error}"));
                }
                break value.get("result").cloned().unwrap_or(Value::Null);
            }
        };

        let mut rows: Vec<(String, String, Option<String>)> = turn_rows_with_user(&updates)
            .into_iter()
            .filter(|(kind, text, _)| kind != "user" || !is_harness_text(text))
            .collect();
        for row in rows.iter_mut() {
            if row.0 == "user" {
                row.1 = strip_context_blocks(&row.1);
            }
        }
        // A thread with no prompt of its own is reviewer noise, not a chat.
        let has_prompt = rows.iter().any(|(kind, _, _)| kind == "user");
        if rows.is_empty() || !has_prompt {
            continue;
        }
        let updated_ms = session
            .get("updatedAt")
            .and_then(|v| v.as_str())
            .and_then(|s| chrono::DateTime::parse_from_rfc3339(s).ok())
            .map(|d| d.timestamp_millis())
            .unwrap_or_else(|| now_ms());
        let started_ms = updated_ms - rows.len() as i64;
        let title = session
            .get("title")
            .and_then(|v| v.as_str())
            .unwrap_or_default();

        let model = config_current(&load_result, &["model", "model_id"]);
        let thinking = config_current(&load_result, &["reasoning_effort", "thinking", "effort", "thought_level"]);
        let config = config_json(model.as_deref(), thinking.as_deref());
        store.import_conversation(
            session_id,
            workspace_id,
            provider,
            model.as_deref(),
            thinking.as_deref(),
            config.as_deref(),
            started_ms,
            updated_ms,
        );
        // AGY titles a fresh thread with its own system prompt; keep the
        // placeholder then and let the first real prompt name the thread.
        if !title.is_empty() && !is_harness_text(title) {
            store.import_conversation_title(session_id, title.trim());
        }
        for (index, (kind, text, meta)) in rows.iter().enumerate() {
            store.import_chat_message(
                &format!("mig-{session_id}-{index}"),
                session_id,
                kind,
                text,
                meta.as_deref(),
                started_ms + index as i64,
            );
        }
        imported += 1;
    }

    kill_acp_child(&mut child).await;
    Ok(imported)
}

async fn wait_for_response<R: tokio::io::AsyncRead + Unpin>(
    lines: &mut tokio::io::Lines<tokio::io::BufReader<R>>,
    id: u64,
) -> Result<Value, String> {
    loop {
        let next = tokio::time::timeout(RPC_TIMEOUT, lines.next_line())
            .await
            .map_err(|_| "adapter did not answer".to_string())?;
        let Ok(Some(line)) = next else {
            return Err("adapter closed".into());
        };
        let Ok(value) = serde_json::from_str::<Value>(&line) else {
            continue;
        };
        if value.get("id").and_then(|v| v.as_u64()) != Some(id) {
            continue;
        }
        if let Some(error) = value.get("error") {
            return Err(error.to_string());
        }
        return Ok(value.get("result").cloned().unwrap_or(Value::Null));
    }
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::{config_current, is_harness_text, strip_context_blocks};
    use serde_json::json;

    #[test]
    fn ignores_prompts_the_harness_wrote_itself() {
        for text in [
            "# AGENTS.md instructions for /repo",
            "<environment_context>\n  <cwd>/repo</cwd>",
            "# Files mentioned by the user:\n## codex-clipboard-1",
            "The following is the Codex agent history added since your last turn",
            "System: You are an expert coding assistant running in AgentIDE",
            "<turn_aborted>\nThe user interrupted the previous turn",
        ] {
            assert!(is_harness_text(text), "{text}");
        }
        assert!(!is_harness_text("fix the chart legend"));
    }

    #[test]
    fn drops_context_blocks_appended_to_a_real_prompt() {
        let text = "fix the chart legend\n<environment_context>\n  <cwd>/repo</cwd>\n</environment_context>";
        assert_eq!(strip_context_blocks(text), "fix the chart legend");
        assert_eq!(strip_context_blocks("  plain prompt  "), "plain prompt");
    }

    #[test]
    fn reads_the_current_value_of_a_config_option() {
        let result = json!({
            "configOptions": [
                { "id": "model", "currentValue": "gpt-6.1-sol" },
                { "id": "reasoning_effort", "currentValue": "high" }
            ]
        });
        assert_eq!(
            config_current(&result, &["model", "model_id"]).as_deref(),
            Some("gpt-6.1-sol")
        );
        assert_eq!(
            config_current(&result, &["reasoning_effort", "thinking"]).as_deref(),
            Some("high")
        );
        assert_eq!(config_current(&result, &["nope"]), None);
    }
}
