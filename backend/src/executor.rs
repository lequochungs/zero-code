use axum::{
    extract::{Path as AxumPath, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use std::{collections::HashMap, env, path::Path, sync::Arc, time::Duration};
use tokio::process::Command;

use crate::{
    AppState,
    acp::run_acp_agent_step,
    cua::{CUA_SOCKET, CONTAINER_NAME, capture_cua_frame, cua_exec_args, get_cua_status},
    store::RunRecord,
};

pub async fn execute_workflow_run(
    state: &AppState,
    workflow_id: &str,
    payload: serde_json::Value,
    triggered_by: &str,
) -> Result<RunRecord, String> {
    let Some(wf_record) = state.store.get_workflow(workflow_id) else {
        return Err(format!("Workflow \"{workflow_id}\" not found"));
    };
    let enabled = wf_record
        .get("enabled")
        .and_then(|v| v.as_bool())
        .unwrap_or(true);
    if !enabled {
        return Err(format!("Workflow \"{workflow_id}\" is disabled"));
    }
    let version = wf_record
        .get("version")
        .and_then(|v| v.as_i64())
        .unwrap_or(1);
    let workflow = wf_record
        .get("workflow")
        .cloned()
        .unwrap_or(serde_json::Value::Null);

    let run_id = state
        .store
        .create_run(workflow_id, version, triggered_by, &payload, None);
    run_from_node(state, &run_id, &workflow, None).await
}

pub async fn resume_workflow_run(
    state: &AppState,
    run_id: &str,
    gate_id: &str,
    approved: bool,
    resolved_by: &str,
    comment: Option<&str>,
) -> Result<RunRecord, String> {
    let Some(run) = state.store.get_run(run_id) else {
        return Err(format!("Run \"{run_id}\" not found"));
    };
    let Some(gate) = state.store.get_gate(gate_id) else {
        return Err(format!("Gate \"{gate_id}\" not found"));
    };

    state.store.resolve_gate(
        gate_id,
        if approved { "approved" } else { "rejected" },
        resolved_by,
        comment,
    );

    if !approved {
        let reason = format!("Rejected at gate {} by {resolved_by}", gate.node_id);
        state
            .store
            .update_run_status(run_id, "cancelled", Some(&reason));
        return state
            .store
            .get_run(run_id)
            .ok_or_else(|| "Run vanished".to_string());
    }

    let Some(wf_record) = state.store.get_workflow(&run.workflow_id) else {
        return Err(format!("Workflow \"{}\" not found", run.workflow_id));
    };
    let workflow = wf_record
        .get("workflow")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    state.store.update_run_status(run_id, "running", None);
    run_from_node(state, run_id, &workflow, Some(&gate.node_id)).await
}

fn render_template(template: &str, context: &serde_json::Value) -> String {
    let mut out = String::new();
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_start = &rest[start + 2..];
        if let Some(end) = after_start.find("}}") {
            let expr = after_start[..end].trim();
            if let Some(val) = lookup_path(context, expr) {
                match val {
                    serde_json::Value::String(s) => out.push_str(s),
                    other => out.push_str(&other.to_string()),
                }
            }
            rest = &after_start[end + 2..];
        } else {
            out.push_str(&rest[start..]);
            break;
        }
    }
    out.push_str(rest);
    out
}

fn lookup_path<'a>(root: &'a serde_json::Value, path: &str) -> Option<&'a serde_json::Value> {
    let mut cur = root;
    for part in path.split('.') {
        let p = part.trim();
        if p.is_empty() {
            continue;
        }
        cur = cur.get(p)?;
    }
    Some(cur)
}

async fn run_from_node(
    state: &AppState,
    run_id: &str,
    workflow: &serde_json::Value,
    start_after_node_id: Option<&str>,
) -> Result<RunRecord, String> {
    let Some(run) = state.store.get_run(run_id) else {
        return Err(format!("Run \"{run_id}\" not found"));
    };

    let nodes = workflow
        .get("nodes")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();
    let edges = workflow
        .get("edges")
        .and_then(|v| v.as_array())
        .cloned()
        .unwrap_or_default();

    let mut node_map = HashMap::new();
    for n in &nodes {
        if let Some(id) = n.get("id").and_then(|v| v.as_str()) {
            node_map.insert(id.to_string(), n.clone());
        }
    }

    let existing_steps = state.store.get_run_steps(run_id);
    let mut step_index = existing_steps.len() as i64;
    let mut nodes_ctx = serde_json::Map::new();
    for s in existing_steps {
        let mut obj = serde_json::Map::new();
        obj.insert("output".to_string(), s.output);
        nodes_ctx.insert(s.node_id, serde_json::Value::Object(obj));
    }

    let mut current_node_id = if let Some(after) = start_after_node_id {
        after.to_string()
    } else {
        let Some(trigger) = nodes
            .iter()
            .find(|n| n.get("type").and_then(|v| v.as_str()) == Some("trigger"))
        else {
            state
                .store
                .update_run_status(run_id, "failed", Some("No trigger node in workflow"));
            return state
                .store
                .get_run(run_id)
                .ok_or_else(|| "Run vanished".to_string());
        };
        let trig_id = trigger
            .get("id")
            .and_then(|v| v.as_str())
            .unwrap_or("trigger")
            .to_string();
        state.store.record_step(
            run_id,
            &trig_id,
            step_index,
            "succeeded",
            &serde_json::json!({}),
            Some(&run.trigger_payload),
        );
        step_index += 1;
        trig_id
    };

    let mut visits: HashMap<String, usize> = HashMap::new();

    loop {
        let count = visits.entry(current_node_id.clone()).or_insert(0);
        *count += 1;
        if *count > 100 {
            state.store.update_run_status(
                run_id,
                "failed",
                Some("Exceeded loop limit of 100 iterations"),
            );
            return state
                .store
                .get_run(run_id)
                .ok_or_else(|| "Run vanished".to_string());
        }

        let outgoing: Vec<&serde_json::Value> = edges
            .iter()
            .filter(|e| e.get("from").and_then(|v| v.as_str()) == Some(current_node_id.as_str()))
            .collect();
        if outgoing.is_empty() {
            break;
        }

        let context = serde_json::json!({
            "trigger": { "data": run.trigger_payload },
            "nodes": nodes_ctx,
        });

        let mut next_node_id: Option<String> = None;
        for edge in outgoing {
            let when = edge.get("when").and_then(|v| v.as_str()).unwrap_or("true");
            if when.is_empty() || when == "true" || eval_simple_condition(when, &context) {
                if let Some(to) = edge.get("to").and_then(|v| v.as_str()) {
                    next_node_id = Some(to.to_string());
                    break;
                }
            }
        }

        let Some(target_id) = next_node_id else {
            break;
        };
        let Some(next_node) = node_map.get(&target_id) else {
            state.store.update_run_status(
                run_id,
                "failed",
                Some(&format!("Target node \"{target_id}\" does not exist")),
            );
            return state
                .store
                .get_run(run_id)
                .ok_or_else(|| "Run vanished".to_string());
        };

        let step_id = state.store.record_step(
            run_id,
            &target_id,
            step_index,
            "running",
            &serde_json::json!({}),
            None,
        );
        step_index += 1;

        let node_type = next_node
            .get("type")
            .and_then(|v| v.as_str())
            .unwrap_or("");

        match node_type {
            "const" => {
                let output = next_node
                    .get("values")
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({}));
                state
                    .store
                    .update_step(step_id, "succeeded", Some(&output), None);
                nodes_ctx.insert(target_id.clone(), serde_json::json!({ "output": output }));
            }
            "condition" => {
                let expr = next_node
                    .get("expr")
                    .and_then(|v| v.as_str())
                    .unwrap_or("true");
                let passed = eval_simple_condition(expr, &context);
                let output = serde_json::json!({ "result": passed });
                state
                    .store
                    .update_step(step_id, "succeeded", Some(&output), None);
                nodes_ctx.insert(target_id.clone(), serde_json::json!({ "output": output }));
            }
            "llm" => {
                let prompt_raw = next_node
                    .get("prompt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let prompt = render_template(prompt_raw, &context);
                let model = next_node
                    .get("model")
                    .and_then(|v| v.as_str())
                    .unwrap_or("gpt-4o-mini");
                let text = format!(
                    "[AI Response ({model})]: Successfully processed prompt: \"{}...\"",
                    prompt.chars().take(100).collect::<String>()
                );
                let output = serde_json::json!({
                    "text": text,
                    "model": model,
                    "summary": text,
                });
                state
                    .store
                    .update_step(step_id, "succeeded", Some(&output), None);
                nodes_ctx.insert(target_id.clone(), serde_json::json!({ "output": output }));
            }
            "agent" => {
                let prompt_raw = next_node
                    .get("prompt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let prompt = render_template(prompt_raw, &context);
                let provider = next_node
                    .get("provider")
                    .and_then(|v| v.as_str())
                    .unwrap_or("codex");
                let computer_use = next_node
                    .get("computer_use")
                    .and_then(|v| v.as_str())
                    .unwrap_or("none");

                match run_acp_agent_step(
                    &state.data_dir,
                    provider,
                    &prompt,
                    computer_use != "none",
                )
                .await
                {
                    Ok(output) => {
                        state
                            .store
                            .update_step(step_id, "succeeded", Some(&output), None);
                        nodes_ctx
                            .insert(target_id.clone(), serde_json::json!({ "output": output }));
                    }
                    Err(err) => {
                        state
                            .store
                            .update_step(step_id, "failed", None, Some(&err));
                        state.store.update_run_status(
                            run_id,
                            "failed",
                            Some(&format!("Error in node \"{target_id}\": {err}")),
                        );
                        return state
                            .store
                            .get_run(run_id)
                            .ok_or_else(|| "Run vanished".to_string());
                    }
                }
            }
            "action" => {
                let connector = next_node
                    .get("connector")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let action = next_node
                    .get("action")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                let with_params = next_node
                    .get("with")
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({}));

                match execute_connector_action(&state.data_dir, connector, action, &with_params)
                    .await
                {
                    Ok(output) => {
                        state
                            .store
                            .update_step(step_id, "succeeded", Some(&output), None);
                        nodes_ctx
                            .insert(target_id.clone(), serde_json::json!({ "output": output }));
                    }
                    Err(err) => {
                        state
                            .store
                            .update_step(step_id, "failed", None, Some(&err));
                        state.store.update_run_status(
                            run_id,
                            "failed",
                            Some(&format!("Error in node \"{target_id}\": {err}")),
                        );
                        return state
                            .store
                            .get_run(run_id)
                            .ok_or_else(|| "Run vanished".to_string());
                    }
                }
            }
            "gate" => {
                let prompt_raw = next_node
                    .get("prompt")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Approval required to proceed");
                let prompt = render_template(prompt_raw, &context);
                let channel = next_node
                    .get("channel")
                    .and_then(|v| v.as_str())
                    .unwrap_or("inbox");
                let gate_id = state.store.create_gate(run_id, &target_id, &prompt, channel);
                state.store.update_step(
                    step_id,
                    "waiting",
                    Some(&serde_json::json!({ "gateId": gate_id })),
                    None,
                );
                state.store.update_run_status(run_id, "waiting", None);
                return state
                    .store
                    .get_run(run_id)
                    .ok_or_else(|| "Run vanished".to_string());
            }
            "end" => {
                let output = next_node
                    .get("output")
                    .cloned()
                    .unwrap_or_else(|| serde_json::json!({ "success": true }));
                let end_status = next_node
                    .get("status")
                    .and_then(|v| v.as_str())
                    .unwrap_or("success");
                state
                    .store
                    .update_step(step_id, "succeeded", Some(&output), None);
                state.store.update_run_status(
                    run_id,
                    if end_status == "failed" {
                        "failed"
                    } else {
                        "succeeded"
                    },
                    None,
                );
                return state
                    .store
                    .get_run(run_id)
                    .ok_or_else(|| "Run vanished".to_string());
            }
            _ => {
                let output = serde_json::json!({ "ok": true });
                state
                    .store
                    .update_step(step_id, "succeeded", Some(&output), None);
                nodes_ctx.insert(target_id.clone(), serde_json::json!({ "output": output }));
            }
        }

        current_node_id = target_id;
    }

    state.store.update_run_status(run_id, "succeeded", None);
    state
        .store
        .get_run(run_id)
        .ok_or_else(|| "Run vanished".to_string())
}

fn eval_simple_condition(expr: &str, context: &serde_json::Value) -> bool {
    let trimmed = expr.trim();
    if trimmed == "true" {
        return true;
    }
    if trimmed == "false" {
        return false;
    }
    if let Some((lhs, rhs)) = trimmed.split_once('=') {
        let lhs = lhs.trim().trim_end_matches('=');
        let rhs = rhs.trim().trim_start_matches('=').trim_matches('\'').trim_matches('"');
        if let Some(val) = lookup_path(context, lhs) {
            return match val {
                serde_json::Value::String(s) => s == rhs,
                serde_json::Value::Bool(b) => (*b && rhs == "true") || (!*b && rhs == "false"),
                serde_json::Value::Number(n) => n.to_string() == rhs,
                _ => false,
            };
        }
    }
    lookup_path(context, trimmed)
        .map(|v| match v {
            serde_json::Value::Bool(b) => *b,
            serde_json::Value::Null => false,
            serde_json::Value::String(s) => !s.is_empty(),
            _ => true,
        })
        .unwrap_or(true)
}

async fn execute_connector_action(
    data_dir: &Path,
    connector: &str,
    action: &str,
    params: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    if env::var("WORKFLOW_AGENT_SIMULATE").as_deref() == Ok("1") {
        return Ok(serde_json::json!({
            "simulated": true,
            "connector": connector,
            "action": action,
            "params": params,
        }));
    }

    match (connector, action) {
        ("shell", "exec") => {
            let cmd = params
                .get("command")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let out = Command::new("sh")
                .args(["-lc", cmd])
                .output()
                .await
                .map_err(|e| e.to_string())?;
            Ok(serde_json::json!({
                "exitCode": out.status.code().unwrap_or(0),
                "stdout": String::from_utf8_lossy(&out.stdout),
                "stderr": String::from_utf8_lossy(&out.stderr),
            }))
        }
        ("cua", "desktop.screenshot") => capture_cua_frame(data_dir).await,
        ("cua", "desktop.click") | ("cua", "desktop.type_text") => {
            let status = get_cua_status(data_dir, false).await;
            let Some(rt) = status.runtime else {
                return Err("No container runtime available".to_string());
            };
            let tool = if action == "desktop.click" {
                "click"
            } else {
                "type_text"
            };
            let args_json = serde_json::to_string(params).unwrap_or_else(|_| "{}".to_string());
            let exec_args = cua_exec_args(
                &["call", tool, &args_json, "--socket", CUA_SOCKET],
                CONTAINER_NAME,
                false,
            );
            let out = Command::new(rt)
                .args(&exec_args)
                .output()
                .await
                .map_err(|e| e.to_string())?;
            Ok(serde_json::json!({
                "ok": out.status.success(),
                "stdout": String::from_utf8_lossy(&out.stdout),
            }))
        }
        ("cua", "desktop.exec") => {
            let status = get_cua_status(data_dir, false).await;
            let Some(rt) = status.runtime else {
                return Err("No container runtime available".to_string());
            };
            let cmd = params
                .get("command")
                .and_then(|v| v.as_str())
                .unwrap_or("");
            let out = Command::new(rt)
                .args([
                    "exec",
                    "-u",
                    "cua",
                    "-w",
                    "/home/cua/workspace",
                    CONTAINER_NAME,
                    "sh",
                    "-lc",
                    cmd,
                ])
                .output()
                .await
                .map_err(|e| e.to_string())?;
            Ok(serde_json::json!({
                "exitCode": out.status.code().unwrap_or(0),
                "stdout": String::from_utf8_lossy(&out.stdout),
                "stderr": String::from_utf8_lossy(&out.stderr),
            }))
        }
        ("http", "request") => {
            let url = params.get("url").and_then(|v| v.as_str()).unwrap_or("");
            let method = params
                .get("method")
                .and_then(|v| v.as_str())
                .unwrap_or("GET");
            let client = reqwest::Client::builder()
                .timeout(Duration::from_secs(30))
                .build()
                .map_err(|e| e.to_string())?;
            let req = match method {
                "POST" => client.post(url),
                "PUT" => client.put(url),
                "DELETE" => client.delete(url),
                _ => client.get(url),
            };
            let res = req.send().await.map_err(|e| e.to_string())?;
            let status = res.status().as_u16();
            let text = res.text().await.unwrap_or_default();
            Ok(serde_json::json!({
                "status": status,
                "body": text,
            }))
        }
        _ => Ok(serde_json::json!({
            "connector": connector,
            "action": action,
            "ok": true,
        })),
    }
}

// --- HTTP Route Handlers for Workflows / Runs / Gates / Hooks ---

pub async fn list_workflows(State(state): State<Arc<AppState>>) -> Response {
    let workflows = state.store.list_workflows();
    Json(serde_json::json!({ "workflows": workflows })).into_response()
}

#[derive(Deserialize)]
pub struct SaveWorkflowBody {
    toml: Option<String>,
    toml_content: Option<String>,
    comment: Option<String>,
    user: Option<String>,
}

pub async fn save_workflow(
    State(state): State<Arc<AppState>>,
    Json(body): Json<SaveWorkflowBody>,
) -> Response {
    let toml = body.toml.or(body.toml_content).unwrap_or_default();
    if toml.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Field 'toml' is required" })),
        )
            .into_response();
    }
    match state.store.save_workflow(
        &toml,
        body.comment.as_deref(),
        Some(body.user.as_deref().unwrap_or("user")),
    ) {
        Ok((id, version)) => Json(serde_json::json!({ "id": id, "version": version })).into_response(),
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

pub async fn get_workflow(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match state.store.get_workflow(&id) {
        Some(wf) => Json(wf).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Workflow \"{id}\" not found") })),
        )
            .into_response(),
    }
}

pub async fn delete_workflow(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let deleted = state.store.delete_workflow(&id);
    Json(serde_json::json!({ "success": deleted })).into_response()
}

pub async fn get_workflow_versions(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let versions = state.store.get_workflow_versions(&id);
    Json(serde_json::json!({ "versions": versions })).into_response()
}

#[derive(Deserialize)]
pub struct RollbackBody {
    version: Option<i64>,
    comment: Option<String>,
}

pub async fn rollback_workflow(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<RollbackBody>,
) -> Response {
    let Some(version) = body.version else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Parameter 'version' is required" })),
        )
            .into_response();
    };
    match state
        .store
        .rollback_workflow(&id, version, body.comment.as_deref())
    {
        Ok((wf_id, ver)) => {
            Json(serde_json::json!({ "id": wf_id, "version": ver })).into_response()
        }
        Err(err) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

pub async fn trigger_workflow_run(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<serde_json::Value>,
) -> Response {
    let payload = body
        .get("payload")
        .cloned()
        .unwrap_or_else(|| body.clone());
    let triggered_by = body
        .get("triggeredBy")
        .and_then(|v| v.as_str())
        .unwrap_or("manual");

    match execute_workflow_run(&state, &id, payload, triggered_by).await {
        Ok(run) => Json(serde_json::json!({ "run": run })).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct ListRunsQuery {
    workflow_id: Option<String>,
    limit: Option<i64>,
    offset: Option<i64>,
}

pub async fn list_runs(
    State(state): State<Arc<AppState>>,
    Query(q): Query<ListRunsQuery>,
) -> Response {
    let runs = state.store.list_runs(
        q.workflow_id.as_deref(),
        q.limit.unwrap_or(50),
        q.offset.unwrap_or(0),
    );
    Json(serde_json::json!({ "runs": runs })).into_response()
}

pub async fn get_run(
    State(state): State<Arc<AppState>>,
    AxumPath(run_id): AxumPath<String>,
) -> Response {
    let Some(run) = state.store.get_run(&run_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Run \"{run_id}\" not found") })),
        )
            .into_response();
    };
    let steps = state.store.get_run_steps(&run_id);
    Json(serde_json::json!({ "run": run, "steps": steps })).into_response()
}

pub async fn cancel_run(
    State(state): State<Arc<AppState>>,
    AxumPath(run_id): AxumPath<String>,
) -> Response {
    state
        .store
        .update_run_status(&run_id, "cancelled", Some("Cancelled by user via API"));
    Json(serde_json::json!({ "success": true })).into_response()
}

pub async fn list_gates(State(state): State<Arc<AppState>>) -> Response {
    let gates = state.store.list_pending_gates();
    Json(serde_json::json!({ "gates": gates })).into_response()
}

#[derive(Deserialize)]
pub struct ResolveGateBody {
    approved: Option<bool>,
    user: Option<String>,
    comment: Option<String>,
}

pub async fn resolve_gate(
    State(state): State<Arc<AppState>>,
    AxumPath(gate_id): AxumPath<String>,
    Json(body): Json<ResolveGateBody>,
) -> Response {
    let Some(gate) = state.store.get_gate(&gate_id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Gate \"{gate_id}\" not found") })),
        )
            .into_response();
    };
    match resume_workflow_run(
        &state,
        &gate.run_id,
        &gate_id,
        body.approved.unwrap_or(false),
        body.user.as_deref().unwrap_or("user"),
        body.comment.as_deref(),
    )
    .await
    {
        Ok(run) => Json(serde_json::json!({ "success": true, "run": run })).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
}
