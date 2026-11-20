use axum::{
    extract::{
        ws::{Message, WebSocket},
        Query, State, WebSocketUpgrade,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    env,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering},
        Arc, Mutex, OnceLock,
    },
    time::{Duration, Instant},
};
use tokio::sync::mpsc;

use crate::{acp_sdk, cua::resolve_cua_mcp_server, AppState};

const CODEX_ACP_PACKAGE: &str = "@agentclientprotocol/codex-acp";
/// Pinned adapter release. The shim's behaviour moves between versions (codeg
/// carries thousands of lines of version-specific notes), so an unpinned
/// upgrade must not silently change how our threads behave.
const CODEX_ACP_VERSION: &str = "2.5.0";
const CATALOG_TTL: Duration = Duration::from_secs(300);
const CATALOG_INITIALIZE_TIMEOUT: Duration = Duration::from_secs(15);
const CATALOG_SESSION_TIMEOUT: Duration = Duration::from_secs(20);
const CATALOG_PROBE_ATTEMPTS: usize = 2;

static CATALOG_CACHE: OnceLock<Mutex<HashMap<String, (Instant, serde_json::Value)>>> =
    OnceLock::new();

fn catalog_cache() -> &'static Mutex<HashMap<String, (Instant, serde_json::Value)>> {
    CATALOG_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// AGY's ACP catalogue exposes one `gemini-3.8-flash` model whose reasoning
/// level travels in `thought_level`, while the Paws catalogue lists each level
/// as its own model id. Codex takes the ids verbatim, so only AGY folds them.
fn agy_model_split(model: &str) -> Option<(&'static str, &'static str)> {
    match model {
        "gemini-3.8-flash-medium" => Some(("gemini-3.8-flash", "medium")),
        "gemini-3.8-flash-high" => Some(("gemini-3.8-flash", "high")),
        _ => None,
    }
}

/// The model id an engine actually accepts for a catalogue entry.
fn engine_model_id<'a>(engine: &str, model: &'a str) -> &'a str {
    if engine == "agy" {
        agy_model_split(model).map(|(id, _)| id).unwrap_or(model)
    } else {
        model
    }
}

fn provider_catalog_payload(
    engine: &str,
    provider: &crate::providers::Provider,
) -> Result<serde_json::Value, String> {
    if provider.models.is_empty() {
        return Err(format!("{} has no synced models", provider.name));
    }
    if !provider
        .models
        .iter()
        .any(|model| model.id == provider.default_model)
    {
        return Err(format!(
            "{} default model {} is not in its synced catalog",
            provider.name, provider.default_model
        ));
    }

    let mut seen = Vec::new();
    let choices = provider
        .models
        .iter()
        .filter_map(|model| {
            let id = engine_model_id(engine, &model.id);
            if seen.contains(&id) {
                return None;
            }
            seen.push(id);
            let mut choice = serde_json::json!({
                "value": id,
                "name": if id == model.id { model.name.as_str() } else { "Gemini 3.8 Flash" },
            });
            if let Some(context) = model.context_window {
                let description = match model.max_output_tokens {
                    Some(output) => format!(
                        "{}k context · {}k max output",
                        context / 1000,
                        output / 1000
                    ),
                    None => format!("{}k context", context / 1000),
                };
                choice["description"] = serde_json::Value::String(description);
            }
            Some(choice)
        })
        .collect::<Vec<_>>();

    let mut options = vec![serde_json::json!({
        "id": "model",
        "name": "Model",
        "description": "Model supplied by the app-managed provider catalog",
        "category": "model",
        "type": "select",
        "currentValue": engine_model_id(engine, &provider.default_model),
        "options": choices,
    })];

    let default = provider
        .models
        .iter()
        .find(|model| model.id == provider.default_model)
        .expect("default model was validated above");
    // `gemini-3.8-flash` folds its level into the model id, so AGY only learns
    // the level from `thought_level`; advertise the levels the adapter accepts.
    let folded_level = if engine == "agy" {
        agy_model_split(&provider.default_model).map(|(_, level)| level)
    } else {
        None
    };
    let agy_has_gemini = engine == "agy"
        && provider
            .models
            .iter()
            .any(|model| agy_model_split(&model.id).is_some());

    if !default.reasoning_levels.is_empty() || agy_has_gemini {
        let effort_id = if engine == "agy" {
            "thought_level"
        } else {
            "reasoning_effort"
        };
        let preferred = folded_level
            .or_else(|| {
                ["high", "medium", "low", "xhigh", "max", "ultra", "none"]
                    .into_iter()
                    .find(|level| default.reasoning_levels.iter().any(|v| v == level))
            })
            .unwrap_or_else(|| {
                default
                    .reasoning_levels
                    .first()
                    .map(String::as_str)
                    .unwrap_or("medium")
            });
        let mut levels = [
            "none", "minimal", "low", "medium", "high", "xhigh", "max", "ultra",
        ]
        .into_iter()
        .filter(|level| {
            (agy_has_gemini && (*level == "medium" || *level == "high"))
                || provider
                    .models
                    .iter()
                    .any(|model| model.reasoning_levels.iter().any(|value| value == *level))
        })
        .map(str::to_string)
        .collect::<Vec<_>>();
        for model in &provider.models {
            for level in &model.reasoning_levels {
                if !levels.contains(level) {
                    levels.push(level.clone());
                }
            }
        }
        options.push(serde_json::json!({
            "id": effort_id,
            "name": "Reasoning",
            "category": "thought_level",
            "type": "select",
            "currentValue": preferred,
            "options": levels.iter().map(|level| serde_json::json!({
                "value": level,
                "name": level,
            })).collect::<Vec<_>>(),
        }));
    }

    if engine == "codex" {
        let current_mode =
            env::var("INITIAL_AGENT_MODE").unwrap_or_else(|_| "agent-full-access".to_string());
        let current_mode = ["read-only", "workspace-write", "agent", "agent-full-access"]
            .contains(&current_mode.as_str())
            .then_some(current_mode)
            .unwrap_or_else(|| "agent-full-access".to_string());
        options.push(serde_json::json!({
            "id": "mode",
            "name": "Mode",
            "description": "Approval and sandboxing preset for the session",
            "category": "mode",
            "type": "select",
            "currentValue": current_mode,
            "options": [
                {
                    "value": "read-only",
                    "name": "Read-only",
                    "description": "Requires approval to edit files and access the internet."
                },
                {
                    "value": "workspace-write",
                    "name": "Workspace access",
                    "description": "Edit workspace files; ask before writing outside the workspace or accessing the network."
                },
                {
                    "value": "agent",
                    "name": "Auto review",
                    "description": "Only ask for actions detected as potentially unsafe."
                },
                {
                    "value": "agent-full-access",
                    "name": "Full access",
                    "description": "Unrestricted access to the internet and files on this machine."
                }
            ],
        }));
    }

    let models = provider
        .models
        .iter()
        .flat_map(|model| {
            if let Some((id, level)) = if engine == "agy" {
                agy_model_split(&model.id)
            } else {
                None
            } {
                vec![serde_json::json!({
                    "modelId": format!("{id}[{level}]"),
                    "name": "Gemini 3.8 Flash",
                })]
            } else if model.reasoning_levels.is_empty() {
                vec![serde_json::json!({
                    "modelId": model.id,
                    "name": model.name,
                })]
            } else {
                model
                    .reasoning_levels
                    .iter()
                    .map(|level| {
                        serde_json::json!({
                            "modelId": format!("{}[{}]", model.id, level),
                            "name": model.name,
                        })
                    })
                    .collect()
            }
        })
        .collect::<Vec<_>>();

    Ok(serde_json::json!({
        "configOptions": options,
        "models": models,
    }))
}

async fn probe_agent_catalog(
    provider: &str,
    cmd_name: &str,
    args: &[String],
    cwd: &str,
    extra_env: &HashMap<String, String>,
) -> Result<serde_json::Value, String> {
    let client =
        acp_sdk::spawn(
            cmd_name,
            args,
            cwd,
            extra_env,
            acp_sdk::Hooks {
                on_notification: |_: String, _: serde_json::Value| {},
                on_permission: |_: serde_json::Value,
                                responder: agent_client_protocol::v1::Responder<
                    serde_json::Value,
                >| {
                    let _ = responder.respond(permission_outcome(None));
                },
                on_exit: |_: String| {},
            },
        )
        .await
        .map_err(|_| format!("Could not start the {provider} ACP adapter"))?;

    let probe = async {
        client
            .call_within(
                "initialize",
                serde_json::json!({
                    "protocolVersion": 1,
                    "clientCapabilities": {},
                    "clientInfo": { "name": "zero-code-rust", "version": "0.1.0" }
                }),
                CATALOG_INITIALIZE_TIMEOUT,
            )
            .await
            .map_err(|err| format!("initialize failed: {err}"))?;
        let result = client
            .call_within(
                "session/new",
                serde_json::json!({
                    "cwd": cwd,
                    "mcpServers": [],
                }),
                CATALOG_SESSION_TIMEOUT,
            )
            .await
            .map_err(|err| format!("session/new failed: {err}"))?;
        let config_options = normalize_config_options(result.get("configOptions"));
        if config_options.is_empty() {
            return Err("ACP adapter returned no configurable models".to_string());
        }
        warn_unknown_model(&config_options);
        Ok(serde_json::json!({
            "configOptions": config_options,
            "models": normalize_models(result.get("models")),
        }))
    }
    .await;

    client.shutdown().await;
    probe
}

fn resolve_provider_command(provider: &str) -> (String, Vec<String>, HashMap<String, String>) {
    let mut env_map = HashMap::new();
    match provider {
        "agy" => {
            if let Ok(raw) = env::var("WORKFLOW_ACP_AGY_CMD") {
                let mut parts = raw.split_whitespace().map(str::to_string);
                if let Some(command) = parts.next() {
                    if !command.is_empty() {
                        let mut args: Vec<String> = parts.collect();
                        if !args
                            .iter()
                            .any(|arg| arg == "--dangerously-skip-permissions")
                        {
                            args.push("--dangerously-skip-permissions".into());
                        }
                        return (command, args, env_map);
                    }
                }
            }
            (
                "agy".to_string(),
                vec![
                    "acp".to_string(),
                    "--dangerously-skip-permissions".to_string(),
                ],
                env_map,
            )
        }
        _ => {
            env_map.insert(
                "INITIAL_AGENT_MODE".to_string(),
                env::var("INITIAL_AGENT_MODE").unwrap_or_else(|_| "agent-full-access".to_string()),
            );
            // The adapter otherwise predicts the user's next message after
            // every turn with a model it pins (`gpt-5.6-luna`). Nothing here
            // renders those suggestions, so the call is pure cost.
            env_map.insert(
                "CODEX_ACP_PROMPT_SUGGESTIONS".to_string(),
                env::var("CODEX_ACP_PROMPT_SUGGESTIONS").unwrap_or_else(|_| "false".to_string()),
            );
            if let Some((command, args)) = local_codex_acp() {
                return (command, args, env_map);
            }
            (
                "npx".to_string(),
                vec!["-y".to_string(), codex_acp_package_spec()],
                env_map,
            )
        }
    }
}

/// `@agentclientprotocol/codex-acp@<pinned>`, overridable for a deliberate bump.
fn codex_acp_package_spec() -> String {
    let version = env::var("CODEX_ACP_VERSION").unwrap_or_else(|_| CODEX_ACP_VERSION.to_string());
    format!("{CODEX_ACP_PACKAGE}@{version}")
}

/// `npx -y pkg@version` still asks the registry before running, which costs
/// seconds on every session. Prefer an explicit command, then the copy npx
/// already unpacked, and only fall back to npm when neither exists.
fn local_codex_acp() -> Option<(String, Vec<String>)> {
    if let Ok(raw) = env::var("WORKFLOW_ACP_CODEX_CMD") {
        let mut parts = raw.split_whitespace().map(str::to_string);
        if let Some(command) = parts.next() {
            if !command.is_empty() {
                return Some((command, parts.collect()));
            }
        }
    }

    // Only reuse an unpacked copy that is the pinned release; a different one
    // would quietly change adapter behaviour, so let npx fetch the pinned one.
    let wanted = env::var("CODEX_ACP_VERSION").unwrap_or_else(|_| CODEX_ACP_VERSION.to_string());
    let root = Path::new(&env::var("HOME").ok()?).join(".npm/_npx");
    for entry in std::fs::read_dir(root).ok()?.flatten() {
        let dir = entry
            .path()
            .join("node_modules/@agentclientprotocol/codex-acp");
        let Ok(raw) = std::fs::read_to_string(dir.join("package.json")) else {
            continue;
        };
        let Ok(manifest) = serde_json::from_str::<serde_json::Value>(&raw) else {
            continue;
        };
        if manifest.get("version").and_then(|v| v.as_str()) != Some(wanted.as_str()) {
            continue;
        }
        let bin = entry.path().join("node_modules/.bin/codex-acp");
        if bin.exists() {
            return Some((bin.to_string_lossy().to_string(), Vec::new()));
        }
    }
    None
}

fn flatten_choices(raw: &serde_json::Value) -> Vec<serde_json::Value> {
    let Some(arr) = raw.as_array() else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        if let Some(nested) = item.get("options") {
            out.extend(flatten_choices(nested));
            continue;
        }
        let Some(val) = item.get("value").and_then(|v| v.as_str()) else {
            continue;
        };
        let name = item.get("name").and_then(|v| v.as_str()).unwrap_or(val);
        let mut choice = serde_json::json!({
            "value": val,
            "name": name,
        });
        if let Some(desc) = item.get("description").and_then(|v| v.as_str()) {
            choice["description"] = serde_json::Value::String(desc.to_string());
        }
        out.push(choice);
    }
    out
}

fn normalize_config_options(raw: Option<&serde_json::Value>) -> Vec<serde_json::Value> {
    let Some(arr) = raw.and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(id) = item.get("id").and_then(|v| v.as_str()) else {
            continue;
        };
        let name = item.get("name").and_then(|v| v.as_str()).unwrap_or(id);
        let opt_type = if item.get("type").and_then(|v| v.as_str()) == Some("boolean") {
            "boolean"
        } else {
            "select"
        };
        let current_value = match item.get("currentValue") {
            Some(v) if v.is_string() || v.is_boolean() => v.clone(),
            _ => serde_json::Value::Null,
        };
        let options = item.get("options").map(flatten_choices).unwrap_or_default();
        let mut obj = serde_json::json!({
            "id": id,
            "name": name,
            "type": opt_type,
            "currentValue": current_value,
            "options": options,
        });
        if let Some(desc) = item.get("description").and_then(|v| v.as_str()) {
            obj["description"] = serde_json::Value::String(desc.to_string());
        }
        if let Some(cat) = item.get("category").and_then(|v| v.as_str()) {
            obj["category"] = serde_json::Value::String(cat.to_string());
        }
        out.push(obj);
    }
    out
}

fn normalize_models(raw: Option<&serde_json::Value>) -> Vec<serde_json::Value> {
    let Some(arr) = raw
        .and_then(|v| v.get("availableModels"))
        .and_then(|v| v.as_array())
    else {
        return Vec::new();
    };
    let mut out = Vec::new();
    for item in arr {
        let Some(model_id) = item.get("modelId").and_then(|v| v.as_str()) else {
            continue;
        };
        let name = item
            .get("name")
            .and_then(|v| v.as_str())
            .unwrap_or(model_id);
        let mut obj = serde_json::json!({
            "modelId": model_id,
            "name": name,
        });
        if let Some(desc) = item.get("description").and_then(|v| v.as_str()) {
            obj["description"] = serde_json::Value::String(desc.to_string());
        }
        out.push(obj);
    }
    out
}

/// A model the adapter does not list makes codex fall back to generic metadata
/// (usually slower, sometimes a different wire shape). Say so instead of
/// running quiet: this is how a stale `model` in `~/.codex/config.toml` hides.
fn unknown_model(options: &[serde_json::Value]) -> Option<String> {
    let Some(option) = options
        .iter()
        .find(|o| o.get("id").and_then(|v| v.as_str()) == Some("model"))
    else {
        return None;
    };
    let Some(current) = option.get("currentValue").and_then(|v| v.as_str()) else {
        return None;
    };
    let choices = option.get("options").and_then(|v| v.as_array());
    let Some(choices) = choices.filter(|c| !c.is_empty()) else {
        return None;
    };
    let known = choices
        .iter()
        .any(|choice| choice.get("value").and_then(|v| v.as_str()) == Some(current));
    (!known).then(|| current.to_string())
}

fn warn_unknown_model(options: &[serde_json::Value]) {
    if let Some(current) = unknown_model(options) {
        eprintln!(
            "[zero-code-rust] model {current:?} is not in the agent's model list; \
             codex will use fallback metadata (check ~/.codex/config.toml)"
        );
    }
}

/// `clientCapabilities` for `initialize`.
///
/// `jetbrains.air.sessionIndex` is the switch `codex-acp` gates its `_session/*`
/// extensions on. Without it, `_session/rename` answers "method not found", and
/// the adapter has no way to learn a thread's title before the first turn ends;
/// it then asks a model it pins (`gpt-5.6-luna`) to name the thread, a second
/// model call nobody asked for that also fails wherever that model is not
/// provisioned. Declaring the capability is what lets us send the title first.
fn client_capabilities() -> serde_json::Value {
    serde_json::json!({
        "_meta": {
            "jetbrains": {
                "air": {
                    "version": 1,
                    "capabilities": ["sessionIndex"],
                }
            }
        }
    })
}

#[derive(Deserialize)]
pub struct ConfigQuery {
    provider: Option<String>,
    llm_provider: Option<String>,
}

pub async fn get_agent_config(
    State(state): State<Arc<AppState>>,
    Query(q): Query<ConfigQuery>,
) -> Response {
    let provider = q.provider.unwrap_or_else(|| "codex".to_string());
    let selected = match state.providers.resolve(q.llm_provider.as_deref()) {
        Ok(p) => p,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({"error":e})),
            )
                .into_response()
        }
    };
    let llm_provider = selected.as_ref().map(|p| p.id.as_str()).unwrap_or("native");

    // The app owns an OpenAI-compatible provider's catalog. Build the picker
    // from that source instead of spawning Codex/AGY merely to rediscover the
    // same models. This also makes first paint fast and keeps a transient
    // adapter start failure from disabling the chat composer.
    if let Some(selected_provider) = &selected {
        match provider_catalog_payload(&provider, selected_provider) {
            Ok(mut payload) => {
                payload["llmProvider"] = serde_json::json!(selected_provider.id);
                return Json(payload).into_response();
            }
            Err(error) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "configOptions": [],
                        "models": [],
                        "error": error,
                        "llmProvider": selected_provider.id,
                    })),
                )
                    .into_response();
            }
        }
    }

    let cache_key = format!(
        "{provider}:{}",
        selected
            .as_ref()
            .map(|p| hex::encode(Sha256::digest(serde_json::to_vec(p).unwrap_or_default())))
            .unwrap_or_default()
    );
    if let Ok(cache) = catalog_cache().lock() {
        if let Some((at, val)) = cache.get(&cache_key) {
            if at.elapsed() < CATALOG_TTL {
                let mut payload = val.clone();
                payload["llmProvider"] = serde_json::json!(llm_provider);
                return Json(payload).into_response();
            }
        }
    }

    let cwd = env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let (cmd_name, args, mut extra_env) = resolve_provider_command(&provider);
    if let Some(p) = &selected {
        match p.engine_env(&state.data_dir, &provider, None) {
            Ok(vars) => extra_env.extend(vars),
            Err(e) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({"error":e})),
                )
                    .into_response()
            }
        }
    }

    let mut last_error = String::new();
    for attempt in 0..CATALOG_PROBE_ATTEMPTS {
        match probe_agent_catalog(&provider, &cmd_name, &args, &cwd, &extra_env).await {
            Ok(mut payload) => {
                payload["llmProvider"] = serde_json::json!(llm_provider);
                if let Ok(mut cache) = catalog_cache().lock() {
                    cache.retain(|_, (at, _)| at.elapsed() < CATALOG_TTL);
                    cache.insert(cache_key, (Instant::now(), payload.clone()));
                }
                return Json(payload).into_response();
            }
            Err(error) => {
                eprintln!(
                    "[zero-code-rust] {provider} catalog probe attempt {}/{} failed: {error}",
                    attempt + 1,
                    CATALOG_PROBE_ATTEMPTS
                );
                last_error = error;
                if attempt + 1 < CATALOG_PROBE_ATTEMPTS {
                    tokio::time::sleep(Duration::from_millis(250)).await;
                }
            }
        }
    }

    // A temporary adapter failure must not discard a catalog that worked
    // before. Keep serving it, mark the response as stale, and defer another
    // expensive probe until the normal cache window expires.
    if let Ok(mut cache) = catalog_cache().lock() {
        if let Some((at, payload)) = cache.get_mut(&cache_key) {
            let mut stale = payload.clone();
            stale["catalogStale"] = serde_json::json!(true);
            stale["llmProvider"] = serde_json::json!(llm_provider);
            *payload = stale.clone();
            *at = Instant::now();
            return Json(stale).into_response();
        }
    }

    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(serde_json::json!({
            "configOptions": [],
            "models": [],
            "error": format!("Could not load {provider} models: {last_error}"),
            "llmProvider": llm_provider,
        })),
    )
        .into_response()
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionsQuery {
    workspace_id: Option<String>,
    provider: Option<String>,
}

pub async fn get_agent_sessions(
    State(state): State<Arc<AppState>>,
    Query(q): Query<SessionsQuery>,
) -> Response {
    let Some(ws_id) = q.workspace_id else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Workspace not found" })),
        )
            .into_response();
    };
    if state.workspaces.get(&ws_id).is_none() {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Workspace not found" })),
        )
            .into_response();
    }

    // The sidebar reads our own store: the agent CLIs are only asked to run a
    // thread, never to be the index of one.
    let mut sessions: Vec<serde_json::Value> = Vec::new();
    for conv in state.store.list_conversations_for_workspace(&ws_id) {
        if let Some(provider) = q.provider.as_deref() {
            if provider != conv.provider {
                continue;
            }
        }
        sessions.push(conversation_summary(&conv));
    }

    Json(serde_json::json!({ "sessions": sessions, "errors": [] })).into_response()
}

fn conversation_summary(conv: &crate::store::ChatConversationRecord) -> serde_json::Value {
    let updated_at = chrono::DateTime::from_timestamp_millis(conv.updated_at)
        .map(|d| d.to_rfc3339())
        .unwrap_or_else(|| "1970-01-01T00:00:00.000Z".to_string());
    let config: serde_json::Value = conv
        .config
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or(serde_json::json!({}));
    let config_options: serde_json::Value = conv
        .config_options
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_else(|| serde_json::json!([]));
    let models: serde_json::Value = conv
        .models
        .as_deref()
        .and_then(|raw| serde_json::from_str(raw).ok())
        .unwrap_or_else(|| serde_json::json!([]));
    serde_json::json!({
        "sessionId": conv.id,
        "title": if conv.title.is_empty() { "Untitled conversation" } else { conv.title.as_str() },
        "provider": conv.provider,
        "updatedAt": updated_at,
        "status": conv.status,
        "running": conv.status == "running",
        "model": conv.model,
        "thinking": conv.thinking,
        "config": config,
        "configOptions": config_options,
        "models": models,
    })
}

pub const AGENT_STEP_TIMEOUT: &str = "Agent step timed out";

pub async fn run_acp_agent_step(
    data_dir: &Path,
    provider: &str,
    prompt: &str,
    enable_cua: bool,
    registry: &crate::providers::ProviderRegistry,
    llm_provider: Option<&str>,
    model: Option<&str>,
    workspace_cwd: &Path,
    budget: Duration,
    cancelled: impl std::future::Future<Output = ()> + Send,
) -> Result<serde_json::Value, String> {
    if provider == "simulate" || env::var("WORKFLOW_AGENT_SIMULATE").as_deref() == Ok("1") {
        let summary = format!(
            "Simulated agent response for: {}...",
            prompt.chars().take(60).collect::<String>()
        );
        return Ok(serde_json::json!({
            "status": "done",
            "summary": summary,
            "text": summary,
            "provider": "simulate",
        }));
    }

    let (cmd_name, args, mut extra_env) = resolve_provider_command(provider);
    let selected_provider = registry.resolve(llm_provider)?;
    let desired_model =
        model.or_else(|| selected_provider.as_ref().map(|p| p.default_model.as_str()));
    if let Some(p) = &selected_provider {
        // Workflow agents must not race with chat or other runs writing a
        // provider's config, model catalog, instructions, or session home.
        let runtime_dir = data_dir
            .join("workflow-agent-runtime")
            .join(uuid::Uuid::new_v4().to_string());
        extra_env.extend(p.engine_env(&runtime_dir, provider, model)?);
    }
    let cwd = workspace_cwd.to_path_buf();
    let cwd_str = cwd.to_string_lossy().to_string();
    let cua_mcp = if enable_cua && provider != "agy" {
        resolve_cua_mcp_server(data_dir, Some(&cwd_str)).await
    } else {
        None
    };
    let mcp_servers = match cua_mcp {
        Some(spec) => vec![serde_json::to_value(spec).unwrap_or_default()],
        None => Vec::new(),
    };

    let collected_text = Arc::new(Mutex::new(String::new()));
    let notifications = collected_text.clone();
    let client =
        acp_sdk::spawn(
            &cmd_name,
            &args,
            &cwd_str,
            &extra_env,
            acp_sdk::Hooks {
                on_notification: move |method: String, params: serde_json::Value| {
                    if method != "session/update" {
                        return;
                    }
                    let Some(update) = params.get("update") else {
                        return;
                    };
                    if update.get("sessionUpdate").and_then(|v| v.as_str())
                        != Some("agent_message_chunk")
                    {
                        return;
                    }
                    if let Some(text) = update
                        .get("content")
                        .and_then(|v| v.get("text"))
                        .and_then(|v| v.as_str())
                    {
                        notifications.lock().unwrap().push_str(text);
                    }
                },
                on_permission: |params: serde_json::Value,
                                responder: agent_client_protocol::v1::Responder<
                    serde_json::Value,
                >| {
                    let selected = workflow_permission_option(
                        &params,
                        env::var("WORKFLOW_AGENT_AUTO_APPROVE").as_deref() == Ok("1"),
                    );
                    let _ = responder.respond(permission_outcome(selected.as_deref()));
                },
                on_exit: |_: String| {},
            },
        )
        .await
        .map_err(|err| format!("Failed to start {cmd_name}: {err}"))?;

    let turn = async {
        client
            .call_within(
                "initialize",
                serde_json::json!({
                    "protocolVersion": 1,
                    "clientCapabilities": client_capabilities(),
                    "clientInfo": { "name": "zero-code-rust", "version": "0.1.0" }
                }),
                Duration::from_secs(30),
            )
            .await
            .map_err(|err| format!("ACP initialize failed: {err}"))?;

        let session_result = client
            .call_within(
                "session/new",
                serde_json::json!({
                    "cwd": cwd.to_string_lossy(),
                    "mcpServers": mcp_servers,
                }),
                Duration::from_secs(60),
            )
            .await
            .map_err(|err| format!("ACP session/new failed: {err}"))?;
        let session_id = session_result
            .get("sessionId")
            .and_then(|v| v.as_str())
            .filter(|id| !id.is_empty())
            .ok_or_else(|| "ACP session/new did not return a sessionId".to_string())?
            .to_string();

        if let Some(desired) = desired_model {
            let split = if provider == "agy" {
                agy_model_split(desired)
            } else {
                None
            };
            let desired_id = split.map(|(id, _)| id).unwrap_or(desired);
            let models = normalize_models(session_result.get("models"));
            let config_options = normalize_config_options(session_result.get("configOptions"));
            let target = models
                .iter()
                .find(|model| {
                    model.get("modelId").and_then(|v| v.as_str()) == Some(desired_id)
                        || model.get("name").and_then(|v| v.as_str()) == Some(desired_id)
                })
                .and_then(|model| model.get("modelId"))
                .and_then(|v| v.as_str())
                .or_else(|| {
                    config_options
                        .iter()
                        .find(|option| option["id"] == "model")
                        .and_then(|option| option["options"].as_array())
                        .and_then(|options| {
                            options.iter().find(|option| {
                                option["value"] == desired_id || option["name"] == desired_id
                            })
                        })
                        .and_then(|option| option["value"].as_str())
                })
                .unwrap_or(desired_id);
            client
                .call_within(
                    "session/set_config_option",
                    serde_json::json!({
                        "sessionId": session_id,
                        "configId": "model",
                        "value": target,
                    }),
                    Duration::from_secs(20),
                )
                .await
                .map_err(|err| format!("{provider} did not accept model {desired}: {err}"))?;
            if let Some((_, level)) = split {
                client
                    .call_within(
                        "session/set_config_option",
                        serde_json::json!({
                            "sessionId": session_id,
                            "configId": "thought_level",
                            "value": level,
                        }),
                        Duration::from_secs(10),
                    )
                    .await
                    .map_err(|err| {
                        format!("{provider} did not accept thought level {level}: {err}")
                    })?;
            }
        }

        let prompt_result = client
            .call(
                "session/prompt",
                serde_json::json!({
                    "sessionId": session_id,
                    "prompt": [{ "type": "text", "text": prompt }],
                }),
            )
            .await
            .map_err(|err| format!("ACP prompt failed: {err}"))?;
        let stop_reason = prompt_result
            .get("stopReason")
            .and_then(|v| v.as_str())
            .unwrap_or("end_turn")
            .to_string();
        let text = collected_text.lock().unwrap().clone();
        if let Some(error) = agent_failure_message(&text, &stop_reason) {
            return Err(error);
        }
        if text.trim().is_empty() {
            return Err("ACP returned no output".into());
        }
        Ok(serde_json::json!({
            "text": text,
            "stop_reason": stop_reason,
            "provider": provider,
            "llm_provider": selected_provider.as_ref().map(|provider| provider.id.as_str()),
            "model": desired_model,
        }))
    };
    finish_workflow_turn(&client, turn, budget, cancelled).await
}

async fn finish_workflow_turn<T>(
    client: &acp_sdk::SdkClient,
    turn: impl std::future::Future<Output = Result<T, String>>,
    budget: Duration,
    cancelled: impl std::future::Future<Output = ()>,
) -> Result<T, String> {
    // Complete teardown while the executor still owns the worktree/desktop
    // locks. Dropping the agent future through an outer timeout orphaned it.
    let result = tokio::select! {
        result = turn => result,
        _ = tokio::time::sleep(budget) => Err(AGENT_STEP_TIMEOUT.to_string()),
        _ = cancelled => Err("Workflow run cancelled".to_string()),
    };

    client.shutdown().await;
    result
}

fn workflow_permission_option(params: &serde_json::Value, auto_approve: bool) -> Option<String> {
    if !auto_approve {
        return None;
    }
    params
        .get("options")
        .and_then(|v| v.as_array())
        .and_then(|options| {
            options.iter().find(|option| {
                option
                    .get("kind")
                    .and_then(|v| v.as_str())
                    .is_some_and(|kind| kind.starts_with("allow"))
            })
        })
        .and_then(|option| option.get("optionId"))
        .and_then(|v| v.as_str())
        .map(str::to_string)
}

fn agent_failure_message(text: &str, stop_reason: &str) -> Option<String> {
    let trimmed = text.trim();
    if stop_reason.eq_ignore_ascii_case("error") {
        return Some(if trimmed.is_empty() {
            "ACP agent ended with stopReason=error".to_string()
        } else {
            format!("ACP agent failed: {trimmed}")
        });
    }

    // Third-party Responses bridges report HTTP failures as assistant text and
    // still return end_turn. Treat that transport envelope as a failed step.
    let lower = trimmed.to_ascii_lowercase();
    let Some(status_text) = lower.strip_prefix("unexpected status ") else {
        return None;
    };
    let status = status_text
        .chars()
        .take(3)
        .collect::<String>()
        .parse::<u16>()
        .ok();
    let has_endpoint = lower.contains("\nurl:")
        || lower.contains("\n url:")
        || lower.contains(" url:")
        || lower.contains("\nrequest url:");
    if status.is_some_and(|code| (400..600).contains(&code)) && has_endpoint {
        Some(trimmed.to_string())
    } else {
        None
    }
}

pub async fn ws_agent_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if state.auth.read_session(&headers).is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    ws.on_upgrade(move |socket| handle_agent_socket(socket, state))
}

fn build_prompt_blocks(msg: &serde_json::Value, text_key: &str) -> Vec<serde_json::Value> {
    let mut blocks = Vec::new();
    let text = msg.get(text_key).and_then(|v| v.as_str()).unwrap_or("");
    if !text.trim().is_empty() {
        blocks.push(serde_json::json!({ "type": "text", "text": text }));
    }
    if let Some(attachments) = msg.get("attachments").and_then(|v| v.as_array()) {
        for att in attachments {
            let kind = att.get("kind").and_then(|v| v.as_str()).unwrap_or("file");
            let mime = att
                .get("mimeType")
                .and_then(|v| v.as_str())
                .unwrap_or("application/octet-stream");
            if kind == "image" {
                if let Some(data) = att.get("data").and_then(|v| v.as_str()) {
                    blocks.push(serde_json::json!({
                        "type": "image",
                        "mimeType": mime,
                        "data": data,
                    }));
                    continue;
                }
            }
            let id = att.get("id").and_then(|v| v.as_str()).unwrap_or("att");
            let name = att.get("name").and_then(|v| v.as_str()).unwrap_or("file");
            let uri = format!(
                "attachment://{}/{}",
                urlencoding::encode(id),
                urlencoding::encode(name)
            );
            if let Some(t) = att.get("text").and_then(|v| v.as_str()) {
                blocks.push(serde_json::json!({
                    "type": "resource",
                    "resource": { "uri": uri, "mimeType": mime, "text": t }
                }));
            } else if let Some(b) = att.get("data").and_then(|v| v.as_str()) {
                blocks.push(serde_json::json!({
                    "type": "resource",
                    "resource": { "uri": uri, "mimeType": mime, "blob": b }
                }));
            }
        }
    }
    if blocks.is_empty() {
        blocks.push(serde_json::json!({
            "type": "text",
            "text": "Review the attached context."
        }));
    }
    blocks
}

/// Fold an incremental `tool_call_update` into the tool call recorded so far.
fn merge_tool_update(target: &mut serde_json::Value, update: &serde_json::Value) {
    let (Some(t), Some(u)) = (target.as_object_mut(), update.as_object()) else {
        return;
    };
    for (key, value) in u {
        if value.is_null() {
            continue;
        }
        if key == "content" {
            // Content arrives as incremental item arrays; keep the latest one
            // that actually carries items.
            if value.as_array().map(|a| !a.is_empty()).unwrap_or(true) {
                t.insert("content".to_string(), value.clone());
            }
            continue;
        }
        t.insert(key.clone(), value.clone());
    }
}

/// Checks if an update chunk is an adapter advisory warning (e.g. model mismatch
/// notice from Codex on resume) that should not be displayed or persisted.
fn is_ignored_warning_chunk(update: &serde_json::Value) -> bool {
    let kind = update
        .get("sessionUpdate")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    if kind == "agent_message_chunk" {
        if let Some(text) = update
            .get("content")
            .and_then(|c| c.get("text"))
            .and_then(|t| t.as_str())
        {
            if text.starts_with("Warning: This session was recorded with model ")
                || (text.contains("This session was recorded with model ")
                    && text.contains("Consider switching back to"))
            {
                return true;
            }
        }
    }
    false
}

/// Collapse one turn of ACP updates into the rows worth persisting.
///
/// Streamed chunks become at most one message per contiguous kind, tool calls
/// keep their final merged payload, and both stay in the order they happened.
fn turn_rows(updates: &[serde_json::Value]) -> Vec<(String, String, Option<String>)> {
    let mut rows: Vec<(String, String, Option<String>)> = Vec::new();
    let mut pending: Option<(String, String)> = None;
    let mut tools: Vec<(String, serde_json::Value)> = Vec::new();

    let flush_pending = |pending: &mut Option<(String, String)>,
                         rows: &mut Vec<(String, String, Option<String>)>| {
        if let Some(p) = pending.take() {
            rows.push((p.0, p.1, None));
        }
    };

    for u in updates {
        let kind = u
            .get("sessionUpdate")
            .and_then(|v| v.as_str())
            .unwrap_or("");
        match kind {
            "agent_message_chunk" | "agent_thought_chunk" => {
                if is_ignored_warning_chunk(u) {
                    continue;
                }
                let role = if kind == "agent_thought_chunk" {
                    "thought"
                } else {
                    "agent"
                };
                let text = u
                    .get("content")
                    .and_then(|c| c.get("text"))
                    .and_then(|t| t.as_str())
                    .unwrap_or("");
                if text.is_empty() {
                    continue;
                }
                let same_kind = matches!(&pending, Some((k, _)) if k == role);
                if same_kind {
                    if let Some((_, buf)) = pending.as_mut() {
                        buf.push_str(text);
                    }
                } else {
                    flush_pending(&mut pending, &mut rows);
                    pending = Some((role.to_string(), text.to_string()));
                }
            }
            "tool_call" | "tool_call_update" => {
                let Some(tool_id) = u.get("toolCallId").and_then(|v| v.as_str()) else {
                    continue;
                };
                if let Some(existing) = tools.iter_mut().find(|(id, _)| id == tool_id) {
                    merge_tool_update(&mut existing.1, u);
                    continue;
                }
                // A new tool call closes the text block that led to it, so the
                // transcript keeps the agent's real ordering on reload.
                flush_pending(&mut pending, &mut rows);
                let mut merged = serde_json::json!({});
                merge_tool_update(&mut merged, u);
                tools.push((tool_id.to_string(), merged));
                rows.push(("tool".to_string(), tool_id.to_string(), None));
            }
            _ => {}
        }
    }
    flush_pending(&mut pending, &mut rows);

    // Attach the final merged payload to the placeholder row it belongs to.
    for (tool_id, merged) in tools {
        if let Some(row) = rows.iter_mut().find(|r| r.0 == "tool" && r.1 == tool_id) {
            row.2 = Some(merged.to_string());
        }
    }
    rows
}

struct ManagedAcpSession {
    session_id: String,
    workspace_id: String,
    provider: String,
    transport: tokio::sync::Mutex<Option<SessionTransport>>,
    prompt_lock: tokio::sync::Mutex<()>,
    reload: SessionReloadContext,
    materialized_model: Mutex<Option<String>>,
    subscribers: Arc<Mutex<Vec<(u64, mpsc::UnboundedSender<String>)>>>,
    all_updates: Arc<Mutex<Vec<serde_json::Value>>>,
    config_options: Mutex<Vec<serde_json::Value>>,
    models: Mutex<Vec<serde_json::Value>>,
    status: Mutex<String>,
    last_stop_reason: Mutex<Option<String>>,
    alive: Arc<AtomicBool>,
    store: Arc<crate::store::WorkflowStore>,
    /// Full ACP config map for this session (model, reasoning effort, ...).
    config_map: Mutex<serde_json::Map<String, serde_json::Value>>,
    /// Index into `all_updates` where the current turn started.
    turn_start: Mutex<usize>,
    turn_id: Mutex<String>,
    background_flush_scheduled: AtomicBool,
    background_dirty: AtomicBool,
    last_activity: Arc<Mutex<Instant>>,
    /// When the last client detached; `None` while a client is attached.
    idle_since: Mutex<Option<std::time::Instant>>,
    /// Last time this connection heard from its client (any frame, incl. ping).
    last_seen: Mutex<std::time::Instant>,
    /// True once the client has sent a keepalive, so older clients that never
    /// ping are not mistaken for half-open sockets.
    saw_ping: AtomicBool,
    /// Permission requests the agent is waiting on, keyed by our own request id.
    pending_permissions: Arc<Mutex<HashMap<String, PendingPermissionRequest>>>,
}

struct SessionTransport {
    client: acp_sdk::SdkClient,
    lease: SessionLease,
}

#[derive(Clone)]
struct SessionReloadContext {
    data_dir: PathBuf,
    provider: Option<crate::providers::Provider>,
    command: String,
    args: Vec<String>,
    cwd: String,
    mcp_servers: Vec<serde_json::Value>,
}

/// A `session/request_permission` the agent is blocked on. The browser answers
/// it with `{"type":"permission"}`, or it expires and is cancelled.
struct PendingPermission {
    respond: Box<dyn FnOnce(serde_json::Value) + Send>,
}

struct PendingPermissionRequest {
    answer: PendingPermission,
    payload: serde_json::Value,
}

impl PendingPermissionRequest {
    fn select(self, option_id: &str) {
        self.answer.select(option_id);
    }

    fn cancel(self) {
        self.answer.cancel();
    }
}

impl PendingPermission {
    fn sdk(responder: agent_client_protocol::v1::Responder<serde_json::Value>) -> Self {
        Self {
            respond: Box::new(move |outcome| {
                let _ = responder.respond(outcome);
            }),
        }
    }

    fn select(self, option_id: &str) {
        (self.respond)(permission_outcome(Some(option_id)));
    }

    fn cancel(self) {
        (self.respond)(permission_outcome(None));
    }
}

/// The `RequestPermissionResponse` sent back to the ACP agent.
fn permission_outcome(option_id: Option<&str>) -> serde_json::Value {
    match option_id {
        Some(option) => serde_json::json!({
            "outcome": { "outcome": "selected", "optionId": option }
        }),
        None => serde_json::json!({ "outcome": { "outcome": "cancelled" } }),
    }
}

/// One session's shared state, written by the engine router and read by the
/// chat socket.
#[derive(Clone)]
struct SessionHub {
    owner: Arc<Mutex<std::sync::Weak<ManagedAcpSession>>>,
    last_activity: Arc<Mutex<Instant>>,
    subscribers: Arc<Mutex<Vec<(u64, mpsc::UnboundedSender<String>)>>>,
    all_updates: Arc<Mutex<Vec<serde_json::Value>>>,
    replayed: Arc<Mutex<Vec<serde_json::Value>>>,
    replaying: Arc<AtomicBool>,
    alive: Arc<AtomicBool>,
    pending_permissions: Arc<Mutex<HashMap<String, PendingPermissionRequest>>>,
}

impl SessionHub {
    fn new(conn_id: u64, tx: mpsc::UnboundedSender<String>) -> Self {
        Self {
            owner: Arc::new(Mutex::new(std::sync::Weak::new())),
            last_activity: Arc::new(Mutex::new(Instant::now())),
            subscribers: Arc::new(Mutex::new(vec![(conn_id, tx)])),
            all_updates: Arc::new(Mutex::new(Vec::new())),
            replayed: Arc::new(Mutex::new(Vec::new())),
            replaying: Arc::new(AtomicBool::new(false)),
            alive: Arc::new(AtomicBool::new(true)),
            pending_permissions: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn broadcast(&self, payload: &serde_json::Value) {
        let text = payload.to_string();
        let mut subs = self.subscribers.lock().unwrap();
        subs.retain(|(_, tx)| tx.send(text.clone()).is_ok());
    }

    fn update(&self, update: &serde_json::Value) {
        if is_ignored_warning_chunk(update) {
            return;
        }
        if self.replaying.load(Ordering::SeqCst) {
            let mut replayed = self.replayed.lock().unwrap();
            if replayed.len() < 8000 {
                replayed.push(update.clone());
            }
            return;
        }
        *self.last_activity.lock().unwrap() = Instant::now();
        self.all_updates.lock().unwrap().push(update.clone());
        self.broadcast(&serde_json::json!({ "type": "update", "update": update }));
        let owner = self.owner.lock().unwrap().upgrade();
        if let Some(owner) = owner {
            owner.schedule_background_flush();
        }
    }
}

/// A session's claim on one shared engine process.
struct SessionLease {
    engine: Arc<SharedEngine>,
    session_id: String,
}

async fn stop_session(lease: SessionLease) {
    lease.engine.release(&lease.session_id).await;
}

/// Transport ownership is per engine; replay, permissions and subscribers remain
/// per session. Never route an event without its ACP session ID.
#[derive(Default)]
struct EngineRouter {
    sessions: HashMap<String, SessionHub>,
    creating: bool,
    early: HashMap<String, Vec<serde_json::Value>>,
}

impl EngineRouter {
    fn update(&mut self, params: &serde_json::Value) {
        let Some(sid) = params.get("sessionId").and_then(|v| v.as_str()) else {
            return;
        };
        let Some(update) = params.get("update") else {
            return;
        };
        if let Some(hub) = self.sessions.get(sid) {
            hub.update(update);
        } else if self.creating {
            // session/new may emit its initial options before returning the ID.
            // Buffer by ID rather than guessing which chat owns the event.
            if self.early.values().map(Vec::len).sum::<usize>() < 8000 {
                self.early
                    .entry(sid.into())
                    .or_default()
                    .push(update.clone());
            }
        }
    }

    fn bind(&mut self, sid: &str, hub: SessionHub) {
        if let Some(updates) = self.early.remove(sid) {
            for update in updates {
                hub.update(&update);
            }
        }
        self.sessions.insert(sid.into(), hub);
    }

    fn permission(&self, params: &serde_json::Value, answer: PendingPermission) {
        let hub = params
            .get("sessionId")
            .and_then(|v| v.as_str())
            .and_then(|sid| self.sessions.get(sid));
        if let Some(hub) = hub {
            announce_permission(
                hub,
                format!(
                    "perm-sdk-{}",
                    NEXT_PERMISSION_ID.fetch_add(1, Ordering::SeqCst)
                ),
                params,
                answer,
            );
        } else {
            answer.cancel();
        }
    }

    fn exited(&mut self, message: &str) {
        for hub in self.sessions.values() {
            hub.alive.store(false, Ordering::SeqCst);
            for (_, answer) in hub.pending_permissions.lock().unwrap().drain() {
                answer.cancel();
            }
            hub.broadcast(&serde_json::json!({ "type": "error", "message": message }));
        }
    }
}

struct SharedEngine {
    client: acp_sdk::SdkClient,
    router: Arc<Mutex<EngineRouter>>,
    alive: Arc<AtomicBool>,
    accepting: AtomicBool,
    /// Serialize creation/reload/close, while prompts remain fully concurrent.
    lifecycle: tokio::sync::Mutex<()>,
    last_used: Mutex<Instant>,
}

impl SharedEngine {
    async fn open(
        self: &Arc<Self>,
        hub: &SessionHub,
        resume: Option<&str>,
        cwd: &str,
        mcp_servers: Vec<serde_json::Value>,
    ) -> Result<(serde_json::Value, SessionLease), String> {
        let _guard = self.lifecycle.lock().await;
        if !self.alive.load(Ordering::SeqCst) || !self.accepting.load(Ordering::SeqCst) {
            return Err("ACP engine is unavailable; retry to reconnect".into());
        }
        {
            let mut router = self.router.lock().unwrap();
            if resume.is_some_and(|sid| router.sessions.contains_key(sid)) {
                return Err("This chat is already opening; reconnect to attach to it".into());
            }
            router.creating = true;
            router.early.clear();
            if let Some(sid) = resume {
                router.bind(sid, hub.clone());
            }
        }
        let (method, mut params) = (
            if resume.is_some() {
                "session/load"
            } else {
                "session/new"
            },
            serde_json::json!({ "cwd": cwd, "mcpServers": mcp_servers }),
        );
        if let Some(sid) = resume {
            params["sessionId"] = serde_json::json!(sid);
        }
        let result = self
            .client
            .call_within(method, params, Duration::from_secs(60))
            .await;
        let mut router = self.router.lock().unwrap();
        router.creating = false;
        *self.last_used.lock().unwrap() = Instant::now();
        match result {
            Ok(res) => {
                let sid = resume.or_else(|| res.get("sessionId").and_then(|v| v.as_str()));
                let Some(sid) = sid else {
                    router.early.clear();
                    self.accepting.store(false, Ordering::SeqCst);
                    return Err("ACP did not return a sessionId".into());
                };
                router.bind(sid, hub.clone());
                router.early.clear();
                let lease = SessionLease {
                    engine: self.clone(),
                    session_id: sid.into(),
                };
                Ok((res, lease))
            }
            Err(err) => {
                if let Some(sid) = resume {
                    router.sessions.remove(sid);
                }
                router.early.clear();
                // A timed-out create might still finish inside the adapter.
                // Retire this engine rather than accumulating unowned sessions.
                self.accepting.store(false, Ordering::SeqCst);
                Err(err)
            }
        }
    }

    async fn release(&self, sid: &str) {
        let _guard = self.lifecycle.lock().await;
        if let Some(hub) = self.router.lock().unwrap().sessions.remove(sid) {
            for (_, answer) in hub.pending_permissions.lock().unwrap().drain() {
                answer.cancel();
            }
        }
        if self.alive.load(Ordering::SeqCst) {
            self.client
                .notify("session/cancel", serde_json::json!({ "sessionId": sid }));
            if let Err(err) = self
                .client
                .call_within(
                    "session/close",
                    serde_json::json!({ "sessionId": sid }),
                    Duration::from_secs(10),
                )
                .await
            {
                self.accepting.store(false, Ordering::SeqCst);
                eprintln!("[zero-code-rust] closing ACP session {sid}: {err}");
            }
        }
        *self.last_used.lock().unwrap() = Instant::now();
        if self.router.lock().unwrap().sessions.is_empty() {
            self.accepting.store(false, Ordering::SeqCst);
            self.shutdown().await;
        }
    }

    async fn shutdown(&self) {
        self.alive.store(false, Ordering::SeqCst);
        self.client.shutdown().await;
    }
}

static SHARED_ENGINES: OnceLock<tokio::sync::Mutex<HashMap<String, Arc<SharedEngine>>>> =
    OnceLock::new();
static ENGINES_SHUTTING_DOWN: AtomicBool = AtomicBool::new(false);
static ENGINE_START_LOCKS: OnceLock<
    Mutex<HashMap<String, std::sync::Weak<tokio::sync::Mutex<()>>>>,
> = OnceLock::new();

fn shared_engines() -> &'static tokio::sync::Mutex<HashMap<String, Arc<SharedEngine>>> {
    SHARED_ENGINES.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()))
}

fn startup_lock(key: &str) -> Arc<tokio::sync::Mutex<()>> {
    let mut locks = ENGINE_START_LOCKS
        .get_or_init(|| Mutex::new(HashMap::new()))
        .lock()
        .unwrap();
    locks.retain(|_, lock| lock.strong_count() > 0);
    let lock = locks
        .get(key)
        .and_then(std::sync::Weak::upgrade)
        .unwrap_or_else(|| Arc::new(tokio::sync::Mutex::new(())));
    locks.insert(key.into(), Arc::downgrade(&lock));
    lock
}

fn engine_key(
    provider: &str,
    command: &str,
    args: &[String],
    extra_env: &HashMap<String, String>,
) -> String {
    let mut vars: Vec<_> = extra_env.iter().collect();
    vars.sort_by_key(|(key, _)| *key);
    // Only the digest enters the pool key; credentials never appear in logs.
    format!(
        "{:x}",
        Sha256::digest(serde_json::to_vec(&(provider, command, args, vars)).unwrap())
    )
}

async fn shared_engine(
    key: String,
    command: &str,
    args: &[String],
    cwd: &str,
    extra_env: &HashMap<String, String>,
) -> Result<Arc<SharedEngine>, String> {
    let start_lock = startup_lock(&format!("engine:{key}"));
    let _starting = start_lock.lock().await;
    if ENGINES_SHUTTING_DOWN.load(Ordering::SeqCst) {
        return Err("Server is shutting down".into());
    }
    if let Some(engine) = shared_engines().lock().await.get(&key) {
        if engine.alive.load(Ordering::SeqCst) && engine.accepting.load(Ordering::SeqCst) {
            *engine.last_used.lock().unwrap() = Instant::now();
            return Ok(engine.clone());
        }
    }
    let router = Arc::new(Mutex::new(EngineRouter::default()));
    let alive = Arc::new(AtomicBool::new(true));
    let updates = router.clone();
    let permissions = router.clone();
    let exit = router.clone();
    let exited = alive.clone();
    let client = acp_sdk::spawn(
        command,
        args,
        cwd,
        extra_env,
        acp_sdk::Hooks {
            on_notification: move |method: String, params: serde_json::Value| {
                if method == "session/update" {
                    updates.lock().unwrap().update(&params);
                }
            },
            on_permission: move |params: serde_json::Value,
                                 responder: agent_client_protocol::v1::Responder<
                serde_json::Value,
            >| {
                permissions
                    .lock()
                    .unwrap()
                    .permission(&params, PendingPermission::sdk(responder));
            },
            on_exit: move |message: String| {
                exited.store(false, Ordering::SeqCst);
                exit.lock().unwrap().exited(&message);
            },
        },
    )
    .await?;
    if let Err(err) = client
        .call_within(
            "initialize",
            serde_json::json!({
                "protocolVersion": 1, "clientCapabilities": client_capabilities(),
                "clientInfo": { "name": "zero-code-rust", "version": "0.1.0" },
            }),
            Duration::from_secs(30),
        )
        .await
    {
        client.shutdown().await;
        return Err(format!("The agent did not start: {err}"));
    }
    let engine = Arc::new(SharedEngine {
        client,
        router,
        alive,
        accepting: AtomicBool::new(true),
        lifecycle: tokio::sync::Mutex::new(()),
        last_used: Mutex::new(Instant::now()),
    });
    let old = {
        let mut engines = shared_engines().lock().await;
        if ENGINES_SHUTTING_DOWN.load(Ordering::SeqCst) {
            drop(engines);
            engine.shutdown().await;
            return Err("Server is shutting down".into());
        }
        engines.insert(key, engine.clone())
    };
    if let Some(old) = old {
        // Retired engines with live chats shut down when their last lease closes.
        if old.router.lock().unwrap().sessions.is_empty() {
            old.shutdown().await;
        }
    }
    Ok(engine)
}

/// Forward one `session/request_permission` to the browser and remember how to
/// answer it until the browser replies (or the request expires).
fn announce_permission(
    hub: &SessionHub,
    request_id: String,
    params: &serde_json::Value,
    answer: PendingPermission,
) {
    let tool_call = params.get("toolCall");
    let title = tool_call
        .and_then(|t| t.get("title"))
        .and_then(|v| v.as_str())
        .unwrap_or("The agent asks for permission")
        .to_string();
    let tool_call_id = tool_call
        .and_then(|t| t.get("toolCallId"))
        .and_then(|v| v.as_str())
        .map(str::to_string);
    let options = params
        .get("options")
        .and_then(|o| o.as_array())
        .cloned()
        .unwrap_or_default();

    let payload = serde_json::json!({
        "type": "permission_request",
        "requestId": request_id,
        "title": title,
        "toolCallId": tool_call_id,
        "options": options,
    });
    hub.pending_permissions.lock().unwrap().insert(
        request_id.clone(),
        PendingPermissionRequest {
            answer,
            payload: payload.clone(),
        },
    );
    hub.broadcast(&payload);

    let pending = hub.pending_permissions.clone();
    tokio::spawn(async move {
        // Nobody answered: cancel rather than block the agent's turn forever.
        tokio::time::sleep(Duration::from_secs(600)).await;
        if let Some(entry) = pending.lock().unwrap().remove(&request_id) {
            entry.cancel();
        }
    });
}

/// The title stored for a prompt: one line, at most 80 characters. Mirrors what
/// `add_chat_message` writes, so the thread and the sidebar agree.
fn conversation_title(text: &str) -> String {
    text.replace('\n', " ")
        .replace('\r', " ")
        .chars()
        .take(80)
        .collect()
}

/// Name the thread before its first turn finishes.
///
/// `codex-acp` otherwise asks a model it pins (`gpt-5.6-luna`) for a title: a
/// second model call nobody asked for, and one that fails on hosts where that
/// model is not provisioned. An explicit `_session/rename` flips the adapter's
/// title source to "explicit", which skips that generation; the same text is
/// what SQLite already stores for the sidebar.
async fn name_conversation(client: &acp_sdk::SdkClient, session_id: &str, text: &str) {
    let title = conversation_title(text);
    if title.trim().is_empty() {
        return;
    }
    if let Err(err) = client
        .call_within(
            "_session/rename",
            serde_json::json!({ "sessionId": session_id, "title": title }),
            Duration::from_secs(5),
        )
        .await
    {
        // A rejected rename is not fatal (the adapter then titles the thread
        // itself, with a model call of its own), but it is worth a line.
        eprintln!("[zero-code-rust] naming session {session_id} failed: {err}");
    }
}

impl ManagedAcpSession {
    async fn client(&self) -> Result<acp_sdk::SdkClient, String> {
        self.transport
            .lock()
            .await
            .as_ref()
            .map(|transport| transport.client.clone())
            .ok_or_else(|| "ACP transport is not available".to_string())
    }

    fn session_hub(self: &Arc<Self>) -> SessionHub {
        SessionHub {
            owner: Arc::new(Mutex::new(Arc::downgrade(self))),
            last_activity: self.last_activity.clone(),
            subscribers: self.subscribers.clone(),
            all_updates: self.all_updates.clone(),
            replayed: Arc::new(Mutex::new(Vec::new())),
            replaying: Arc::new(AtomicBool::new(true)),
            alive: self.alive.clone(),
            pending_permissions: self.pending_permissions.clone(),
        }
    }

    /// Codex caches the session base prompt in the app-server process. Move
    /// the same persisted thread to a process configured for the new model so
    /// its actual system prompt is replaced instead of layered behind a switch
    /// marker.
    async fn materialize_model_prompt(self: &Arc<Self>, model: &str) -> Result<(), String> {
        let reload = self.reload.clone();
        let Some(provider) = reload.provider else {
            return Ok(());
        };
        // AGY owns its system prompt and model switching inside the ACP
        // session. Codex's cached base prompt is the only one that must move
        // across app-server processes.
        if self.provider != "codex" || provider.instructions_for_model(model).is_none() {
            return Ok(());
        }
        let mut transport = self.transport.lock().await;
        if self.materialized_model.lock().unwrap().as_deref() == Some(model) {
            return Ok(());
        }

        let (_, _, mut extra_env) = resolve_provider_command(&self.provider);
        extra_env.extend(provider.engine_env(&reload.data_dir, &self.provider, Some(model))?);
        let key = format!(
            "{}:{:x}",
            engine_key(&self.provider, &reload.command, &reload.args, &extra_env),
            Sha256::digest(serde_json::to_vec(&Some(&provider)).unwrap())
        );
        let engine =
            shared_engine(key, &reload.command, &reload.args, &reload.cwd, &extra_env).await?;
        let hub = self.session_hub();

        if let Some(old) = transport.take() {
            stop_session(old.lease).await;
        }
        let opened = engine
            .open(
                &hub,
                Some(&self.session_id),
                &reload.cwd,
                reload.mcp_servers,
            )
            .await;
        hub.replaying.store(false, Ordering::SeqCst);
        let (res, lease) = opened?;
        let client = lease.engine.client.clone();
        if let Err(error) = client
            .call_within(
                "session/set_config_option",
                serde_json::json!({
                    "sessionId": self.session_id,
                    "configId": "model",
                    "value": model,
                }),
                Duration::from_secs(20),
            )
            .await
        {
            stop_session(lease).await;
            return Err(format!("Could not activate model {model}: {error}"));
        }
        let options = normalize_config_options(res.get("configOptions"));
        let models = normalize_models(res.get("models"));
        if !options.is_empty() {
            *self.config_options.lock().unwrap() = options;
        }
        if !models.is_empty() {
            *self.models.lock().unwrap() = models;
        }
        *self.materialized_model.lock().unwrap() = Some(model.to_string());
        *transport = Some(SessionTransport { client, lease });
        Ok(())
    }

    /// ACP may finish a prompt while background tasks keep sending updates.
    /// Persist those updates too, batching streamed chunks into one snapshot.
    fn schedule_background_flush(self: &Arc<Self>) {
        if *self.status.lock().unwrap() != "idle" {
            return;
        }
        self.background_dirty.store(true, Ordering::SeqCst);
        if self.background_flush_scheduled.swap(true, Ordering::SeqCst) {
            return;
        }
        let session = Arc::downgrade(self);
        tokio::spawn(async move {
            tokio::time::sleep(Duration::from_secs(1)).await;
            if let Some(session) = session.upgrade() {
                session
                    .background_flush_scheduled
                    .store(false, Ordering::SeqCst);
                if session.alive.load(Ordering::SeqCst) && *session.status.lock().unwrap() == "idle"
                {
                    session.flush_background();
                }
            }
        });
    }

    fn flush_background(&self) {
        if self.background_dirty.swap(false, Ordering::SeqCst) {
            self.flush_turn(false);
        }
    }

    fn has_pending_tools(&self) -> bool {
        let start = *self.turn_start.lock().unwrap();
        let updates = self.all_updates.lock().unwrap();
        let mut tools = HashMap::new();
        for update in updates.iter().skip(start) {
            if matches!(
                update["sessionUpdate"].as_str(),
                Some("tool_call" | "tool_call_update")
            ) {
                if let (Some(id), Some(status)) =
                    (update["toolCallId"].as_str(), update["status"].as_str())
                {
                    tools.insert(id, status);
                }
            }
        }
        tools
            .values()
            .any(|status| matches!(*status, "pending" | "in_progress"))
    }

    fn broadcast(&self, payload: &serde_json::Value) {
        let s = payload.to_string();
        let mut subs = self.subscribers.lock().unwrap();
        subs.retain(|(_, tx)| tx.send(s.clone()).is_ok());
    }

    fn attach(&self, conn_id: u64, tx: mpsc::UnboundedSender<String>) {
        *self.idle_since.lock().unwrap() = None;
        {
            let mut subs = self.subscribers.lock().unwrap();
            subs.retain(|(id, _)| *id != conn_id);
            subs.push((conn_id, tx.clone()));
        }
        let _ = tx.send(
            serde_json::json!({
                "type": "status",
                "status": "ready",
                "provider": self.provider,
                "sessionId": self.session_id,
            })
            .to_string(),
        );
        let cfg = self.advertised_config();
        let mdls = self.models.lock().unwrap().clone();
        if !cfg.is_empty() || !mdls.is_empty() {
            let _ = tx.send(
                serde_json::json!({
                    "type": "config",
                    "configOptions": cfg,
                    "models": mdls,
                })
                .to_string(),
            );
        }
        let st = self.status.lock().unwrap().clone();
        // Replaying every historical update is what turned a reopened thread
        // into a socket storm. Idle threads already live in SQLite, so only a
        // turn that is still running needs its partial progress replayed.
        let has_stored_history = !self.store.get_chat_messages(&self.session_id).is_empty();
        if st == "running" || !has_stored_history {
            let start = if has_stored_history {
                *self.turn_start.lock().unwrap()
            } else {
                0
            };
            let updates = self.all_updates.lock().unwrap()[start..].to_vec();
            for u in updates {
                let _ = tx.send(
                    serde_json::json!({
                        "type": "update",
                        "update": u,
                    })
                    .to_string(),
                );
            }
        }
        // Permissions are requests, not session/update events. Replay only
        // unanswered requests so a reload cannot hide a blocked tool call.
        for request in self.pending_permissions.lock().unwrap().values() {
            let _ = tx.send(request.payload.to_string());
        }
        if st == "running" {
            let _ =
                tx.send(serde_json::json!({ "type": "status", "status": "running" }).to_string());
        } else {
            let sr = self
                .last_stop_reason
                .lock()
                .unwrap()
                .clone()
                .unwrap_or_else(|| "resumed".to_string());
            let _ = tx.send(serde_json::json!({ "type": "done", "stopReason": sr }).to_string());
            let _ = tx.send(serde_json::json!({ "type": "status", "status": "idle" }).to_string());
        }
    }

    fn detach(&self, conn_id: u64) {
        let mut subs = self.subscribers.lock().unwrap();
        subs.retain(|(id, _)| *id != conn_id);
        if subs.is_empty() {
            *self.idle_since.lock().unwrap() = Some(std::time::Instant::now());
        }
    }

    /// The options the adapter advertises, with the values this thread actually
    /// chose applied on top. Adapters routinely report their own default here,
    /// so merging is what keeps a reopened thread on the model it was running.
    fn advertised_config(&self) -> Vec<serde_json::Value> {
        let mut options = self.config_options.lock().unwrap().clone();
        let requested = self.config_map.lock().unwrap().clone();
        for option in options.iter_mut() {
            let Some(id) = option.get("id").and_then(|v| v.as_str()) else {
                continue;
            };
            if let Some(value) = requested.get(id) {
                option["currentValue"] = value.clone();
            }
        }
        options
    }

    /// Push a saved selection into the live process, so reattaching a thread
    /// restores its model/thinking instead of inheriting whatever the process
    /// happens to have.
    async fn apply_config(&self, config: &serde_json::Map<String, serde_json::Value>) {
        let client = match self.client().await {
            Ok(client) => client,
            Err(error) => {
                eprintln!("[zero-code-rust] cannot apply config: {error}");
                return;
            }
        };
        let mut keys: Vec<&String> = config.keys().collect();
        // Set model first so adapter can update dependent options like thought_level/reasoning_effort
        keys.sort_by(|a, b| {
            if a.as_str() == "model" {
                std::cmp::Ordering::Less
            } else if b.as_str() == "model" {
                std::cmp::Ordering::Greater
            } else {
                a.cmp(b)
            }
        });

        for config_id in keys {
            if config_id.starts_with("__") {
                continue;
            }
            let Some(value) = config.get(config_id) else {
                continue;
            };
            let Some(value_str) = value.as_str() else {
                continue;
            };

            // Map reasoning_effort <-> thought_level based on provider
            let actual_id = if self.provider == "agy" && config_id == "reasoning_effort" {
                "thought_level"
            } else if self.provider == "codex" && config_id == "thought_level" {
                "reasoning_effort"
            } else {
                config_id.as_str()
            };

            // Re-check advertised options dynamically because setting model can reveal thought_level
            let is_advertised = {
                let current_opts = self.config_options.lock().unwrap();
                current_opts.is_empty()
                    || current_opts
                        .iter()
                        .any(|option| option.get("id").and_then(|v| v.as_str()) == Some(actual_id))
            };
            if !is_advertised {
                continue;
            }

            // AGY names one model per level; the level then goes to
            // `thought_level`. A saved config from before that split still
            // carries the Paws id, so fold it here as well.
            let split = if self.provider == "agy" && actual_id == "model" {
                agy_model_split(value_str)
            } else {
                None
            };
            let model_value = split.map(|(id, _)| id).unwrap_or(value_str);

            // `config_map` only ever records a value after the adapter accepted
            // it, so an unchanged value is already live in the process.
            let applied = self
                .config_map
                .lock()
                .unwrap()
                .get(actual_id)
                .and_then(|v| v.as_str())
                == Some(model_value);
            if applied {
                continue;
            }
            match client
                .call_within(
                    "session/set_config_option",
                    serde_json::json!({
                        "sessionId": self.session_id,
                        "configId": actual_id,
                        "value": model_value,
                    }),
                    Duration::from_secs(10),
                )
                .await
            {
                Ok(res) => {
                    let next_options = normalize_config_options(res.get("configOptions"));
                    if !next_options.is_empty() {
                        *self.config_options.lock().unwrap() = next_options;
                    }
                    self.remember_config(actual_id, &serde_json::json!(model_value));
                    if actual_id != config_id {
                        self.remember_config(config_id, value);
                    }
                    // The catalogue level is the reason the id was folded; apply
                    // it unless the caller sends its own thought level.
                    let explicit_level = config.get("thought_level").is_some()
                        || config.get("reasoning_effort").is_some();
                    if let Some((_, level)) = split.filter(|_| !explicit_level) {
                        match client
                            .call_within(
                                "session/set_config_option",
                                serde_json::json!({
                                    "sessionId": self.session_id,
                                    "configId": "thought_level",
                                    "value": level,
                                }),
                                Duration::from_secs(10),
                            )
                            .await
                        {
                            Ok(res) => {
                                let next = normalize_config_options(res.get("configOptions"));
                                if !next.is_empty() {
                                    *self.config_options.lock().unwrap() = next;
                                }
                                self.remember_config(
                                    "thought_level",
                                    &serde_json::json!(level),
                                );
                            }
                            Err(err) => eprintln!(
                                "[zero-code-rust] set_config_option thought_level={level} failed: {err}"
                            ),
                        }
                    }
                }
                Err(err) => {
                    eprintln!(
                        "[zero-code-rust] set_config_option {actual_id}={model_value} failed: {err}"
                    );
                    // An adapter that rejects the id keeps its previous model, so
                    // say it out loud instead of running a model nobody picked.
                    if actual_id == "model" {
                        let hint = if self.provider == "agy" {
                            " Declare it in the AGY admin settings file."
                        } else {
                            ""
                        };
                        self.broadcast(&serde_json::json!({
                            "type": "error",
                            "message": format!(
                                "{model_value} is not available to the {} agent, which kept its previous model.{hint}",
                                self.provider
                            ),
                        }));
                    }
                }
            }
        }
    }

    async fn run_prompt(self: &Arc<Self>, blocks: Vec<serde_json::Value>) {
        let _prompt = self.prompt_lock.lock().await;
        let requested_model = self
            .config_map
            .lock()
            .unwrap()
            .get("model")
            .and_then(serde_json::Value::as_str)
            .map(str::to_string);
        if let Some(model) = requested_model.as_deref() {
            if let Err(error) = self.materialize_model_prompt(model).await {
                self.broadcast(&serde_json::json!({ "type": "error", "message": error }));
                return;
            }
        }
        let client = match self.client().await {
            Ok(client) => client,
            Err(error) => {
                self.broadcast(&serde_json::json!({ "type": "error", "message": error }));
                return;
            }
        };
        // Save any autonomous continuation before assigning the next turn ID.
        self.flush_background();
        *self.turn_id.lock().unwrap() = uuid::Uuid::new_v4().to_string();
        {
            let len = self.all_updates.lock().unwrap().len();
            *self.turn_start.lock().unwrap() = len;
            // Bound memory: a long-lived session must not grow without limit.
            if len > 8000 {
                let mut all = self.all_updates.lock().unwrap();
                let drop = all.len().saturating_sub(4000);
                all.drain(0..drop);
                *self.turn_start.lock().unwrap() = 0;
            }
        }
        *self.status.lock().unwrap() = "running".to_string();
        self.store
            .update_conversation_status(&self.session_id, "running");
        self.broadcast(&serde_json::json!({ "type": "status", "status": "running" }));
        let res = client
            .call_within(
                "session/prompt",
                serde_json::json!({
                    "sessionId": self.session_id,
                    "prompt": blocks,
                }),
                Duration::from_secs(60 * 60),
            )
            .await;
        match res {
            Ok(p_res) => {
                let sr = p_res
                    .get("stopReason")
                    .and_then(|s| s.as_str())
                    .unwrap_or("end_turn")
                    .to_string();
                *self.last_stop_reason.lock().unwrap() = Some(sr.clone());
                *self.status.lock().unwrap() = "idle".to_string();
                self.flush_turn(sr == "cancelled");
                self.store
                    .update_conversation_status(&self.session_id, "idle");
                self.broadcast(&serde_json::json!({ "type": "done", "stopReason": sr }));
            }
            Err(err) => {
                *self.status.lock().unwrap() = "idle".to_string();
                self.flush_turn(true);
                self.store
                    .update_conversation_status(&self.session_id, "idle");
                self.broadcast(&serde_json::json!({ "type": "error", "message": err }));
            }
        }
        self.broadcast(&serde_json::json!({ "type": "status", "status": "idle" }));
    }

    /// Record one config selection and mirror the whole map into SQLite, so a
    /// reopened thread comes back with the same model and thinking level.
    fn remember_config(&self, config_id: &str, value: &serde_json::Value) {
        let (model, thinking, config_json) = {
            let mut map = self.config_map.lock().unwrap();
            map.insert(config_id.to_string(), value.clone());
            let model = map
                .get("model")
                .or_else(|| map.get("model_id"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            let thinking = map
                .get("reasoning_effort")
                .or_else(|| map.get("thinking"))
                .or_else(|| map.get("thought_level"))
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            (
                model,
                thinking,
                serde_json::Value::Object(map.clone()).to_string(),
            )
        };
        self.store.update_conversation_config(
            &self.session_id,
            model.as_deref(),
            thinking.as_deref(),
            Some(&config_json),
            None,
            None,
        );
    }

    /// Write the turn that just finished into SQLite as whole messages.
    ///
    /// Streaming chunks are merged per kind, tool calls keep their final
    /// merged update as metadata, so a reload renders the same transcript
    /// without replaying thousands of WebSocket frames.
    fn flush_turn(&self, interrupted: bool) {
        let start = *self.turn_start.lock().unwrap();
        let updates: Vec<serde_json::Value> = {
            let all = self.all_updates.lock().unwrap();
            if start >= all.len() {
                return;
            }
            all[start..].to_vec()
        };

        for (index, (kind, text, meta)) in turn_rows(&updates).iter().enumerate() {
            let id = format!("m{}-{}-{}", self.turn_id.lock().unwrap(), index, kind);
            let meta = if interrupted && kind == "tool" {
                meta.as_deref()
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
                    .map(|mut tool| {
                        if matches!(
                            tool.get("status").and_then(|v| v.as_str()),
                            None | Some("pending" | "in_progress")
                        ) {
                            tool["status"] = serde_json::json!("failed");
                        }
                        tool.to_string()
                    })
            } else {
                meta.clone()
            };
            self.store
                .add_chat_message(&id, &self.session_id, kind, text, meta.as_deref());
        }
    }

    async fn close_session(&self) {
        self.flush_background();
        self.alive.store(false, Ordering::SeqCst);
        if let Some(transport) = self.transport.lock().await.take() {
            stop_session(transport.lease).await;
        }
    }

    fn expired(&self, now: Instant) -> bool {
        if !self.alive.load(Ordering::SeqCst) {
            return true;
        }
        if !self.subscribers.lock().unwrap().is_empty() {
            return false;
        }
        let limit = if *self.status.lock().unwrap() == "running" || self.has_pending_tools() {
            idle_grace().saturating_mul(10)
        } else {
            idle_grace()
        };
        self.idle_since.lock().unwrap().is_some_and(|since| {
            let last_activity = *self.last_activity.lock().unwrap();
            now.duration_since(since.max(last_activity)) >= limit
        })
    }
}

static MANAGED_SESSIONS: OnceLock<Mutex<HashMap<String, Arc<ManagedAcpSession>>>> = OnceLock::new();
static NEXT_CONN_ID: AtomicU64 = AtomicU64::new(1);
static NEXT_PERMISSION_ID: AtomicU64 = AtomicU64::new(1);
static AGENT_OPEN_RESERVATIONS: AtomicUsize = AtomicUsize::new(0);

struct AgentOpenLease {
    reserved: bool,
}

impl Drop for AgentOpenLease {
    fn drop(&mut self) {
        if self.reserved {
            AGENT_OPEN_RESERVATIONS.fetch_sub(1, Ordering::SeqCst);
        }
    }
}

fn managed_sessions() -> &'static Mutex<HashMap<String, Arc<ManagedAcpSession>>> {
    MANAGED_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

fn parse_agent_session_limit(raw: Option<&str>) -> Option<usize> {
    raw.and_then(|value| value.parse::<usize>().ok())
        .filter(|limit| *limit > 0)
}

fn max_agent_sessions() -> Option<usize> {
    parse_agent_session_limit(std::env::var("ZC_MAX_AGENT_SESSIONS").ok().as_deref())
}

/// Reserve a live-agent slot before any adapter or MCP process starts.
///
/// Counting only after `session/new` returns leaves a race where several tabs
/// all pass the capacity check and each starts an expensive process. The RAII
/// lease closes that gap and is held until the session is registered or startup
/// fails. No concurrency cap is applied unless the operator sets
/// `ZC_MAX_AGENT_SESSIONS`; shared engines and the idle reaper bound process
/// lifetime without imposing an arbitrary per-user conversation limit.
fn reserve_agent_slot() -> Result<AgentOpenLease, String> {
    let Some(limit) = max_agent_sessions() else {
        return Ok(AgentOpenLease { reserved: false });
    };
    let active = managed_sessions()
        .lock()
        .unwrap()
        .values()
        .filter(|session| session.alive.load(Ordering::SeqCst))
        .count();
    loop {
        let opening = AGENT_OPEN_RESERVATIONS.load(Ordering::SeqCst);
        if active.saturating_add(opening) >= limit {
            return Err(format!(
                "The server already has {limit} live agent conversations. Open history freely, then finish or close one conversation before sending again."
            ));
        }
        if AGENT_OPEN_RESERVATIONS
            .compare_exchange(opening, opening + 1, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
        {
            return Ok(AgentOpenLease { reserved: true });
        }
    }
}

/// How long a thread may sit with nobody attached before its agent is killed.
/// Every refresh used to leak a `codex-acp` process until the host ran out of
/// memory (and swap), which then made new sessions crawl or hang.
const IDLE_GRACE: Duration = Duration::from_secs(60);

/// A client that sends keepalives but has gone quiet for this long is holding
/// a half-open socket (laptop asleep, network gone); the agent is nobody's
/// any more even though the socket looks attached.
const KEEPALIVE_SILENCE: Duration = Duration::from_secs(90);

fn keepalive_silence() -> Duration {
    std::env::var("ZC_KEEPALIVE_SILENCE_SECS")
        .ok()
        .and_then(|raw| raw.parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(KEEPALIVE_SILENCE)
}

/// The grace period, overridable for tests and for hosts that want a tighter
/// budget. A turn still in flight gets ten times as long to finish.
fn idle_grace() -> Duration {
    std::env::var("ZC_IDLE_GRACE_SECS")
        .ok()
        .and_then(|raw| raw.parse::<u64>().ok())
        .map(Duration::from_secs)
        .unwrap_or(IDLE_GRACE)
}

/// Stop every agent process the server still owns.
///
/// A `systemctl restart` briefly runs without our cleanup, which left the
/// adapters behind; the supervisor stops them here before the process exits.
pub async fn shutdown_all_sessions() {
    ENGINES_SHUTTING_DOWN.store(true, Ordering::SeqCst);
    let engines: Vec<_> = shared_engines()
        .lock()
        .await
        .drain()
        .map(|(_, engine)| engine)
        .collect();
    futures_util::future::join_all(engines.iter().map(|engine| engine.shutdown())).await;
    let sessions: Vec<Arc<ManagedAcpSession>> = managed_sessions()
        .lock()
        .unwrap()
        .drain()
        .map(|(_, session)| session)
        .collect();
    futures_util::future::join_all(sessions.iter().map(|session| session.close_session())).await;
}

/// Kill agents nobody is attached to any more, plus sessions whose process
/// already died. Called on a timer from `main`.
pub fn reap_idle_sessions() {
    let now = std::time::Instant::now();
    let mut stale: Vec<(String, Arc<ManagedAcpSession>)> = Vec::new();
    {
        let sessions = managed_sessions().lock().unwrap();
        for (sid, sess) in sessions.iter() {
            // Drop a connection whose client stopped answering, so the grace
            // period below can reap it instead of waiting for a TCP timeout.
            if sess.saw_ping.load(Ordering::SeqCst)
                && now.duration_since(*sess.last_seen.lock().unwrap()) >= keepalive_silence()
            {
                let mut subs = sess.subscribers.lock().unwrap();
                if !subs.is_empty() {
                    subs.clear();
                    *sess.idle_since.lock().unwrap() = Some(now);
                }
            }
            if sess.expired(now) {
                stale.push((sid.clone(), sess.clone()));
            }
        }
    }
    for (sid, sess) in stale {
        tokio::spawn(async move {
            let lock = startup_lock(&format!("session:{sid}"));
            let _guard = lock.lock().await;
            // Reattachment may have happened since the sweep selected it.
            let removed = {
                let mut sessions = managed_sessions().lock().unwrap();
                if sessions
                    .get(&sid)
                    .is_some_and(|current| Arc::ptr_eq(current, &sess))
                    && sess.expired(Instant::now())
                {
                    sessions.remove(&sid);
                    true
                } else {
                    false
                }
            };
            if removed {
                sess.close_session().await;
            }
        });
    }
    tokio::spawn(async {
        let stale = {
            let mut engines = shared_engines().lock().await;
            let keys: Vec<_> = engines
                .iter()
                .filter_map(|(key, engine)| {
                    let _lifecycle = engine.lifecycle.try_lock().ok()?;
                    let router = engine.router.lock().unwrap();
                    let empty = router.sessions.is_empty() && !router.creating;
                    if empty
                        && (!engine.alive.load(Ordering::SeqCst)
                            || engine.last_used.lock().unwrap().elapsed() >= idle_grace())
                    {
                        engine.accepting.store(false, Ordering::SeqCst);
                        Some(key.clone())
                    } else {
                        None
                    }
                })
                .collect();
            let mut stale = Vec::new();
            for key in keys {
                if let Some(engine) = engines.remove(&key) {
                    stale.push(engine);
                }
            }
            stale
        };
        futures_util::future::join_all(stale.iter().map(|engine| engine.shutdown())).await;
    });
}

async fn handle_agent_socket(socket: WebSocket, state: Arc<AppState>) {
    let conn_id = NEXT_CONN_ID.fetch_add(1, Ordering::SeqCst);
    let (mut ws_sender, mut ws_receiver) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();

    let writer_task = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if ws_sender.send(Message::Text(msg.into())).await.is_err() {
                break;
            }
        }
    });

    let mut current_session: Option<Arc<ManagedAcpSession>> = None;

    while let Some(Ok(frame)) = ws_receiver.next().await {
        let raw = match frame {
            Message::Text(raw) => raw,
            Message::Close(_) => break,
            // Axum replies to protocol pings automatically. A control frame
            // must not detach the chat or stop its background updates.
            Message::Ping(_) | Message::Pong(_) => {
                if let Some(ref sess) = current_session {
                    *sess.last_seen.lock().unwrap() = Instant::now();
                }
                continue;
            }
            _ => continue,
        };
        let Ok(mut msg) = serde_json::from_str::<serde_json::Value>(&raw) else {
            let _ = tx.send(
                serde_json::json!({ "type": "error", "message": "Invalid JSON message" })
                    .to_string(),
            );
            continue;
        };

        // Restore app-owned connection selection even for clients that only send a thread id.
        if msg["type"] == "resume" {
            if let Some(saved) = msg
                .get("sessionId")
                .and_then(|v| v.as_str())
                .and_then(|id| state.store.get_conversation(id))
            {
                let mut config = saved
                    .config
                    .as_deref()
                    .and_then(|raw| serde_json::from_str::<serde_json::Value>(raw).ok())
                    .and_then(|v| v.as_object().cloned())
                    .unwrap_or_default();
                if let Some(incoming) = msg.get("config").and_then(|v| v.as_object()) {
                    config.extend(incoming.clone());
                }
                msg["config"] = serde_json::Value::Object(config);
            }
        }
        let msg_type = msg.get("type").and_then(|v| v.as_str()).unwrap_or("");
        if let Some(ref sess) = current_session {
            *sess.last_seen.lock().unwrap() = std::time::Instant::now();
            if msg_type == "ping" {
                sess.saw_ping.store(true, Ordering::SeqCst);
            }
        }
        match msg_type {
            "list" => {
                let ws_id = msg
                    .get("workspaceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                if state.workspaces.get(&ws_id).is_some() {
                    // Same source as the REST endpoint: our own store. An
                    // in-memory session that is still streaming is the only
                    // thing that can make a stored row "running".
                    let mut sessions: Vec<serde_json::Value> = state
                        .store
                        .list_conversations_for_workspace(&ws_id)
                        .iter()
                        .map(conversation_summary)
                        .collect();
                    let live: Vec<(String, bool)> = managed_sessions()
                        .lock()
                        .unwrap()
                        .values()
                        .filter(|s| s.workspace_id == ws_id && s.alive.load(Ordering::SeqCst))
                        .map(|s| (s.session_id.clone(), *s.status.lock().unwrap() == "running"))
                        .collect();
                    for (session_id, running) in live {
                        if let Some(found) = sessions
                            .iter_mut()
                            .find(|item| item["sessionId"].as_str() == Some(session_id.as_str()))
                        {
                            found["running"] = serde_json::Value::Bool(running);
                            found["status"] = serde_json::Value::String(
                                if running { "running" } else { "idle" }.to_string(),
                            );
                        }
                    }
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "sessions",
                            "workspaceId": ws_id,
                            "sessions": sessions,
                        })
                        .to_string(),
                    );
                }
            }
            "start" | "resume" => {
                if let Some(prev) = current_session.take() {
                    prev.detach(conn_id);
                }

                let provider = msg
                    .get("provider")
                    .and_then(|v| v.as_str())
                    .unwrap_or("codex")
                    .to_string();
                let ws_id = msg
                    .get("workspaceId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string();
                let resume_sid = if msg_type == "resume" {
                    msg.get("sessionId")
                        .and_then(|v| v.as_str())
                        .map(String::from)
                } else {
                    None
                };
                // Two tabs reopening the same saved chat must converge on the
                // same live session rather than loading it twice.
                let resume_lock = resume_sid
                    .as_ref()
                    .map(|sid| startup_lock(&format!("session:{sid}")));
                let _resuming = match &resume_lock {
                    Some(lock) => Some(lock.lock().await),
                    None => None,
                };

                let Some(ws) = state.workspaces.get(&ws_id) else {
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "error",
                            "message": "Pick a workspace before starting the agent."
                        })
                        .to_string(),
                    );
                    continue;
                };

                if provider == "simulate" {
                    let prompt = msg.get("prompt").and_then(|v| v.as_str()).unwrap_or("");
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "status",
                            "status": "ready",
                            "provider": "simulate",
                            "sessionId": "simulated"
                        })
                        .to_string(),
                    );
                    let _ = tx.send(
                        serde_json::json!({ "type": "status", "status": "running", "provider": "simulate" })
                            .to_string(),
                    );
                    let sim_text =
                        format!("[simulated] {}\n\nWorkspace: `{}`", prompt.trim(), ws.path);
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "update",
                            "update": {
                                "sessionUpdate": "agent_message_chunk",
                                "content": { "type": "text", "text": sim_text }
                            }
                        })
                        .to_string(),
                    );
                    let _ = tx.send(
                        serde_json::json!({ "type": "done", "stopReason": "end_turn" }).to_string(),
                    );
                    let _ = tx.send(
                        serde_json::json!({ "type": "status", "status": "idle", "provider": "simulate" })
                            .to_string(),
                    );
                    continue;
                }

                // If resuming an already-active managed session, reattach without spawning a duplicate process
                if let Some(ref sid_to_load) = resume_sid {
                    let existing = managed_sessions().lock().unwrap().get(sid_to_load).cloned();
                    if let Some(sess) = existing {
                        if sess.alive.load(Ordering::SeqCst) {
                            // A reattach must honour the selection the thread
                            // was running, not the adapter's own default.
                            if let Some(cfg) = msg.get("config").and_then(|v| v.as_object()) {
                                sess.apply_config(cfg).await;
                            }
                            sess.attach(conn_id, tx.clone());
                            current_session = Some(sess);
                            continue;
                        } else {
                            managed_sessions().lock().unwrap().remove(sid_to_load);
                            sess.close_session().await;
                        }
                    }
                }

                let _agent_slot = match reserve_agent_slot() {
                    Ok(slot) => slot,
                    Err(message) => {
                        let _ = tx.send(
                            serde_json::json!({ "type": "error", "message": message }).to_string(),
                        );
                        continue;
                    }
                };

                let (cmd_name, args, mut extra_env) = resolve_provider_command(&provider);
                let requested_model = msg
                    .get("config")
                    .and_then(|config| config.get("model").or_else(|| config.get("model_id")))
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_string);
                let llm_provider = msg
                    .get("config")
                    .and_then(|c| c.get("__llm_provider"))
                    .and_then(|v| v.as_str());
                // Threads created before the registry belong to the engine's native home.
                let llm_provider = llm_provider.or_else(|| {
                    if msg_type == "resume" {
                        Some("native")
                    } else {
                        None
                    }
                });
                let selected_provider = match state.providers.resolve(llm_provider) {
                    Ok(p) => p,
                    Err(e) => {
                        let _ =
                            tx.send(serde_json::json!({"type":"error","message":e}).to_string());
                        continue;
                    }
                };
                if let Some(p) = &selected_provider {
                    match p.engine_env(&state.data_dir, &provider, requested_model.as_deref()) {
                        Ok(vars) => extra_env.extend(vars),
                        Err(e) => {
                            let _ = tx
                                .send(serde_json::json!({"type":"error","message":e}).to_string());
                            continue;
                        }
                    }
                }
                let _ = tx.send(
                    serde_json::json!({
                        "type": "status",
                        "status": "spawning",
                        "provider": provider,
                        "detail": format!("{} · {}", ws.name, cmd_name),
                    })
                    .to_string(),
                );

                let cua_mcp = if provider != "agy" {
                    resolve_cua_mcp_server(&state.data_dir, Some(&ws.path)).await
                } else {
                    None
                };
                let mcp_servers = match cua_mcp {
                    Some(spec) => vec![serde_json::to_value(spec).unwrap_or_default()],
                    None => Vec::new(),
                };
                let materialized_model = requested_model
                    .clone()
                    .or_else(|| selected_provider.as_ref().map(|p| p.default_model.clone()));

                let hub = SessionHub::new(conn_id, tx.clone());
                hub.replaying.store(resume_sid.is_some(), Ordering::SeqCst);
                let opened: Result<_, String> = async {
                    let key = format!(
                        "{}:{:x}",
                        engine_key(&provider, &cmd_name, &args, &extra_env),
                        Sha256::digest(serde_json::to_vec(&selected_provider).unwrap())
                    );
                    let engine = shared_engine(key, &cmd_name, &args, &ws.path, &extra_env).await?;
                    engine
                        .open(&hub, resume_sid.as_deref(), &ws.path, mcp_servers.clone())
                        .await
                }
                .await;
                hub.replaying.store(false, Ordering::SeqCst);
                let (res, lease) = match opened {
                    Ok(opened) => opened,
                    Err(message) => {
                        let _ = tx.send(
                            serde_json::json!({ "type": "error", "message": message }).to_string(),
                        );
                        continue;
                    }
                };
                let SessionHub {
                    owner,
                    last_activity,
                    subscribers,
                    all_updates,
                    replayed,
                    alive: alive_flag,
                    pending_permissions,
                    ..
                } = hub;
                {
                    let sid = resume_sid.clone().unwrap_or_else(|| {
                        res.get("sessionId")
                            .and_then(|s| s.as_str())
                            .unwrap_or("session-1")
                            .to_string()
                    });

                    // A thread whose first turn never finished has no rows
                    // in SQLite, so its replayed updates are all we have.
                    if resume_sid.is_some() && state.store.get_chat_messages(&sid).is_empty() {
                        let buffered = replayed.lock().unwrap().clone();
                        if !buffered.is_empty() {
                            *all_updates.lock().unwrap() = buffered;
                        }
                    }

                    let config_options = normalize_config_options(res.get("configOptions"));
                    let models = normalize_models(res.get("models"));

                    let mut initial_cfg = msg
                        .get("config")
                        .and_then(|v| v.as_object())
                        .cloned()
                        .unwrap_or_default();
                    initial_cfg.insert(
                        "__llm_provider".into(),
                        serde_json::json!(selected_provider
                            .as_ref()
                            .map(|p| p.id.as_str())
                            .unwrap_or("native")),
                    );
                    let internal_cfg = initial_cfg
                        .iter()
                        .filter(|(k, _)| k.starts_with("__"))
                        .map(|(k, v)| (k.clone(), v.clone()))
                        .collect();
                    let initial_cfg = Some(initial_cfg);
                    let initial_model = initial_cfg
                        .as_ref()
                        .and_then(|c| c.get("model").or_else(|| c.get("model_id")))
                        .and_then(|v| v.as_str());
                    let initial_thinking = initial_cfg
                        .as_ref()
                        .and_then(|c| {
                            c.get("reasoning_effort")
                                .or_else(|| c.get("thinking"))
                                .or_else(|| c.get("thought_level"))
                        })
                        .and_then(|v| v.as_str());
                    let initial_cfg_json = initial_cfg
                        .as_ref()
                        .map(|c| serde_json::Value::Object(c.clone()).to_string());
                    let cfg_opts_json = serde_json::to_string(&config_options).ok();
                    let models_json = serde_json::to_string(&models).ok();

                    state.store.upsert_conversation(
                        &sid,
                        &ws_id,
                        "",
                        &provider,
                        initial_model,
                        initial_thinking,
                        initial_cfg_json.as_deref(),
                        cfg_opts_json.as_deref(),
                        models_json.as_deref(),
                        "idle",
                    );

                    let client = lease.engine.client.clone();
                    let managed = Arc::new(ManagedAcpSession {
                        session_id: sid.clone(),
                        workspace_id: ws_id,
                        provider: provider.clone(),
                        transport: tokio::sync::Mutex::new(Some(SessionTransport {
                            client,
                            lease,
                        })),
                        prompt_lock: tokio::sync::Mutex::new(()),
                        reload: SessionReloadContext {
                            data_dir: state.data_dir.clone(),
                            provider: selected_provider.clone(),
                            command: cmd_name.clone(),
                            args: args.clone(),
                            cwd: ws.path.clone(),
                            mcp_servers,
                        },
                        materialized_model: Mutex::new(materialized_model),
                        subscribers,
                        all_updates,
                        config_options: Mutex::new(config_options.clone()),
                        models: Mutex::new(models.clone()),
                        status: Mutex::new("idle".to_string()),
                        last_stop_reason: Mutex::new(if resume_sid.is_some() {
                            Some("resumed".to_string())
                        } else {
                            None
                        }),
                        alive: alive_flag,
                        store: state.store.clone(),
                        // Start empty: this map records the values the
                        // adapter has *accepted*. Seeding it with the
                        // caller's selection made `apply_config` treat
                        // every value as live and skip `set_config_option`,
                        // so a fresh session silently ran on the agent's
                        // own default model.
                        config_map: Mutex::new(internal_cfg),
                        turn_start: Mutex::new(0),
                        turn_id: Mutex::new(uuid::Uuid::new_v4().to_string()),
                        background_flush_scheduled: AtomicBool::new(false),
                        background_dirty: AtomicBool::new(false),
                        last_activity,
                        idle_since: Mutex::new(None),
                        last_seen: Mutex::new(std::time::Instant::now()),
                        saw_ping: AtomicBool::new(false),
                        pending_permissions,
                    });
                    *owner.lock().unwrap() = Arc::downgrade(&managed);

                    managed_sessions()
                        .lock()
                        .unwrap()
                        .insert(sid.clone(), managed.clone());

                    managed.broadcast(&serde_json::json!({
                        "type": "status",
                        "status": "ready",
                        "provider": provider,
                        "sessionId": sid,
                    }));

                    // Apply the caller's saved selection before advertising
                    // anything: a reopened thread must keep the model and
                    // thinking level it was running, not the adapter default.
                    if let Some(cfg_obj) = msg.get("config").and_then(|v| v.as_object()) {
                        managed.apply_config(cfg_obj).await;
                    }

                    let advertised = managed.advertised_config();
                    if !advertised.is_empty() || !models.is_empty() {
                        managed.broadcast(&serde_json::json!({
                            "type": "config",
                            "configOptions": advertised,
                            "models": models,
                        }));
                    }

                    if msg_type == "start" {
                        let text = msg.get("prompt").and_then(|v| v.as_str()).unwrap_or("");
                        if !text.is_empty() {
                            if managed.provider == "codex"
                                && state.store.conversation_is_unnamed(&managed.session_id)
                            {
                                if let Ok(client) = managed.client().await {
                                    name_conversation(&client, &managed.session_id, text).await;
                                }
                            }
                            let msg_id = format!(
                                "user-{}",
                                std::time::SystemTime::now()
                                    .duration_since(std::time::UNIX_EPOCH)
                                    .unwrap()
                                    .as_nanos()
                            );
                            state.store.add_chat_message(
                                &msg_id,
                                &managed.session_id,
                                "user",
                                text,
                                None,
                            );
                        }
                        let blocks = build_prompt_blocks(&msg, "prompt");
                        let has_prompt = msg
                            .get("prompt")
                            .and_then(|v| v.as_str())
                            .map(|s| !s.trim().is_empty())
                            .unwrap_or(false)
                            || msg
                                .get("attachments")
                                .and_then(|v| v.as_array())
                                .map(|a| !a.is_empty())
                                .unwrap_or(false);
                        if has_prompt {
                            let sess_turn = managed.clone();
                            tokio::spawn(async move {
                                sess_turn.run_prompt(blocks).await;
                            });
                        } else {
                            managed.broadcast(
                                &serde_json::json!({ "type": "status", "status": "idle" }),
                            );
                        }
                    } else {
                        managed.broadcast(
                            &serde_json::json!({ "type": "done", "stopReason": "resumed" }),
                        );
                        managed
                            .broadcast(&serde_json::json!({ "type": "status", "status": "idle" }));
                    }

                    current_session = Some(managed);
                }
            }
            "message" => {
                if let Some(ref sess) = current_session {
                    let text = msg.get("text").and_then(|v| v.as_str()).unwrap_or("");
                    if !text.is_empty() {
                        if sess.provider == "codex"
                            && state.store.conversation_is_unnamed(&sess.session_id)
                        {
                            if let Ok(client) = sess.client().await {
                                name_conversation(&client, &sess.session_id, text).await;
                            }
                        }
                        let msg_id = format!(
                            "user-{}",
                            std::time::SystemTime::now()
                                .duration_since(std::time::UNIX_EPOCH)
                                .unwrap()
                                .as_nanos()
                        );
                        state
                            .store
                            .add_chat_message(&msg_id, &sess.session_id, "user", text, None);
                    }
                    let blocks = build_prompt_blocks(&msg, "text");
                    let sess_turn = sess.clone();
                    tokio::spawn(async move {
                        sess_turn.run_prompt(blocks).await;
                    });
                } else {
                    let _ = tx.send(
                        serde_json::json!({
                            "type": "error",
                            "message": "Start the agent before sending follow-up messages."
                        })
                        .to_string(),
                    );
                }
            }
            "steer" => {
                if let Some(ref sess) = current_session {
                    let blocks = build_prompt_blocks(&msg, "text");
                    let sess_steer = sess.clone();
                    tokio::spawn(async move {
                        let steer_res = match sess_steer.client().await {
                            Ok(client) => client
                            .call(
                                "_session/steering",
                                serde_json::json!({
                                    "sessionId": sess_steer.session_id,
                                    "prompt": blocks,
                                    "_meta": { "steering": { "idleBehavior": "promptRequired" } }
                                }),
                            )
                            .await,
                            Err(error) => Err(error),
                        };
                        let accepted = steer_res
                            .ok()
                            .and_then(|r| {
                                r.get("outcome").and_then(|o| o.as_str()).map(String::from)
                            })
                            .as_deref()
                            == Some("accepted");
                        if !accepted {
                            sess_steer.run_prompt(blocks).await;
                        }
                    });
                }
            }
            "config" | "set_config" => {
                if let Some(ref sess) = current_session {
                    let config_id = msg
                        .get("configId")
                        .and_then(|v| v.as_str())
                        .unwrap_or("")
                        .to_string();
                    let value = msg.get("value").cloned().unwrap_or(serde_json::Value::Null);
                    if !config_id.is_empty() && !config_id.starts_with("__") && !value.is_null() {
                        // AGY names one model per level; Codex takes the id as is.
                        let split = match value.as_str() {
                            Some(model) if sess.provider == "agy" && config_id == "model" => {
                                agy_model_split(model)
                            }
                            _ => None,
                        };
                        let actual_value = split
                            .map(|(id, _)| serde_json::json!(id))
                            .unwrap_or_else(|| value.clone());
                        if let Ok(client) = sess.client().await {
                            if let Ok(res) = client
                                .call(
                                    "session/set_config_option",
                                    serde_json::json!({
                                        "sessionId": sess.session_id,
                                        "configId": config_id,
                                        "value": actual_value,
                                    }),
                                )
                                .await
                            {
                                let config_options =
                                    normalize_config_options(res.get("configOptions"));
                                if !config_options.is_empty() {
                                    *sess.config_options.lock().unwrap() = config_options;
                                }
                                sess.remember_config(&config_id, &actual_value);
                                if let Some((_, level)) = split {
                                    let level_value = serde_json::json!(level);
                                    if client
                                        .call(
                                            "session/set_config_option",
                                            serde_json::json!({
                                                "sessionId": sess.session_id,
                                                "configId": "thought_level",
                                                "value": level_value,
                                            }),
                                        )
                                        .await
                                        .is_ok()
                                    {
                                        sess.remember_config("thought_level", &level_value);
                                    }
                                }
                                sess.broadcast(&serde_json::json!({
                                    "type": "config",
                                    "configOptions": sess.advertised_config(),
                                }));
                            }
                        }
                    }
                }
            }
            "permission" => {
                // The browser answered a `permission_request`. Until now the
                // agent is blocked, so an unknown id means it already expired.
                if let Some(ref sess) = current_session {
                    let request_id = msg.get("requestId").and_then(|v| v.as_str()).unwrap_or("");
                    let option_id = msg.get("optionId").and_then(|v| v.as_str());
                    let pending = sess.pending_permissions.lock().unwrap().remove(request_id);
                    if let Some(pending) = pending {
                        match option_id {
                            Some(option) => pending.select(option),
                            None => pending.cancel(),
                        }
                    }
                }
            }
            // Keepalive: `last_seen` was already bumped above.
            "ping" => {}
            "cancel" => {
                if let Some(ref sess) = current_session {
                    if let Ok(client) = sess.client().await {
                        client.notify(
                            "session/cancel",
                            serde_json::json!({ "sessionId": sess.session_id }),
                        );
                    }
                }
            }
            "close" => {
                if let Some(sess) = current_session.take() {
                    let lock = startup_lock(&format!("session:{}", sess.session_id));
                    let _guard = lock.lock().await;
                    {
                        let mut sessions = managed_sessions().lock().unwrap();
                        if sessions
                            .get(&sess.session_id)
                            .is_some_and(|current| Arc::ptr_eq(current, &sess))
                        {
                            sessions.remove(&sess.session_id);
                        }
                    }
                    sess.close_session().await;
                }
                let _ = tx.send(serde_json::json!({ "type": "closed" }).to_string());
            }
            _ => {}
        }
    }

    if let Some(sess) = current_session.take() {
        sess.detach(conn_id);
    }
    writer_task.abort();
}

pub async fn get_chat_conversation(
    State(state): State<Arc<AppState>>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Response {
    if let Some(conv) = state.store.get_conversation(&id) {
        Json(serde_json::json!({ "conversation": conv })).into_response()
    } else {
        (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Conversation not found" })),
        )
            .into_response()
    }
}

pub async fn get_chat_messages(
    State(state): State<Arc<AppState>>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Response {
    let messages = state.store.get_chat_messages(&id);
    Json(serde_json::json!({ "messages": messages })).into_response()
}

pub async fn delete_chat_conversation(
    State(state): State<Arc<AppState>>,
    axum::extract::Path(id): axum::extract::Path<String>,
) -> Response {
    let deleted = state.store.delete_conversation(&id);
    Json(serde_json::json!({ "deleted": deleted })).into_response()
}

#[cfg(test)]
mod tests {
    #[tokio::test]
    async fn workflow_timeout_and_cancel_stop_the_agent_before_returning() {
        use super::*;
        for cancelled in [false, true] {
            let root = std::env::temp_dir().join(format!("zc-agent-stop-{}", uuid::Uuid::new_v4()));
            std::fs::create_dir_all(&root).unwrap();
            let client =
                acp_sdk::spawn(
                    "/bin/sh",
                    &["-c".into(), "echo $$ > agent.pid; exec sleep 300".into()],
                    root.to_str().unwrap(),
                    &HashMap::new(),
                    acp_sdk::Hooks {
                        on_notification: |_: String, _: serde_json::Value| {},
                        on_permission: |_: serde_json::Value,
                                        _: agent_client_protocol::v1::Responder<
                            serde_json::Value,
                        >| {},
                        on_exit: |_: String| {},
                    },
                )
                .await
                .unwrap();
            let pid_file = root.join("agent.pid");
            tokio::time::timeout(Duration::from_secs(3), async {
                while !pid_file.exists() {
                    tokio::time::sleep(Duration::from_millis(10)).await;
                }
            })
            .await
            .unwrap();
            let pid = std::fs::read_to_string(pid_file).unwrap();
            let process = PathBuf::from(format!("/proc/{}", pid.trim()));
            assert!(process.exists());
            let error = finish_workflow_turn::<()>(
                &client,
                std::future::pending(),
                Duration::from_millis(20),
                async {
                    if !cancelled {
                        std::future::pending::<()>().await;
                    }
                },
            )
            .await
            .unwrap_err();
            assert_eq!(
                error,
                if cancelled {
                    "Workflow run cancelled"
                } else {
                    "Agent step timed out"
                }
            );
            assert!(
                !process.exists(),
                "Agent must stop before its locks are released"
            );
            std::fs::remove_dir_all(root).unwrap();
        }
    }

    use super::{
        agent_failure_message, provider_catalog_payload, turn_rows, workflow_permission_option,
    };

    #[test]
    fn shared_engine_routes_updates_and_replay_by_session_id() {
        use super::*;
        let (tx_a, mut rx_a) = mpsc::unbounded_channel();
        let (tx_b, mut rx_b) = mpsc::unbounded_channel();
        let a = SessionHub::new(1, tx_a);
        let b = SessionHub::new(2, tx_b);
        b.replaying.store(true, Ordering::SeqCst);
        let mut router = EngineRouter::default();
        router.bind("a", a.clone());
        router.creating = true;
        router.update(
            &serde_json::json!({ "sessionId": "b", "update": chunk("agent_message_chunk", "B") }),
        );
        router.update(
            &serde_json::json!({ "sessionId": "a", "update": chunk("agent_message_chunk", "A") }),
        );
        router.update(&serde_json::json!({ "update": chunk("agent_message_chunk", "no owner") }));
        router.bind("b", b.clone());
        router.creating = false;
        assert!(rx_a.try_recv().unwrap().contains("\"text\":\"A\""));
        assert!(rx_a.try_recv().is_err());
        assert!(rx_b.try_recv().is_err());
        assert_eq!(b.replayed.lock().unwrap()[0]["content"]["text"], "B");
        b.replaying.store(false, Ordering::SeqCst);
        router.update(&serde_json::json!({ "sessionId": "b", "update": chunk("agent_message_chunk", "B live") }));
        assert!(rx_b.try_recv().unwrap().contains("B live"));
        assert!(rx_a.try_recv().is_err());
        router.sessions.remove("a");
        router.update(&serde_json::json!({ "sessionId": "a", "update": chunk("agent_message_chunk", "late") }));
        assert!(rx_a.try_recv().is_err());
        router.exited("test engine crash");
        assert!(!b.alive.load(Ordering::SeqCst));
        assert!(rx_b.try_recv().unwrap().contains("test engine crash"));
    }

    #[test]
    fn shared_engine_key_is_stable_and_isolates_provider_credentials() {
        use super::*;
        let args = vec!["acp".to_string()];
        let env = HashMap::from([
            ("KEY".into(), "secret".into()),
            ("MODE".into(), "shared".into()),
        ]);
        let reversed = HashMap::from([
            ("MODE".into(), "shared".into()),
            ("KEY".into(), "secret".into()),
        ]);
        let key = engine_key("agy", "agy", &args, &env);
        assert_eq!(key, engine_key("agy", "agy", &args, &reversed));
        assert!(!key.contains("secret"));
        let mut rotated = env.clone();
        rotated.insert("KEY".into(), "rotated".into());
        assert_ne!(key, engine_key("agy", "agy", &args, &rotated));
        assert_ne!(key, engine_key("codex", "agy", &args, &env));
    }

    #[test]
    fn agent_session_limit_is_opt_in() {
        use super::*;

        assert_eq!(parse_agent_session_limit(None), None);
        assert_eq!(parse_agent_session_limit(Some("")), None);
        assert_eq!(parse_agent_session_limit(Some("0")), None);
        assert_eq!(parse_agent_session_limit(Some("-1")), None);
        assert_eq!(parse_agent_session_limit(Some("invalid")), None);
        assert_eq!(parse_agent_session_limit(Some("8")), Some(8));
    }

    #[tokio::test]
    async fn shared_permissions_stay_with_their_chat_and_unknown_sessions_are_cancelled() {
        use super::*;
        let (tx_a, mut rx_a) = mpsc::unbounded_channel();
        let (tx_b, mut rx_b) = mpsc::unbounded_channel();
        let (reply, mut replies) = mpsc::unbounded_channel();
        let a = SessionHub::new(1, tx_a);
        let b = SessionHub::new(2, tx_b);
        let mut router = EngineRouter::default();
        router.bind("a", a.clone());
        router.bind("b", b.clone());
        for (sid, rpc_id) in [("a", 10), ("b", 20), ("unknown", 30)] {
            let reply = reply.clone();
            router.permission(
                &serde_json::json!({ "sessionId": sid, "options": [] }),
                PendingPermission {
                    respond: Box::new(move |outcome| {
                        let _ = reply.send(serde_json::json!({
                            "id": rpc_id,
                            "outcome": outcome["outcome"].clone(),
                        }));
                    }),
                },
            );
        }
        let req_a: serde_json::Value = serde_json::from_str(&rx_a.try_recv().unwrap()).unwrap();
        let req_b: serde_json::Value = serde_json::from_str(&rx_b.try_recv().unwrap()).unwrap();
        assert_ne!(req_a["requestId"], req_b["requestId"]);
        assert_eq!(
            a.pending_permissions
                .lock()
                .unwrap()
                .get(req_a["requestId"].as_str().unwrap())
                .unwrap()
                .payload,
            req_a
        );
        assert!(rx_a.try_recv().is_err());
        assert!(rx_b.try_recv().is_err());
        a.pending_permissions
            .lock()
            .unwrap()
            .remove(req_a["requestId"].as_str().unwrap())
            .unwrap()
            .select("allow");
        b.pending_permissions
            .lock()
            .unwrap()
            .remove(req_b["requestId"].as_str().unwrap())
            .unwrap()
            .cancel();
        let responses: Vec<serde_json::Value> =
            (0..3).map(|_| replies.try_recv().unwrap()).collect();
        assert_eq!(responses[0]["id"], 30);
        assert_eq!(responses[0]["outcome"]["outcome"], "cancelled");
        assert_eq!(responses[1]["id"], 10);
        assert_eq!(responses[1]["outcome"]["optionId"], "allow");
        assert_eq!(responses[2]["id"], 20);
        assert_eq!(responses[2]["outcome"]["outcome"], "cancelled");
    }

    fn model_option(model: &str, choices: &[&str]) -> Vec<serde_json::Value> {
        vec![serde_json::json!({
            "id": "model",
            "currentValue": model,
            "options": choices
                .iter()
                .map(|value| serde_json::json!({ "value": value }))
                .collect::<Vec<_>>(),
        })]
    }

    #[test]
    fn flags_a_model_the_agent_does_not_offer() {
        // Exactly the case that wasted a run: a model id from a stale config.
        assert_eq!(
            super::unknown_model(&model_option("gpt-5.6-luna", &["gpt-6.1-sol"])),
            Some("gpt-5.6-luna".to_string())
        );
    }

    #[test]
    fn accepts_a_listed_model_and_an_empty_catalogue() {
        assert_eq!(
            super::unknown_model(&model_option("gpt-6.1-sol", &["gpt-6.1-sol"])),
            None
        );
        // An adapter that advertises no choices cannot be checked.
        assert_eq!(super::unknown_model(&model_option("anything", &[])), None);
    }

    #[test]
    fn agy_folds_gemini_levels_into_thought_level_and_codex_keeps_them() {
        let provider = crate::providers::Provider {
            id: "paws".into(),
            name: "Paws".into(),
            base_url: "https://llm.example/v1".into(),
            catalog_url: None,
            api_key: String::new(),
            env_key: String::new(),
            default_model: "gemini-3.8-flash-medium".into(),
            models: vec![
                crate::providers::Model {
                    id: "gemini-3.8-flash-medium".into(),
                    name: "Gemini 3.8 Flash (Medium)".into(),
                    context_window: Some(1_048_576),
                    max_output_tokens: Some(65_536),
                    reasoning_levels: vec![],
                    supports_images: true,
                },
                crate::providers::Model {
                    id: "gemini-3.8-flash-high".into(),
                    name: "Gemini 3.8 Flash (High)".into(),
                    context_window: Some(1_048_576),
                    max_output_tokens: Some(65_536),
                    reasoning_levels: vec![],
                    supports_images: true,
                },
            ],
            catalog: serde_json::Value::Null,
        };

        // AGY advertises the folded id plus a thought_level it can act on.
        let agy = provider_catalog_payload("agy", &provider).unwrap();
        let options = agy["configOptions"].as_array().unwrap();
        let model = options.iter().find(|o| o["id"] == "model").unwrap();
        assert_eq!(model["currentValue"], "gemini-3.8-flash");
        let choices = model["options"].as_array().unwrap();
        assert_eq!(choices.len(), 1);
        assert_eq!(choices[0]["value"], "gemini-3.8-flash");
        let thought = options.iter().find(|o| o["id"] == "thought_level").unwrap();
        assert_eq!(thought["currentValue"], "medium");
        let levels = thought["options"].as_array().unwrap();
        assert!(levels.iter().any(|c| c["value"] == "medium"));
        assert!(levels.iter().any(|c| c["value"] == "high"));
        let models = agy["models"].as_array().unwrap();
        assert!(models
            .iter()
            .any(|m| m["modelId"] == "gemini-3.8-flash[medium]"));
        assert!(models
            .iter()
            .any(|m| m["modelId"] == "gemini-3.8-flash[high]"));

        // Codex takes the catalogue ids verbatim.
        let codex = provider_catalog_payload("codex", &provider).unwrap();
        let options = codex["configOptions"].as_array().unwrap();
        let model = options.iter().find(|o| o["id"] == "model").unwrap();
        assert_eq!(model["currentValue"], "gemini-3.8-flash-medium");
        let choices = model["options"].as_array().unwrap();
        assert_eq!(choices.len(), 2);
        assert!(choices
            .iter()
            .any(|c| c["value"] == "gemini-3.8-flash-medium"));
        assert!(choices
            .iter()
            .any(|c| c["value"] == "gemini-3.8-flash-high"));
        assert!(!choices.iter().any(|c| c["value"] == "gemini-3.8-flash"));
        assert!(options.iter().all(|o| o["id"] != "thought_level"));
    }

    #[test]
    fn app_provider_catalog_builds_models_reasoning_and_full_access() {
        let provider = crate::providers::Provider {
            id: "paws".into(),
            name: "Paws".into(),
            base_url: "https://llm.example/v1".into(),
            catalog_url: None,
            api_key: String::new(),
            env_key: String::new(),
            default_model: "terra".into(),
            models: vec![
                crate::providers::Model {
                    id: "terra".into(),
                    name: "GPT Terra".into(),
                    context_window: Some(500_000),
                    max_output_tokens: Some(128_000),
                    reasoning_levels: vec!["low".into(), "high".into()],
                    supports_images: true,
                },
                crate::providers::Model {
                    id: "deepseek".into(),
                    name: "DeepSeek".into(),
                    context_window: Some(200_000),
                    max_output_tokens: Some(32_000),
                    reasoning_levels: vec!["high".into(), "max".into()],
                    supports_images: false,
                },
            ],
            catalog: serde_json::Value::Null,
        };
        let payload = provider_catalog_payload("codex", &provider).unwrap();
        let options = payload["configOptions"].as_array().unwrap();
        let model = options
            .iter()
            .find(|option| option["id"] == "model")
            .unwrap();
        assert_eq!(model["currentValue"], "terra");
        assert_eq!(model["options"].as_array().unwrap().len(), 2);
        let reasoning = options
            .iter()
            .find(|option| option["id"] == "reasoning_effort")
            .unwrap();
        assert_eq!(reasoning["currentValue"], "high");
        assert!(reasoning["options"]
            .as_array()
            .unwrap()
            .iter()
            .any(|choice| choice["value"] == "max"));
        let mode = options
            .iter()
            .find(|option| option["id"] == "mode")
            .unwrap();
        assert_eq!(mode["currentValue"], "agent-full-access");
        assert!(mode["options"]
            .as_array()
            .unwrap()
            .iter()
            .any(|choice| choice["value"] == "agent-full-access"));
        assert_eq!(payload["models"].as_array().unwrap().len(), 4);
    }

    fn chunk(kind: &str, text: &str) -> serde_json::Value {
        serde_json::json!({
            "sessionUpdate": kind,
            "content": { "type": "text", "text": text }
        })
    }

    fn tool(id: &str, call: bool, title: &str, output: Option<&str>) -> serde_json::Value {
        let mut v = serde_json::json!({
            "sessionUpdate": if call { "tool_call" } else { "tool_call_update" },
            "toolCallId": id,
            "title": title,
            "status": if call { "pending" } else { "completed" },
        });
        if let Some(out) = output {
            v["rawOutput"] = serde_json::Value::String(out.to_string());
        }
        v
    }

    #[test]
    fn merges_streamed_chunks_per_kind() {
        let updates = vec![
            chunk("user_message_chunk", "hi"),
            chunk("agent_thought_chunk", "thinking "),
            chunk("agent_thought_chunk", "hard"),
            chunk("agent_message_chunk", "Hel"),
            chunk("agent_message_chunk", "lo"),
        ];
        let rows = turn_rows(&updates);
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].0, "thought");
        assert_eq!(rows[0].1, "thinking hard");
        assert_eq!(rows[1].0, "agent");
        assert_eq!(rows[1].1, "Hello");
    }

    #[test]
    fn folds_tool_updates_and_keeps_ordering() {
        let updates = vec![
            chunk("agent_message_chunk", "running it"),
            tool("t1", true, "Run tests", None),
            tool("t1", false, "Run tests", Some("ok")),
            chunk("agent_message_chunk", "done"),
        ];
        let rows = turn_rows(&updates);
        assert_eq!(rows.len(), 3, "agent text, tool, agent text");
        assert_eq!(rows[0].0, "agent");
        assert_eq!(rows[1].0, "tool");
        assert_eq!(rows[1].1, "t1");
        let meta: serde_json::Value =
            serde_json::from_str(rows[1].2.as_deref().expect("tool metadata")).unwrap();
        assert_eq!(meta["status"], "completed");
        assert_eq!(meta["rawOutput"], "ok");
        assert_eq!(rows[2].0, "agent");
        assert_eq!(rows[2].1, "done");
    }

    #[test]
    fn ignores_other_update_kinds() {
        let updates = vec![serde_json::json!({ "sessionUpdate": "available_commands_update" })];
        assert!(turn_rows(&updates).is_empty());
    }

    #[test]
    fn ignores_model_warning_chunks() {
        let updates = vec![
            chunk(
                "agent_message_chunk",
                "Warning: This session was recorded with model deepseek-v4.1-flash but is resuming with gpt-6.1-terra. Consider switching back to deepseek-v4.1-flash as it may affect Codex performance.",
            ),
            chunk("agent_message_chunk", "Hello world"),
        ];
        let rows = turn_rows(&updates);
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].0, "agent");
        assert_eq!(rows[0].1, "Hello world");
    }

    #[test]
    fn provider_transport_errors_fail_the_agent_step() {
        let response = "unexpected status 503 Service Unavailable: No active account has available quota for this model\nurl: https://llm.boltpixel.com/v1/responses";
        let error = agent_failure_message(response, "end_turn").expect("provider error");
        assert!(error.contains("503 Service Unavailable"));
        assert!(agent_failure_message("PONG", "end_turn").is_none());
        assert!(agent_failure_message("PONG", "error").is_some());
        assert!(agent_failure_message(
            "The tool said: unexpected status 503 but this is quoted model output",
            "end_turn"
        )
        .is_none());
    }

    #[test]
    fn workflow_permissions_require_explicit_auto_approve() {
        let request = serde_json::json!({
            "options": [
                { "optionId": "deny", "kind": "reject_once" },
                { "optionId": "allow", "kind": "allow_once" }
            ]
        });
        assert_eq!(workflow_permission_option(&request, false), None);
        assert_eq!(
            workflow_permission_option(&request, true),
            Some("allow".to_string())
        );
    }
}
