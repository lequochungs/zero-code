use axum::{
    extract::{Path as AxumPath, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use futures_util::{future::BoxFuture, stream::FuturesUnordered, FutureExt, StreamExt};
use jsonata_core::{evaluator::EvaluatorOptions, value::JValue, Expression as JsonataExpression};
use serde::Deserialize;
use std::{
    collections::HashMap,
    env,
    path::Path,
    sync::{
        atomic::{AtomicI64, Ordering},
        Arc,
    },
    time::Duration,
};
use tokio::{io::AsyncWriteExt, process::Command};

use crate::{
    acp::run_acp_agent_step,
    cua::{capture_cua_frame, cua_exec_args, get_cua_status, CONTAINER_NAME, CUA_SOCKET},
    store::RunRecord,
    AppState,
};

pub async fn execute_workflow_run(
    state: &Arc<AppState>,
    workflow_id: &str,
    payload: serde_json::Value,
    triggered_by: &str,
) -> Result<RunRecord, String> {
    let Some(wf_record) = state.store.get_workflow(workflow_id) else {
        return Err(format!("Workflow \"{workflow_id}\" not found"));
    };
    start_workflow_run(state, workflow_id, wf_record, payload, triggered_by, None)
}

pub(crate) fn start_workflow_run(
    state: &Arc<AppState>,
    workflow_id: &str,
    wf_record: serde_json::Value,
    payload: serde_json::Value,
    triggered_by: &str,
    http_token_id: Option<&str>,
) -> Result<RunRecord, String> {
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

    let key = workflow["item"]["key"]
        .as_str()
        .map(|key| render_template(key, &serde_json::json!({"trigger":{"data":payload}})))
        .transpose()?;
    if key.is_some()
        && workflow["item"]["concurrency"]
            .as_str()
            .is_some_and(|c| c != "skip")
    {
        return Err("This backend currently supports item concurrency = skip only".into());
    }
    let run_id = if http_token_id.is_some() {
        state.store.create_claimed_run_with_http(
            workflow_id,
            version,
            triggered_by,
            &payload,
            key.as_deref(),
            true,
            http_token_id,
        )?
    } else {
        state.store.create_claimed_run(
            workflow_id,
            version,
            triggered_by,
            &payload,
            key.as_deref(),
            true,
        )?
    };
    let run = state.store.get_run(&run_id).ok_or("Run vanished")?;
    let state = state.clone();
    tokio::spawn(async move {
        match run_with_timeout(&state, &run_id, &workflow, None, 0, &[]).await {
            Ok(Ok(_)) => {}
            Ok(Err(err)) => state.store.update_run_status(&run_id, "failed", Some(&err)),
            Err(err) => state.store.update_run_status(&run_id, "failed", Some(&err)),
        }
    });
    Ok(run)
}

pub async fn resume_workflow_run(
    state: &Arc<AppState>,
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

    if let Some(step) = state
        .store
        .get_run_steps(run_id)
        .into_iter()
        .rev()
        .find(|step| step.node_id == gate.node_id && step.status == "waiting")
    {
        state.store.update_step(
            step.id,
            "succeeded",
            Some(&serde_json::json!({
                "approved": true,
                "resolvedBy": resolved_by,
                "comment": comment,
            })),
            None,
        );
    }

    let Some(wf_record) = state
        .store
        .get_workflow_at_version(&run.workflow_id, run.workflow_version)
    else {
        return Err(format!(
            "Workflow \"{}\" version {} not found",
            run.workflow_id, run.workflow_version
        ));
    };
    let workflow = wf_record
        .get("workflow")
        .cloned()
        .unwrap_or(serde_json::Value::Null);
    state.store.update_run_status(run_id, "running", None);
    run_with_timeout(
        state,
        run_id,
        &workflow,
        Some(ResumePoint::After(&gate.node_id)),
        0,
        &[],
    )
    .await
    .map_err(|error| error)?
}

#[derive(Clone, Copy)]
enum ResumePoint<'a> {
    After(&'a str),
    At(&'a str),
}

async fn run_with_timeout(
    state: &Arc<AppState>,
    run_id: &str,
    workflow: &serde_json::Value,
    resume: Option<ResumePoint<'_>>,
    subflow_depth: usize,
    subflow_chain: &[String],
) -> Result<Result<RunRecord, String>, String> {
    let minutes = workflow["limits"]["max_run_minutes"]
        .as_u64()
        .unwrap_or(60)
        .clamp(1, 1440);
    match tokio::time::timeout(
        Duration::from_secs(minutes.saturating_mul(60)),
        run_from_node(
            state,
            run_id,
            workflow,
            resume,
            subflow_depth,
            subflow_chain,
        ),
    )
    .await
    {
        Ok(result) => Ok(result),
        Err(_) => {
            state
                .store
                .finish_running_steps(run_id, "failed", Some("Workflow run timed out"));
            Err("Workflow run timed out".to_string())
        }
    }
}

fn jsonata_options() -> EvaluatorOptions {
    EvaluatorOptions {
        timeout_ms: Some(500),
        max_stack_depth: Some(256),
        max_sequence_length: Some(100_000),
        ..EvaluatorOptions::default()
    }
}

fn eval_jsonata_value(
    expression: &str,
    context: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    let expression = JsonataExpression::compile_with_options(expression.trim(), jsonata_options())
        .map_err(|error| format!("Invalid JSONata expression: {error}"))?;
    let input = JValue::from(context.clone());
    let result = expression
        .evaluate(&input)
        .map_err(|error| format!("JSONata evaluation failed: {error}"))?;
    Ok(normalize_jsonata_value(serde_json::Value::from(&result)))
}

fn normalize_jsonata_value(value: serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Number(number) => {
            let Some(value) = number.as_f64() else {
                return serde_json::Value::Number(number);
            };
            if value.is_finite() && value.fract() == 0.0 {
                if let Ok(integer) = i64::try_from(value as i128) {
                    return serde_json::Value::Number(integer.into());
                }
            }
            serde_json::Value::Number(number)
        }
        serde_json::Value::Array(values) => {
            serde_json::Value::Array(values.into_iter().map(normalize_jsonata_value).collect())
        }
        serde_json::Value::Object(values) => serde_json::Value::Object(
            values
                .into_iter()
                .map(|(key, value)| (key, normalize_jsonata_value(value)))
                .collect(),
        ),
        other => other,
    }
}

fn render_template(template: &str, context: &serde_json::Value) -> Result<String, String> {
    let mut out = String::new();
    let mut rest = template;
    while let Some(start) = rest.find("{{") {
        out.push_str(&rest[..start]);
        let after_start = &rest[start + 2..];
        if let Some(end) = after_start.find("}}") {
            let expr = after_start[..end].trim();
            let value = eval_jsonata_value(expr, context)
                .map_err(|error| format!("Template {{{{ {expr} }}}}: {error}"))?;
            match value {
                serde_json::Value::Null => {}
                serde_json::Value::String(value) => out.push_str(&value),
                value => out.push_str(&value.to_string()),
            }
            rest = &after_start[end + 2..];
        } else {
            out.push_str(&rest[start..]);
            break;
        }
    }
    out.push_str(rest);
    Ok(out)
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
    state: &Arc<AppState>,
    run_id: &str,
    workflow: &serde_json::Value,
    resume: Option<ResumePoint<'_>>,
    subflow_depth: usize,
    subflow_chain: &[String],
) -> Result<RunRecord, String> {
    let runtime = WorkflowRuntime::new(
        state.clone(),
        run_id.to_string(),
        workflow.clone(),
        subflow_depth,
        subflow_chain.to_vec(),
    )
    .with_max_loops();
    let mut context = runtime.initial_context();
    let trigger = runtime
        .nodes
        .iter()
        .find(|node| node["type"].as_str() == Some("trigger"));
    let Some(trigger) = trigger else {
        runtime.fail_run("No trigger node in workflow");
        return runtime
            .state
            .store
            .get_run(run_id)
            .ok_or_else(|| "Run vanished".to_string());
    };
    let trigger_id = trigger["id"].as_str().unwrap_or("trigger").to_string();

    if resume.is_none()
        && runtime
            .state
            .store
            .get_run_steps(run_id)
            .iter()
            .all(|step| step.node_id != trigger_id)
    {
        let step_index = runtime.next_step_index();
        let trigger_output = serde_json::json!({ "payload": runtime.run_payload() });
        runtime.state.store.record_step(
            run_id,
            &trigger_id,
            step_index,
            "succeeded",
            &serde_json::json!({}),
            Some(&trigger_output),
        );
        set_node_output(&mut context, &trigger_id, trigger_output);
    }

    let result = match resume {
        Some(ResumePoint::After(after)) => runtime.execute_graph_path(after, context).await,
        Some(ResumePoint::At(node_id)) => {
            match record_and_execute_node(&runtime, node_id, &mut context, false).await {
                Ok(execution) => {
                    if let Some(terminal) = execution.terminal {
                        Ok(PathResult {
                            context,
                            terminal: Some(terminal),
                            last_output: execution.output,
                        })
                    } else {
                        runtime.execute_graph_path(node_id, context).await
                    }
                }
                Err(error) => Err(error),
            }
        }
        None => runtime.execute_graph_path(&trigger_id, context).await,
    };

    match result {
        Ok(result) => {
            let status = match result.terminal.unwrap_or(RunTerminal::Succeeded) {
                RunTerminal::Succeeded => "succeeded",
                RunTerminal::Failed => "failed",
                RunTerminal::Cancelled => "cancelled",
                RunTerminal::Waiting => "waiting",
            };
            runtime.state.store.update_run_status(run_id, status, None);
        }
        Err(error) => {
            if !runtime.is_cancelled() {
                runtime.fail_run(&error);
            }
        }
    }

    runtime
        .state
        .store
        .get_run(run_id)
        .ok_or_else(|| "Run vanished".to_string())
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
enum RunTerminal {
    Succeeded,
    Failed,
    Cancelled,
    Waiting,
}

struct NodeExec {
    output: serde_json::Value,
    terminal: Option<RunTerminal>,
}

impl NodeExec {
    fn done(output: serde_json::Value) -> Self {
        Self {
            output,
            terminal: None,
        }
    }

    fn terminal(output: serde_json::Value, terminal: RunTerminal) -> Self {
        Self {
            output,
            terminal: Some(terminal),
        }
    }
}

struct PathResult {
    context: serde_json::Value,
    terminal: Option<RunTerminal>,
    last_output: serde_json::Value,
}

struct WorkflowRuntime {
    state: Arc<AppState>,
    run_id: String,
    workflow: serde_json::Value,
    nodes: Vec<serde_json::Value>,
    edges: Vec<serde_json::Value>,
    node_map: HashMap<String, serde_json::Value>,
    deadline: std::time::Instant,
    step_counter: AtomicI64,
    max_loops: usize,
    subflow_depth: usize,
    subflow_chain: Vec<String>,
}

impl WorkflowRuntime {
    fn new(
        state: Arc<AppState>,
        run_id: String,
        mut workflow: serde_json::Value,
        subflow_depth: usize,
        mut subflow_chain: Vec<String>,
    ) -> Self {
        let retry = state.store.retry_config(&run_id);
        if let Some(nodes) = workflow["nodes"].as_array_mut() {
            for node in nodes.iter_mut().filter(|node| node["type"] == "agent") {
                if node["id"] == retry["resumed_node"] {
                    if let Some(model) = retry["agent_model"].as_str() {
                        node["model"] = serde_json::json!(model);
                        node["llm_provider"] = retry["llm_provider"].clone();
                    }
                    let prompt = node["prompt"].as_str().unwrap_or("");
                    node["prompt"] = serde_json::json!(format!(
                        "CONTINUATION AFTER A FAILED STEP: This is the same run, worktree, and branch. Inspect git status and git diff first, preserve partial edits, and complete the remaining work. Do not recreate the checkout or restart completed preparation steps.\n\n{prompt}"
                    ));
                }
            }
        }
        let nodes = workflow["nodes"].as_array().cloned().unwrap_or_default();
        let edges = workflow["edges"].as_array().cloned().unwrap_or_default();
        let node_map = nodes
            .iter()
            .filter_map(|node| node["id"].as_str().map(|id| (id.to_string(), node.clone())))
            .collect::<HashMap<_, _>>();
        if let Some(workflow_id) = workflow["id"].as_str() {
            if !subflow_chain.iter().any(|id| id == workflow_id) {
                subflow_chain.push(workflow_id.to_string());
            }
        }
        let existing_steps = state.store.get_run_steps(&run_id);
        let last_index = existing_steps
            .iter()
            .map(|step| step.step_index)
            .max()
            .unwrap_or(-1);
        let workflow_minutes = workflow["limits"]["max_run_minutes"]
            .as_u64()
            .unwrap_or(60)
            .clamp(1, 1440);
        Self {
            state,
            run_id,
            workflow,
            nodes,
            edges,
            node_map,
            deadline: std::time::Instant::now()
                + Duration::from_secs(workflow_minutes.saturating_mul(60)),
            step_counter: AtomicI64::new(last_index.saturating_add(1)),
            max_loops: 0,
            subflow_depth,
            subflow_chain,
        }
    }

    fn with_max_loops(mut self) -> Self {
        self.max_loops = self.workflow["limits"]["max_loops"]
            .as_u64()
            .unwrap_or(100)
            .clamp(1, 10_000) as usize;
        self
    }

    fn next_step_index(&self) -> i64 {
        self.step_counter.fetch_add(1, Ordering::Relaxed)
    }

    fn run_payload(&self) -> serde_json::Value {
        self.state
            .store
            .get_run(&self.run_id)
            .map(|run| run.trigger_payload)
            .unwrap_or_else(|| serde_json::json!({}))
    }

    fn initial_context(&self) -> serde_json::Value {
        let mut nodes = serde_json::Map::new();
        for step in self.state.store.get_run_steps(&self.run_id) {
            nodes.insert(step.node_id, serde_json::json!({ "output": step.output }));
        }
        serde_json::json!({
            "trigger": { "data": self.run_payload() },
            "nodes": nodes,
        })
    }

    fn is_cancelled(&self) -> bool {
        self.state
            .store
            .get_run(&self.run_id)
            .is_some_and(|run| run.status == "cancelled")
    }

    fn fail_run(&self, error: &str) {
        if self.is_cancelled() {
            return;
        }
        self.state
            .store
            .update_run_status(&self.run_id, "failed", Some(error));
    }

    async fn execute_graph_path(
        &self,
        current_node_id: &str,
        mut context: serde_json::Value,
    ) -> Result<PathResult, String> {
        let mut visits: HashMap<String, usize> = HashMap::new();
        let mut current = current_node_id.to_string();
        let mut last_output = serde_json::Value::Null;

        loop {
            if self.is_cancelled() {
                return Ok(PathResult {
                    context,
                    terminal: Some(RunTerminal::Cancelled),
                    last_output,
                });
            }
            let outgoing = self
                .edges
                .iter()
                .filter(|edge| edge["from"].as_str() == Some(current.as_str()))
                .collect::<Vec<_>>();
            if outgoing.is_empty() {
                return Ok(PathResult {
                    context,
                    terminal: None,
                    last_output,
                });
            }
            let source = self.node_map.get(&current);
            let Some(edge) = outgoing
                .into_iter()
                .find(|edge| edge_matches(edge, source, &context))
            else {
                return Ok(PathResult {
                    context,
                    terminal: None,
                    last_output,
                });
            };
            let Some(target_id) = edge["to"].as_str() else {
                return Err(format!("Edge from \"{current}\" has no target"));
            };
            if !self.node_map.contains_key(target_id) {
                return Err(format!("Target node \"{target_id}\" does not exist"));
            }
            let count = visits.entry(target_id.to_string()).or_insert(0);
            *count += 1;
            if *count > self.max_loops {
                return Err(format!(
                    "Node \"{target_id}\" exceeded the workflow loop limit of {}",
                    self.max_loops
                ));
            }
            let execution = record_and_execute_node(self, target_id, &mut context, false).await?;
            last_output = execution.output.clone();
            if let Some(terminal) = execution.terminal {
                return Ok(PathResult {
                    context,
                    terminal: Some(terminal),
                    last_output,
                });
            }
            current = target_id.to_string();
        }
    }

    async fn execute_path(
        &self,
        path: &[String],
        mut context: serde_json::Value,
        nested: bool,
    ) -> Result<PathResult, String> {
        if path.is_empty() {
            return Err("Execution path is empty".to_string());
        }
        let mut last_output = serde_json::Value::Null;
        for node_id in path {
            if self.is_cancelled() {
                return Ok(PathResult {
                    context,
                    terminal: Some(RunTerminal::Cancelled),
                    last_output,
                });
            }
            if !self.node_map.contains_key(node_id) {
                return Err(format!(
                    "Execution path references missing node \"{node_id}\""
                ));
            }
            let execution = record_and_execute_node(self, node_id, &mut context, nested).await?;
            last_output = execution.output.clone();
            if let Some(terminal) = execution.terminal {
                if nested && terminal == RunTerminal::Succeeded {
                    continue;
                }
                return Ok(PathResult {
                    context,
                    terminal: Some(terminal),
                    last_output,
                });
            }
        }
        Ok(PathResult {
            context,
            terminal: None,
            last_output,
        })
    }
}

async fn record_and_execute_node(
    runtime: &WorkflowRuntime,
    node_id: &str,
    context: &mut serde_json::Value,
    nested: bool,
) -> Result<NodeExec, String> {
    let step_index = runtime.next_step_index();
    let step_id = runtime.state.store.record_step(
        &runtime.run_id,
        node_id,
        step_index,
        "running",
        context,
        None,
    );
    match execute_node(runtime, node_id, context, nested, step_id).await {
        Ok(execution) => {
            let status = match execution.terminal {
                Some(RunTerminal::Waiting) => "waiting",
                Some(RunTerminal::Cancelled) => "cancelled",
                _ => "succeeded",
            };
            runtime
                .state
                .store
                .update_step(step_id, status, Some(&execution.output), None);
            set_node_output(context, node_id, execution.output.clone());
            Ok(execution)
        }
        Err(error) => {
            let status = if runtime.is_cancelled() {
                "cancelled"
            } else {
                "failed"
            };
            runtime
                .state
                .store
                .update_step(step_id, status, None, Some(&error));
            Err(format!("Error in node \"{node_id}\": {error}"))
        }
    }
}

fn execute_node<'a>(
    runtime: &'a WorkflowRuntime,
    node_id: &'a str,
    context: &'a serde_json::Value,
    nested: bool,
    step_id: i64,
) -> BoxFuture<'a, Result<NodeExec, String>> {
    async move {
        let node = runtime
            .node_map
            .get(node_id)
            .ok_or_else(|| format!("Node \"{node_id}\" does not exist"))?;
        let node_type = node["type"].as_str().unwrap_or("");
        match node_type {
            "trigger" => Ok(NodeExec::done(context["trigger"]["data"].clone())),
            "workspace" | "worktree" => {
                let rendered = render_value(node, context)?;
                let output = if node_type == "workspace" {
                    crate::workflow_git::resolve_workspace(&runtime.state, &rendered).await?
                } else {
                    let from = rendered["workspace_from"].as_str().unwrap_or("");
                    let source = &context["nodes"][from]["output"];
                    let requested_pr = &rendered["pull_number"];
                    let pr = if !requested_pr.is_null() && requested_pr != "" {
                        let number = requested_pr
                            .as_u64()
                            .or_else(|| requested_pr.as_str()?.parse().ok())
                            .filter(|n| *n > 0)
                            .ok_or("Worktree pull_number must be a positive PR number")?;
                        let repo = source["repository"]
                            .as_str()
                            .ok_or("Missing workspace repository")?;
                        runtime.state.store.claim_resource(
                            &runtime.run_id,
                            &format!("github:pr:{}#{number}", repo.to_lowercase()),
                        )?;
                        Some(crate::workflow_github::pr_snapshot(
                            repo,
                            &crate::workflow_github::pull_request(repo, number).await?,
                        )?)
                    } else {
                        None
                    };
                    crate::workflow_git::create_worktree(
                        &runtime.state.data_dir,
                        &runtime.run_id,
                        node_id,
                        source,
                        pr.as_ref(),
                    )
                    .await?
                };
                Ok(NodeExec::done(output))
            }
            "const" => Ok(NodeExec::done(render_value(&node["values"], context)?)),
            "condition" => {
                let expression = node["expr"].as_str().unwrap_or("true");
                let result = eval_condition(expression, context)?;
                Ok(NodeExec::done(serde_json::json!({
                    "result": result
                })))
            }
            "llm" => {
                let prompt = render_template(node["prompt"].as_str().unwrap_or(""), context)?;
                let system =
                    render_template(node["system_prompt"].as_str().unwrap_or(""), context)?;
                let result = match runtime.state.providers.resolve(node["provider"].as_str()) {
                    Ok(Some(provider)) => provider.complete(node, &prompt, &system).await,
                    Ok(None) => Err("Configure an LLM provider in Settings first".to_string()),
                    Err(error) => Err(error),
                }?;
                Ok(NodeExec::done(result))
            }
            "agent" => execute_agent_node(runtime, node, context, step_id).await,
            "action" => {
                let params =
                    render_value(node.get("with").unwrap_or(&serde_json::json!({})), context)?;
                let cwd = crate::workflow_git::referenced_cwd(node, context)?;
                let binding = worktree_binding(runtime, node, context);
                let _lock = if let Some(binding) = binding {
                    let cwd = crate::workflow_git::verify_binding(binding, &runtime.run_id).await?;
                    Some(crate::workflow_git::lock_worktree(&cwd).await)
                } else {
                    None
                };
                if let Some(binding) = binding {
                    crate::workflow_git::verify_binding(binding, &runtime.run_id).await?;
                }
                let connector = node["connector"].as_str().unwrap_or("");
                let action = node["action"].as_str().unwrap_or("");
                if let Some(binding) = binding {
                    if connector == "github"
                        && matches!(action, "pull_request.get" | "pull_request.create")
                    {
                        if params["repo"] != binding["repository"] {
                            return Err(
                                "PR action repository does not match the bound worktree".into()
                            );
                        }
                        if action == "pull_request.create"
                            && (params["head"] != binding["push_branch"]
                                || params["base"] != binding["base_branch"])
                        {
                            return Err(
                                "PR creation branches do not match the bound worktree".into()
                            );
                        }
                    }
                }
                let mut output = if connector == "git" && action == "publish" {
                    crate::workflow_git::publish(
                        cwd.as_deref().ok_or("Publish requires workspace_from")?,
                        &params,
                        binding.ok_or("Publish requires a worktree bound to this run")?,
                    )
                    .await?
                } else {
                    execute_connector_action(
                        &runtime.state.data_dir,
                        connector,
                        action,
                        &params,
                        cwd.as_deref(),
                    )
                    .await?
                };
                if let Some(binding) = binding {
                    crate::workflow_git::verify_binding(binding, &runtime.run_id).await?;
                    if connector == "github"
                        && matches!(action, "pull_request.get" | "pull_request.create")
                    {
                        let repo = binding["repository"]
                            .as_str()
                            .ok_or("Missing worktree repository")?;
                        if params["repo"].as_str() != Some(repo) {
                            return Err(
                                "PR action repository does not match the bound worktree".into()
                            );
                        }
                        let snapshot = if action == "pull_request.get" {
                            output.clone()
                        } else {
                            crate::workflow_github::pr_snapshot(
                                repo,
                                &crate::workflow_github::pull_request(
                                    repo,
                                    output["number"].as_u64().ok_or("Missing PR number")?,
                                )
                                .await?,
                            )?
                        };
                        let snapshot =
                            crate::workflow_git::verify_pr_binding(binding, &snapshot).await?;
                        if action == "pull_request.get" {
                            output = snapshot.clone();
                        }
                        let number = snapshot["number"].as_u64().ok_or("Missing PR number")?;
                        runtime.state.store.claim_resource(
                            &runtime.run_id,
                            &format!("github:pr:{}#{number}", repo.to_lowercase()),
                        )?;
                    }
                }
                Ok(NodeExec::done(output))
            }
            "gate" if nested => Err(
                "Approval gates inside loop, parallel, or subflow paths must be top-level"
                    .to_string(),
            ),
            "gate" => {
                let prompt = render_template(
                    node["prompt"]
                        .as_str()
                        .unwrap_or("Approval required to proceed"),
                    context,
                )?;
                let channel = node["channel"].as_str().unwrap_or("inbox");
                let gate_id =
                    runtime
                        .state
                        .store
                        .create_gate(&runtime.run_id, node_id, &prompt, channel);
                Ok(NodeExec::terminal(
                    serde_json::json!({ "gateId": gate_id }),
                    RunTerminal::Waiting,
                ))
            }
            "end" => {
                let output = render_value(
                    node.get("output")
                        .unwrap_or(&serde_json::json!({ "success": true })),
                    context,
                )?;
                let terminal = match node["status"].as_str().unwrap_or("success") {
                    "failed" => RunTerminal::Failed,
                    "cancelled" => RunTerminal::Cancelled,
                    _ => RunTerminal::Succeeded,
                };
                if let Some(config) = node.get("http_response") {
                    if !nested && terminal != RunTerminal::Cancelled {
                        let headers = config
                            .get("headers")
                            .map(|headers| render_value(headers, context))
                            .transpose()?;
                        let response = crate::workflow_http::EndResponse::new(
                            config,
                            headers.as_ref(),
                            &output,
                            terminal == RunTerminal::Failed,
                        )?;
                        runtime
                            .state
                            .store
                            .set_http_run_response(&runtime.run_id, &response)
                            .map_err(|error| error.to_string())?;
                    }
                }
                Ok(NodeExec::terminal(output, terminal))
            }
            "wait" => execute_wait_node(runtime, node, context).await,
            "code" => execute_code_node(node, context).await,
            "loop" => execute_loop_node(runtime, node, context).await,
            "parallel" => execute_parallel_node(runtime, node, context).await,
            "subflow" => execute_subflow_node(runtime, node, context).await,
            other => Err(format!(
                "Node type '{other}' is not supported by this backend"
            )),
        }
    }
    .boxed()
}

fn worktree_binding<'a>(
    runtime: &WorkflowRuntime,
    node: &serde_json::Value,
    context: &'a serde_json::Value,
) -> Option<&'a serde_json::Value> {
    let from = node["workspace_from"].as_str()?;
    (runtime.node_map.get(from)?["type"] == "worktree").then(|| &context["nodes"][from]["output"])
}

async fn execute_agent_node(
    runtime: &WorkflowRuntime,
    node: &serde_json::Value,
    context: &serde_json::Value,
    step_id: i64,
) -> Result<NodeExec, String> {
    let prompt = render_template(node["prompt"].as_str().unwrap_or(""), context)?;
    let engine = node["provider"].as_str().unwrap_or("codex");
    let computer_use = node["computer_use"].as_str().unwrap_or("none");
    let cwd = crate::workflow_git::referenced_cwd(node, context)?
        .unwrap_or_else(|| runtime.state.root_dir.clone());
    let binding = worktree_binding(runtime, node, context);
    let _lock = if binding.is_some() {
        Some(tokio::select! {
            lock = crate::workflow_git::lock_worktree(&cwd) => lock,
            error = async {
                loop {
                    if let Err(error) = wait_for_agent_capacity(runtime).await {
                        break error;
                    }
                }
            } => return Err(error),
        })
    } else {
        None
    };
    if let Some(binding) = binding {
        crate::workflow_git::verify_binding(binding, &runtime.run_id).await?;
    }
    let read_only = node["read_only"] == true;
    let before = if read_only {
        Some(crate::workflow_git::review_fingerprint(&cwd).await?)
    } else {
        None
    };
    let deadline = Duration::from_secs(
        node["budget"]["max_minutes"]
            .as_u64()
            .unwrap_or(30)
            .saturating_mul(60),
    );
    let max_retries = node["budget"]["max_retries"].as_u64().unwrap_or(0);
    if max_retries > 3 {
        return Err("Agent budget.max_retries must be between 0 and 3".into());
    }
    let output = retry_agent_timeouts(max_retries, |attempt| {
        let prompt = if attempt == 0 {
            prompt.clone()
        } else {
            format!(
                "{prompt}\n\nCONTINUATION {attempt}/{max_retries}: Your previous attempt reached its time limit and has been stopped. You are in the SAME worktree on the SAME branch. Inspect git status and git diff first; preserve and complete existing edits. Do not restart research or recreate the worktree. Focus on finishing the requested change and returning the required final result. Downstream workflow nodes run verification before publishing."
            )
        };
        let cwd = &cwd;
        async move {
            if runtime.is_cancelled() {
                return Err("Workflow run cancelled".into());
            }
            if let Some(binding) = binding {
                crate::workflow_git::verify_binding(binding, &runtime.run_id).await?;
            }
            let desktop = if computer_use != "none"
                && !matches!(engine, "agy" | "simulate")
                && std::env::var("WORKFLOW_AGENT_SIMULATE").as_deref() != Ok("1")
            {
                loop {
                    match crate::cua::allocate_desktop(&runtime.state.data_dir).await? {
                        crate::cua::DesktopAllocation::Reserved(lease) => {
                            break Some(lease);
                        }
                        crate::cua::DesktopAllocation::Offline => return Err("No TryCua desktop is ready. Start a desktop from the app and retry.".into()),
                        crate::cua::DesktopAllocation::Busy => {
                            runtime.state.store.update_step(step_id, "waiting", Some(&serde_json::json!({
                                "status":"queued", "reason":"Waiting for an available workflow desktop"
                            })), None);
                            wait_for_agent_capacity(runtime).await?;
                            tokio::time::sleep(Duration::from_millis(750)).await;
                        }
                    }
                }
            } else {
                None
            };
            let _slot = acquire_workflow_agent_slot(runtime, node, step_id).await?;
            if let Some(binding) = binding {
                crate::workflow_git::verify_binding(binding, &runtime.run_id).await?;
            }
            // Leave time for ACP teardown before the outer run deadline.
            let remaining = runtime
                .deadline
                .saturating_duration_since(std::time::Instant::now())
                .saturating_sub(Duration::from_secs(15));
            if remaining.is_zero() {
                return Err("Workflow time budget exhausted; agent changes remain in its worktree".into());
            }
            run_acp_agent_step(
                &runtime.state.data_dir,
                engine,
                &prompt,
                desktop.as_ref(),
                &runtime.state.providers,
                node["llm_provider"].as_str(),
                node["model"].as_str(),
                cwd,
                deadline.min(remaining),
                async {
                    loop {
                        if runtime.is_cancelled() {
                            return;
                        }
                        tokio::time::sleep(Duration::from_millis(250)).await;
                    }
                },
            )
            .await
        }
    })
    .await
    .map_err(|error| {
        if error == crate::acp::AGENT_STEP_TIMEOUT {
            format!(
                "Agent step timed out after {} attempt(s) of up to {} minutes; changes retained in {}. Adjust budget.max_minutes or budget.max_retries to continue.",
                max_retries + 1,
                deadline.as_secs() / 60,
                cwd.display()
            )
        } else {
            error
        }
    })?;
    if let Some(binding) = binding {
        crate::workflow_git::verify_binding(binding, &runtime.run_id).await?;
    }
    if let Some(before) = before {
        let after = crate::workflow_git::review_fingerprint(&cwd).await?;
        if before != after {
            return Err("Read-only review changed the checkout; refusing to continue".into());
        }
    }
    Ok(NodeExec::done(output))
}

async fn wait_for_agent_capacity(runtime: &WorkflowRuntime) -> Result<(), String> {
    if runtime.is_cancelled() {
        return Err("Workflow run cancelled".into());
    }
    if std::time::Instant::now() >= runtime.deadline {
        return Err("Workflow timed out while waiting for an agent slot".into());
    }
    tokio::time::sleep(Duration::from_millis(250)).await;
    Ok(())
}

async fn acquire_workflow_agent_slot(
    runtime: &WorkflowRuntime,
    node: &serde_json::Value,
    step_id: i64,
) -> Result<crate::workflow_agent_queue::AgentTicket, String> {
    let ticket = crate::workflow_agent_queue::AgentTicket::enqueue(
        runtime.state.store.clone(),
        &runtime.state.data_dir,
        &runtime.run_id,
        node["id"].as_str().unwrap_or("agent"),
    )?;
    let mut previous = None;
    loop {
        if runtime.is_cancelled() {
            return Err("Workflow run cancelled".into());
        }
        let (acquired, position, capacity) = ticket.try_acquire()?;
        if acquired {
            runtime.state.store.update_step(
                step_id,
                "running",
                Some(&serde_json::json!({
                    "status":"running", "agent_limit":capacity
                })),
                None,
            );
            return Ok(ticket);
        }
        if previous != Some((position, capacity)) {
            runtime.state.store.update_step(
                step_id,
                "waiting",
                Some(&serde_json::json!({
                    "status":"queued", "reason":"Waiting for a workflow agent slot",
                    "queue_position":position, "agent_limit":capacity
                })),
                None,
            );
            previous = Some((position, capacity));
        }
        wait_for_agent_capacity(runtime).await?;
    }
}

async fn retry_agent_timeouts<T, F, Fut>(max_retries: u64, mut attempt: F) -> Result<T, String>
where
    F: FnMut(u64) -> Fut,
    Fut: std::future::Future<Output = Result<T, String>>,
{
    for index in 0..=max_retries {
        match attempt(index).await {
            Err(error) if error == crate::acp::AGENT_STEP_TIMEOUT && index < max_retries => {}
            result => return result,
        }
    }
    unreachable!("At least one agent attempt always runs")
}

async fn execute_wait_node(
    runtime: &WorkflowRuntime,
    node: &serde_json::Value,
    context: &serde_json::Value,
) -> Result<NodeExec, String> {
    let duration_text = node["duration"].as_str().unwrap_or("").trim();
    let until_text = node["until"].as_str().unwrap_or("").trim();
    let target = if !duration_text.is_empty() {
        let rendered = render_template(duration_text, context)?;
        let duration = parse_duration(&rendered)?;
        std::time::Instant::now()
            .checked_add(duration)
            .ok_or("Wait duration is too large")?
    } else if !until_text.is_empty() {
        let rendered = render_template(until_text, context)?;
        let timestamp = chrono::DateTime::parse_from_rfc3339(rendered.trim())
            .map_err(|error| format!("Wait until must be an ISO-8601 timestamp: {error}"))?
            .with_timezone(&chrono::Utc);
        let delta_ms = timestamp
            .signed_duration_since(chrono::Utc::now())
            .num_milliseconds()
            .max(0) as u64;
        std::time::Instant::now()
            .checked_add(Duration::from_millis(delta_ms))
            .ok_or("Wait timestamp is too far in the future")?
    } else {
        return Err("Wait node requires duration or until".to_string());
    };

    let now = std::time::Instant::now();
    if target > runtime.deadline {
        return Err("Wait would exceed the workflow run deadline".to_string());
    }
    let mut remaining = target.saturating_duration_since(now);
    while !remaining.is_zero() {
        if runtime.is_cancelled() {
            return Ok(NodeExec::terminal(
                serde_json::json!({ "cancelled": true }),
                RunTerminal::Cancelled,
            ));
        }
        let slice = remaining.min(Duration::from_secs(1));
        tokio::time::sleep(slice).await;
        remaining = remaining.saturating_sub(slice);
    }
    Ok(NodeExec::done(serde_json::json!({
        "waited_ms": target.saturating_duration_since(now).as_millis()
    })))
}

fn parse_duration(value: &str) -> Result<Duration, String> {
    let trimmed = value.trim().to_ascii_lowercase();
    if trimmed.is_empty() {
        return Err("Duration is required".to_string());
    }
    let split_at = trimmed
        .find(|character: char| !(character.is_ascii_digit() || character == '.'))
        .unwrap_or(trimmed.len());
    let number = trimmed[..split_at]
        .parse::<f64>()
        .map_err(|_| format!("Invalid duration \"{value}\""))?;
    if !number.is_finite() || number < 0.0 {
        return Err(format!("Invalid duration \"{value}\""));
    }
    let multiplier_ms = match trimmed[split_at..].trim() {
        "" | "s" => 1_000.0,
        "ms" => 1.0,
        "m" => 60_000.0,
        "h" => 3_600_000.0,
        "d" => 86_400_000.0,
        unit => return Err(format!("Unsupported duration unit \"{unit}\"")),
    };
    Ok(Duration::from_millis(
        (number * multiplier_ms).round() as u64
    ))
}

async fn execute_code_node(
    node: &serde_json::Value,
    context: &serde_json::Value,
) -> Result<NodeExec, String> {
    let code = node["code"].as_str().unwrap_or("").trim();
    if code.is_empty() {
        return Err("Code script cannot be empty".to_string());
    }
    let language = node["language"].as_str().unwrap_or("javascript");
    let timeout = Duration::from_millis(
        node["timeout_ms"]
            .as_u64()
            .unwrap_or(5_000)
            .clamp(1, 3_600_000),
    );
    let output = tokio::time::timeout(timeout, async {
        let input = serde_json::to_string(context).map_err(|error| error.to_string())?;
        match language {
            "javascript" | "js" => {
                let bindings = context
                    .as_object()
                    .into_iter()
                    .flat_map(|values| values.keys())
                    .filter(|name| is_js_binding_name(name))
                    .map(|name| {
                        format!(
                            "const {name} = __zcInput[{}];",
                            serde_json::to_string(name).unwrap_or_else(|_| "\"\"".into())
                        )
                    })
                    .collect::<Vec<_>>()
                    .join("\n");
                let script = format!(
                    r#"import {{ readFileSync }} from "node:fs";
const __zcInput = JSON.parse(readFileSync(0, "utf8"));
const $input = __zcInput;
{bindings}
const env = process.env;
const __zcMain = async () => {{
{code}
}};
const __zcResult = await __zcMain();
process.stdout.write(JSON.stringify(__zcResult ?? null));
"#
                );
                let mut command = Command::new("node");
                command.args(["--input-type=module", "-e", &script]);
                let output = run_command_with_input(command, &input).await?;
                if !output.status.success() {
                    return Err(format!(
                        "JavaScript exited with {}: {}",
                        output.status,
                        String::from_utf8_lossy(&output.stderr).trim()
                    ));
                }
                let stdout = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if stdout.is_empty() {
                    Ok(serde_json::Value::Null)
                } else {
                    serde_json::from_str(&stdout).or_else(|_| {
                        Ok(serde_json::json!({
                            "text": stdout,
                            "stderr": String::from_utf8_lossy(&output.stderr),
                        }))
                    })
                }
            }
            "bash" | "shell" => {
                let mut command = Command::new("sh");
                command.args(["-lc", code]);
                let output = run_command_with_input(command, &input).await?;
                let result = serde_json::json!({
                    "exitCode": output.status.code().unwrap_or(-1),
                    "stdout": String::from_utf8_lossy(&output.stdout),
                    "stderr": String::from_utf8_lossy(&output.stderr),
                });
                if output.status.success() {
                    Ok(result)
                } else {
                    Err(format!(
                        "Bash exited with {}: {}",
                        output.status, result["stderr"]
                    ))
                }
            }
            other => Err(format!(
                "Code node language \"{other}\" is unsupported; use javascript or bash"
            )),
        }
    })
    .await
    .map_err(|_| "Code node timed out".to_string())??;
    Ok(NodeExec::done(output))
}

fn is_js_binding_name(name: &str) -> bool {
    let mut characters = name.chars();
    let Some(first) = characters.next() else {
        return false;
    };
    if !(first.is_ascii_alphabetic() || first == '_' || first == '$')
        || !characters.all(|character| {
            character.is_ascii_alphanumeric() || character == '_' || character == '$'
        })
    {
        return false;
    }
    !matches!(
        name,
        "await"
            | "break"
            | "case"
            | "catch"
            | "class"
            | "const"
            | "continue"
            | "debugger"
            | "default"
            | "delete"
            | "do"
            | "else"
            | "enum"
            | "export"
            | "extends"
            | "false"
            | "finally"
            | "for"
            | "function"
            | "if"
            | "implements"
            | "import"
            | "in"
            | "instanceof"
            | "interface"
            | "let"
            | "new"
            | "null"
            | "package"
            | "private"
            | "protected"
            | "public"
            | "return"
            | "static"
            | "super"
            | "switch"
            | "this"
            | "throw"
            | "true"
            | "try"
            | "typeof"
            | "var"
            | "void"
            | "while"
            | "with"
            | "yield"
    )
}

async fn run_command_with_input(
    mut command: Command,
    input: &str,
) -> Result<std::process::Output, String> {
    use std::process::Stdio;
    command
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    let mut child = command.spawn().map_err(|error| error.to_string())?;
    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(input.as_bytes())
            .await
            .map_err(|error| error.to_string())?;
    }
    child
        .wait_with_output()
        .await
        .map_err(|error| error.to_string())
}

async fn execute_loop_node(
    runtime: &WorkflowRuntime,
    node: &serde_json::Value,
    context: &serde_json::Value,
) -> Result<NodeExec, String> {
    let expression = node["over"]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .ok_or("Loop node requires an array expression in over")?;
    let items = resolve_array_expression(expression, context)?;
    let max_iterations = node["max_iterations"]
        .as_u64()
        .unwrap_or(runtime.max_loops as u64)
        .clamp(1, 10_000) as usize;
    if items.len() > max_iterations {
        return Err(format!(
            "Loop has {} items but max_iterations is {max_iterations}",
            items.len()
        ));
    }
    let body = node["body"]
        .as_array()
        .map(|values| {
            values
                .iter()
                .filter_map(|value| value.as_str().map(str::to_string))
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if body.is_empty() {
        return Err("Loop node requires a non-empty body node path".to_string());
    }
    let item_name = node["as"]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .unwrap_or("item");
    let total = items.len();
    let mut iteration_context = context.clone();
    let mut results = Vec::with_capacity(total);

    for (index, item) in items.into_iter().enumerate() {
        let mut item_context = iteration_context.clone();
        item_context[item_name] = item.clone();
        item_context["loop"] = serde_json::json!({
            "index": index,
            "index1": index + 1,
            "total": total,
            "item": item,
        });
        let path_result = runtime.execute_path(&body, item_context, true).await?;
        iteration_context["nodes"] = path_result.context["nodes"].clone();
        results.push(serde_json::json!({
            "index": index,
            "index1": index + 1,
            "item": item,
            "output": path_result.last_output,
        }));
        if let Some(terminal) = path_result.terminal {
            if terminal != RunTerminal::Succeeded {
                return Ok(NodeExec::terminal(
                    serde_json::json!({ "results": results }),
                    terminal,
                ));
            }
        }
    }

    Ok(NodeExec::done(serde_json::json!({
        "count": results.len(),
        "results": results,
        "results_only": results.iter().map(|result| result["output"].clone()).collect::<Vec<_>>(),
    })))
}

fn resolve_array_expression(
    expression: &str,
    context: &serde_json::Value,
) -> Result<Vec<serde_json::Value>, String> {
    if let Some(value) = lookup_path(context, expression.trim()) {
        return value
            .as_array()
            .cloned()
            .ok_or_else(|| format!("Expression \"{expression}\" did not resolve to an array"));
    }
    let rendered = render_template(expression, context)?;
    let parsed = serde_json::from_str::<serde_json::Value>(&rendered)
        .map_err(|_| format!("Loop expression \"{expression}\" did not resolve to an array"))?;
    parsed
        .as_array()
        .cloned()
        .ok_or_else(|| format!("Loop expression \"{expression}\" did not resolve to an array"))
}

async fn execute_parallel_node(
    runtime: &WorkflowRuntime,
    node: &serde_json::Value,
    context: &serde_json::Value,
) -> Result<NodeExec, String> {
    let branches = parallel_branches(node)?;
    let join = node["join"].as_str().unwrap_or("all");
    let mut pending = FuturesUnordered::new();
    for (index, branch) in branches.iter().cloned().enumerate() {
        let branch_context = context.clone();
        let future: BoxFuture<'_, (usize, Result<PathResult, String>)> = async move {
            let result = runtime.execute_path(&branch, branch_context, true).await;
            (index, result)
        }
        .boxed();
        pending.push(future);
    }

    let mut successes = Vec::new();
    let mut failures = Vec::new();
    while let Some((index, result)) = pending.next().await {
        match result {
            Ok(path)
                if path.terminal.unwrap_or(RunTerminal::Succeeded) == RunTerminal::Succeeded =>
            {
                successes.push((index, path));
                if join == "any" {
                    break;
                }
            }
            Ok(path) => {
                failures.push((
                    index,
                    format!(
                        "Branch ended with {:?}",
                        path.terminal.unwrap_or(RunTerminal::Failed)
                    ),
                ));
            }
            Err(error) => failures.push((index, error)),
        }
    }
    if join == "any" {
        drop(pending);
        runtime.state.store.finish_running_steps(
            &runtime.run_id,
            "skipped",
            Some("Skipped after parallel Join Any completed"),
        );
    }
    successes.sort_by_key(|(index, _)| *index);
    failures.sort_by_key(|(index, _)| *index);
    if successes.is_empty() {
        return Err(format!("All parallel branches failed: {failures:?}"));
    }
    if join == "all" && !failures.is_empty() {
        return Err(format!("Parallel branches failed: {failures:?}"));
    }

    let mut merged_context = context.clone();
    let mut branch_outputs = Vec::new();
    for (index, path) in &successes {
        merge_node_context(&mut merged_context, &path.context)?;
        branch_outputs.push(serde_json::json!({
            "branch": index,
            "output": path.last_output,
        }));
    }
    Ok(NodeExec::done(serde_json::json!({
        "join": join,
        "completed": successes.len(),
        "branches": branch_outputs,
    })))
}

fn parallel_branches(node: &serde_json::Value) -> Result<Vec<Vec<String>>, String> {
    let branches = node["branches"]
        .as_array()
        .map(|branches| {
            branches
                .iter()
                .map(|branch| {
                    branch
                        .as_array()
                        .map(|path| {
                            path.iter()
                                .filter_map(|value| value.as_str().map(str::to_string))
                                .collect::<Vec<_>>()
                        })
                        .unwrap_or_default()
                })
                .collect::<Vec<_>>()
        })
        .unwrap_or_default();
    if branches.len() < 2 || branches.iter().any(Vec::is_empty) {
        return Err("Parallel node requires at least two non-empty branches".to_string());
    }
    Ok(branches)
}

fn merge_node_context(
    target: &mut serde_json::Value,
    source: &serde_json::Value,
) -> Result<(), String> {
    let Some(target_nodes) = target
        .get_mut("nodes")
        .and_then(|value| value.as_object_mut())
    else {
        return Err("Runtime context is missing its nodes object".to_string());
    };
    if let Some(source_nodes) = source["nodes"].as_object() {
        for (node_id, output) in source_nodes {
            target_nodes.insert(node_id.clone(), output.clone());
        }
    }
    Ok(())
}

async fn execute_subflow_node(
    runtime: &WorkflowRuntime,
    node: &serde_json::Value,
    context: &serde_json::Value,
) -> Result<NodeExec, String> {
    if runtime.subflow_depth >= 8 {
        return Err("Subflow nesting limit of 8 exceeded".to_string());
    }
    let workflow_id = render_template(node["workflow_id"].as_str().unwrap_or(""), context)?;
    if workflow_id.trim().is_empty() {
        return Err("Subflow workflow_id is required".to_string());
    }
    if runtime
        .subflow_chain
        .iter()
        .any(|id| id == workflow_id.trim())
    {
        return Err(format!(
            "Subflow cycle detected: {} -> {workflow_id}",
            runtime.subflow_chain.join(" -> ")
        ));
    }
    let version_value = node
        .get("version")
        .cloned()
        .unwrap_or(serde_json::json!("latest"));
    let record = match version_value {
        serde_json::Value::Number(number) => {
            let version = number
                .as_i64()
                .ok_or("Subflow version must be a positive integer")?;
            runtime
                .state
                .store
                .get_workflow_at_version(workflow_id.trim(), version)
        }
        serde_json::Value::String(value) if value != "latest" => {
            let version = value
                .parse::<i64>()
                .map_err(|_| "Subflow version must be latest or a positive integer")?;
            runtime
                .state
                .store
                .get_workflow_at_version(workflow_id.trim(), version)
        }
        _ => runtime.state.store.get_workflow(workflow_id.trim()),
    }
    .ok_or_else(|| format!("Subflow workflow \"{workflow_id}\" was not found"))?;
    let child_workflow = record["workflow"].clone();
    let child_version = record["version"]
        .as_i64()
        .ok_or("Subflow version missing")?;
    let payload = render_value(node.get("with").unwrap_or(&serde_json::json!({})), context)?;
    let child_run_id = runtime.state.store.create_claimed_run(
        workflow_id.trim(),
        child_version,
        &format!(
            "subflow:{}:{}",
            runtime.run_id,
            node["id"].as_str().unwrap_or("unknown")
        ),
        &payload,
        None,
        false,
    )?;
    let mut next_chain = runtime.subflow_chain.clone();
    next_chain.push(workflow_id.trim().to_string());
    let child_result = run_with_timeout(
        &runtime.state,
        &child_run_id,
        &child_workflow,
        None,
        runtime.subflow_depth + 1,
        &next_chain,
    )
    .await;
    let child_run = match child_result {
        Ok(Ok(run)) => run,
        Ok(Err(error)) | Err(error) => {
            runtime
                .state
                .store
                .update_run_status(&child_run_id, "failed", Some(&error));
            return Err(format!("Subflow failed: {error}"));
        }
    };
    if child_run.status == "waiting" {
        return Err(format!(
            "Subflow {} is waiting for approval; resolve its gate and rerun the parent",
            child_run_id
        ));
    }
    if child_run.status != "succeeded" {
        return Err(format!(
            "Subflow {} finished with status {}: {}",
            child_run_id,
            child_run.status,
            child_run.error.unwrap_or_default()
        ));
    }
    let child_output = runtime
        .state
        .store
        .get_run_steps(&child_run_id)
        .into_iter()
        .rev()
        .find(|step| !step.output.is_null())
        .map(|step| step.output)
        .unwrap_or(serde_json::Value::Null);
    Ok(NodeExec::done(serde_json::json!({
        "runId": child_run_id,
        "workflowId": workflow_id,
        "version": child_version,
        "status": "succeeded",
        "output": child_output,
    })))
}

fn set_node_output(context: &mut serde_json::Value, node_id: &str, output: serde_json::Value) {
    if !context.get("nodes").is_some_and(|value| value.is_object()) {
        context["nodes"] = serde_json::json!({});
    }
    context["nodes"][node_id] = serde_json::json!({ "output": output });
}

fn render_value(
    value: &serde_json::Value,
    context: &serde_json::Value,
) -> Result<serde_json::Value, String> {
    match value {
        serde_json::Value::String(s) => Ok(serde_json::json!(render_template(s, context)?)),
        serde_json::Value::Array(values) => Ok(serde_json::Value::Array(
            values
                .iter()
                .map(|value| render_value(value, context))
                .collect::<Result<_, _>>()?,
        )),
        serde_json::Value::Object(values) => Ok(serde_json::Value::Object(
            values
                .iter()
                .map(|(key, value)| Ok((key.clone(), render_value(value, context)?)))
                .collect::<Result<_, String>>()?,
        )),
        other => Ok(other.clone()),
    }
}

fn edge_matches(
    edge: &serde_json::Value,
    source: Option<&serde_json::Value>,
    context: &serde_json::Value,
) -> bool {
    let when = edge["when"].as_str().unwrap_or("");
    let handle = edge["sourceHandle"].as_str().unwrap_or("");
    if let Some(source) = source.filter(|n| n["type"] == "condition") {
        let branch = if handle == "true" || handle == "false" {
            handle
        } else {
            when
        };
        if branch == "true" || branch == "false" {
            let id = source["id"].as_str().unwrap_or("");
            return context["nodes"][id]["output"]["result"].as_bool() == Some(branch == "true");
        }
    }
    when.is_empty() || eval_simple_condition(when, context)
}

fn eval_simple_condition(expr: &str, context: &serde_json::Value) -> bool {
    eval_condition(expr, context).unwrap_or(false)
}

fn eval_condition(expr: &str, context: &serde_json::Value) -> Result<bool, String> {
    let trimmed = expr.trim();
    if trimmed == "true" {
        return Ok(true);
    }
    if trimmed == "false" {
        return Ok(false);
    }
    let result = eval_jsonata_value(&format!("$boolean(({trimmed}))"), context)?;
    result
        .as_bool()
        .ok_or_else(|| "Condition did not evaluate to a boolean".to_string())
}

async fn execute_connector_action(
    data_dir: &Path,
    connector: &str,
    action: &str,
    params: &serde_json::Value,
    cwd: Option<&Path>,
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
            let cmd = params.get("command").and_then(|v| v.as_str()).unwrap_or("");
            if cmd.trim().is_empty() {
                return Err("Shell command is required".into());
            }
            let mut process = Command::new("sh");
            process.args(["-lc", cmd]).kill_on_drop(true);
            if let Some(cwd) = cwd {
                process.current_dir(cwd);
            } else if let Some(cwd) = params["cwd"].as_str().filter(|v| !v.is_empty()) {
                process.current_dir(cwd);
            }
            let vars = if let Some(raw) = params["env"].as_str().filter(|s| !s.trim().is_empty()) {
                serde_json::from_str::<serde_json::Value>(raw)
                    .map_err(|_| "Shell environment must be a JSON object")?
            } else {
                params["env"].clone()
            };
            if !vars.is_null() && vars != "" && !vars.is_object() {
                return Err("Shell environment must be a JSON object".into());
            }
            if let Some(vars) = vars.as_object() {
                for (key, value) in vars {
                    process.env(
                        key,
                        value.as_str().ok_or("Shell env values must be strings")?,
                    );
                }
            }
            let timeout = params["timeout_ms"]
                .as_u64()
                .or_else(|| {
                    params["timeout_seconds"]
                        .as_u64()
                        .map(|s| s.saturating_mul(1000))
                })
                .unwrap_or(120_000)
                .clamp(1, 3_600_000);
            let out = tokio::time::timeout(Duration::from_millis(timeout), process.output())
                .await
                .map_err(|_| "Shell step timed out".to_string())?
                .map_err(|e| e.to_string())?;
            Ok(serde_json::json!({
                "exitCode": out.status.code().unwrap_or(-1),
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
            let cmd = params.get("command").and_then(|v| v.as_str()).unwrap_or("");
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
                "exitCode": out.status.code().unwrap_or(-1),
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
            let method = reqwest::Method::from_bytes(method.to_uppercase().as_bytes())
                .map_err(|e| format!("Invalid HTTP method: {e}"))?;
            let mut req = client.request(method, url);
            if let Some(headers) = params.get("headers").filter(|v| !v.is_null()) {
                let headers = if let Some(text) = headers.as_str() {
                    serde_json::from_str::<serde_json::Value>(text)
                        .map_err(|e| format!("Invalid headers JSON: {e}"))?
                } else {
                    headers.clone()
                };
                for (name, value) in headers.as_object().ok_or("Headers must be a JSON object")? {
                    req = req.header(name, value.as_str().ok_or("Header values must be strings")?);
                }
            }
            if let Some(body) = params.get("body").filter(|v| !v.is_null()) {
                let body = if let Some(text) = body.as_str() {
                    serde_json::from_str::<serde_json::Value>(text)
                        .map_err(|e| format!("Invalid body JSON: {e}"))?
                } else {
                    body.clone()
                };
                req = req.json(&body);
            }
            let res = req.send().await.map_err(|e| e.to_string())?;
            let status = res.status().as_u16();
            let text = res.text().await.unwrap_or_default();
            Ok(serde_json::json!({
                "status": status,
                "body": text,
            }))
        }
        ("github", _) => crate::workflow_github::execute(action, params).await,
        ("linear", _) => crate::workflow_linear::execute(action, params).await,
        ("telegram", _) => crate::workflow_telegram::execute(action, params).await,
        ("git", "publish") => Err("Publish must execute through a bound workflow worktree".into()),
        _ => Err(format!(
            "Unsupported connector action: {connector}/{action}"
        )),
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
        Ok((id, version)) => {
            Json(serde_json::json!({ "id": id, "version": version })).into_response()
        }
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

#[derive(Deserialize)]
pub struct SetWorkflowEnabledBody {
    enabled: bool,
}

pub async fn set_workflow_enabled(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<SetWorkflowEnabledBody>,
) -> Response {
    match state.store.set_workflow_enabled(&id, body.enabled) {
        Ok(true) => Json(serde_json::json!({ "enabled": body.enabled })).into_response(),
        Ok(false) => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Workflow \"{id}\" not found") })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
    }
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
    let payload = body.get("payload").cloned().unwrap_or_else(|| body.clone());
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

// --- Run monitor -----------------------------------------------------------
// The monitor polls one snapshot endpoint (and a live SSE twin) instead of
// fanning out to /api/runs + /api/runs/:id per row, so a 50-run table costs one
// query round-trip per refresh and the canvas overlay reuses the same payload.

#[derive(Debug, Clone, Deserialize)]
pub struct MonitorQuery {
    workflow_id: Option<String>,
    status: Option<String>,
    limit: Option<i64>,
}

fn opt_filter(value: &Option<String>) -> Option<&str> {
    value
        .as_deref()
        .map(str::trim)
        .filter(|value| !value.is_empty() && *value != "all")
}

fn step_duration(step: &crate::store::StepRecord, now: i64) -> Option<i64> {
    step.finished_at
        .map(|finished| (finished - step.started_at).max(0))
        .or_else(|| (step.status == "running").then(|| (now - step.started_at).max(0)))
}

/// Everything the monitor table and the canvas overlay need for one run.
fn build_run_summary(
    state: &Arc<AppState>,
    run: &RunRecord,
    steps: &[crate::store::StepRecord],
    now: i64,
) -> serde_json::Value {
    let last = steps.last();
    let active = steps
        .iter()
        .rev()
        .find(|step| matches!(step.status.as_str(), "running" | "waiting"));
    let waiting = steps.iter().rev().find(|step| step.status == "waiting");
    let failed = steps.iter().find(|step| step.status == "failed");
    let executed: Vec<&crate::store::StepRecord> = steps
        .iter()
        .filter(|step| step.status != "pending" && step.status != "skipped")
        .collect();
    let visited_nodes: Vec<String> = {
        let mut seen: Vec<String> = Vec::new();
        for step in &executed {
            if !seen.contains(&step.node_id) {
                seen.push(step.node_id.clone());
            }
        }
        seen
    };

    // The definition the run actually executed (not the current draft), so node
    // names and types match the steps even after the workflow was edited.
    let definition = state
        .store
        .get_workflow_at_version(&run.workflow_id, run.workflow_version);
    let nodes: Vec<serde_json::Value> = definition
        .as_ref()
        .and_then(|value| value.get("workflow"))
        .and_then(|value| value.get("nodes"))
        .and_then(|value| value.as_array())
        .map(|nodes| {
            nodes
                .iter()
                .map(|node| {
                    serde_json::json!({
                        "id": node.get("id").cloned().unwrap_or(serde_json::Value::Null),
                        "type": node.get("type").cloned().unwrap_or(serde_json::Value::Null),
                        "name": node.get("name").cloned().unwrap_or(serde_json::Value::Null),
                        "ui": node.get("ui").cloned().unwrap_or(serde_json::Value::Null),
                    })
                })
                .collect()
        })
        .unwrap_or_default();
    let workflow_name = state
        .store
        .get_workflow(&run.workflow_id)
        .and_then(|record| {
            record
                .get("workflow")
                .and_then(|wf| wf.get("name"))
                .and_then(|name| name.as_str().map(str::to_string))
        })
        .unwrap_or_else(|| run.workflow_id.clone());

    serde_json::json!({
        "id": run.id,
        "workflow_id": run.workflow_id,
        "workflow_name": workflow_name,
        "workflow_version": run.workflow_version,
        "status": run.status,
        "item_key": run.item_key,
        "triggered_by": run.triggered_by,
        "error": run.error,
        "started_at": run.started_at,
        "finished_at": run.finished_at,
        "duration_ms": run.finished_at.map(|finished| (finished - run.started_at).max(0)),
        "live_ms": (run.finished_at.is_none()).then(|| (now - run.started_at).max(0)),
        "step_count": steps.len(),
        "node_count": if nodes.is_empty() { visited_nodes.len() } else { nodes.len() },
        "visited_nodes": visited_nodes,
        "nodes": nodes,
        "steps": executed.iter().map(|step| serde_json::json!({
            "id": step.id,
            "node_id": step.node_id,
            "step_index": step.step_index,
            "status": step.status,
            "error": step.error,
            "started_at": step.started_at,
            "finished_at": step.finished_at,
            "duration_ms": step_duration(step, now),
        })).collect::<Vec<_>>(),
        "active_step": active.map(|step| serde_json::json!({
            "node_id": step.node_id,
            "step_index": step.step_index,
            "started_at": step.started_at,
            "elapsed_ms": (now - step.started_at).max(0),
        })),
        "waiting_step": waiting.map(|step| serde_json::json!({
            "node_id": step.node_id,
            "step_index": step.step_index,
            "started_at": step.started_at,
        })),
        "failed_step": failed.map(|step| serde_json::json!({
            "node_id": step.node_id,
            "step_index": step.step_index,
            "error": step.error,
            "started_at": step.started_at,
        })),
        "last_step": last.map(|step| serde_json::json!({
            "node_id": step.node_id,
            "status": step.status,
            "step_index": step.step_index,
        })),
    })
}

fn monitor_snapshot(state: &Arc<AppState>, query: &MonitorQuery) -> serde_json::Value {
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0);
    let limit = query.limit.unwrap_or(50).clamp(1, 200);
    let status = opt_filter(&query.status);
    let scope = opt_filter(&query.workflow_id);
    let runs = state.store.list_runs_scoped(scope, status, limit, 0);
    let run_ids: Vec<String> = runs.iter().map(|run| run.id.clone()).collect();
    let mut by_run: HashMap<String, Vec<crate::store::StepRecord>> = HashMap::new();
    for step in state.store.get_run_steps_for_runs(&run_ids) {
        by_run.entry(step.run_id.clone()).or_default().push(step);
    }

    let summaries: Vec<serde_json::Value> = runs
        .iter()
        .map(|run| {
            let steps = by_run.get(&run.id).cloned().unwrap_or_default();
            build_run_summary(state, run, &steps, now)
        })
        .collect();

    let totals = state.store.run_status_counts(scope, None);
    let day_start = now - (now % 86_400_000);
    let today = state.store.run_status_counts(scope, Some(day_start));
    let to_map = |pairs: Vec<(String, i64)>| {
        let mut map = serde_json::Map::new();
        let mut all = 0;
        for (key, count) in pairs {
            all += count;
            map.insert(key, serde_json::json!(count));
        }
        map.insert("all".to_string(), serde_json::json!(all));
        serde_json::Value::Object(map)
    };

    let workflows = state
        .store
        .list_workflows()
        .into_iter()
        .map(|workflow| {
            serde_json::json!({
                "id": workflow.id,
                "name": workflow.name,
                "enabled": workflow.enabled,
                "version": workflow.latest_version,
            })
        })
        .collect::<Vec<_>>();

    let gates = state
        .store
        .list_pending_gates()
        .into_iter()
        .map(|gate| {
            serde_json::json!({
                "id": gate.id,
                "run_id": gate.run_id,
                "node_id": gate.node_id,
                "prompt": gate.prompt,
                "channel": gate.channel,
                "status": gate.status,
            })
        })
        .collect::<Vec<_>>();

    serde_json::json!({
        "generated_at": now,
        "runs": summaries,
        "totals": to_map(totals),
        "today": to_map(today),
        "workflows": workflows,
        "gates": gates,
    })
}

pub async fn monitor(
    State(state): State<Arc<AppState>>,
    Query(query): Query<MonitorQuery>,
) -> Response {
    Json(monitor_snapshot(&state, &query)).into_response()
}

/// Live twin of `/api/monitor`: the same snapshot pushed every tick, so the
/// monitor does not need a polling loop and reacts while a step is running.
pub async fn monitor_stream(
    State(state): State<Arc<AppState>>,
    Query(query): Query<MonitorQuery>,
) -> axum::response::sse::Sse<
    impl futures_util::Stream<Item = Result<axum::response::sse::Event, std::convert::Infallible>>,
> {
    use axum::response::sse::{Event, KeepAlive, Sse};
    use futures_util::stream;

    let interval = env::var("ZC_MONITOR_TICK_MS")
        .ok()
        .and_then(|raw| raw.parse::<u64>().ok())
        .unwrap_or(1_000)
        .clamp(250, 10_000);
    let stream = stream::unfold(
        (state, query, interval),
        |(state, query, interval)| async move {
            let snapshot = monitor_snapshot(&state, &query);
            let payload = serde_json::to_string(&snapshot).unwrap_or_else(|_| "{}".to_string());
            let event = Event::default().event("snapshot").data(payload);
            tokio::time::sleep(Duration::from_millis(interval)).await;
            Some((
                Ok::<_, std::convert::Infallible>(event),
                (state, query, interval),
            ))
        },
    );
    Sse::new(stream).keep_alive(KeepAlive::default())
}

pub async fn run_monitor_detail(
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
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|value| value.as_millis() as i64)
        .unwrap_or(0);
    let summary = build_run_summary(&state, &run, &steps, now);
    let gates = state.store.gates_for_run(&run_id);
    let definition = state
        .store
        .get_workflow_at_version(&run.workflow_id, run.workflow_version);
    let edges = definition
        .as_ref()
        .and_then(|value| value.get("workflow"))
        .and_then(|value| value.get("edges"))
        .cloned()
        .unwrap_or(serde_json::Value::Array(Vec::new()));

    Json(serde_json::json!({
        "run": run,
        "summary": summary,
        "steps": steps,
        "gates": gates,
        "edges": edges,
        "workflow": definition
            .as_ref()
            .and_then(|value| value.get("workflow"))
            .cloned()
            .unwrap_or(serde_json::Value::Null),
        "now": now,
    }))
    .into_response()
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
    Json(serde_json::json!({
        "run": run, "steps": steps, "retry": state.store.retry_config(&run_id)
    }))
    .into_response()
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

#[derive(Deserialize, Default)]
pub struct RetryRunBody {
    agent_model: Option<String>,
    llm_provider: Option<String>,
}

async fn retry_failed_run(
    state: &Arc<AppState>,
    run_id: &str,
    body: RetryRunBody,
) -> Result<(RunRecord, String), String> {
    let run = state
        .store
        .get_run(run_id)
        .ok_or("Workflow run not found")?;
    if run.status != "failed" {
        return Err("Only failed workflow runs can be retried".into());
    }
    let record = state
        .store
        .get_workflow_at_version(&run.workflow_id, run.workflow_version)
        .ok_or("The run's workflow version is missing")?;
    let workflow = record["workflow"].clone();
    let steps = state.store.get_run_steps(run_id);
    let failed = steps
        .last()
        .filter(|step| step.status == "failed")
        .ok_or("Run has no failed step that can be safely retried")?;
    let nodes = workflow["nodes"]
        .as_array()
        .ok_or("Workflow nodes are missing")?;
    let node = nodes
        .iter()
        .find(|node| node["id"].as_str() == Some(&failed.node_id))
        .ok_or("Failed node is missing from the recorded workflow version")?;
    if matches!(node["type"].as_str(), Some("parallel" | "loop" | "subflow")) {
        return Err(
            "Retry of composite steps requires a new run to avoid repeating completed branches"
                .into(),
        );
    }
    let mut config = state.store.retry_config(run_id);
    match (&body.agent_model, &body.llm_provider) {
        (Some(model), Some(provider_id)) => {
            let provider = state
                .providers
                .resolve(Some(provider_id))?
                .ok_or("Retry provider is not configured")?;
            if !provider
                .models
                .iter()
                .any(|candidate| candidate.id == *model)
            {
                return Err("Retry model is not in the provider catalog".into());
            }
            config = serde_json::json!({"agent_model":model,"llm_provider":provider_id});
        }
        (None, None) => {}
        _ => return Err("Provide both agent_model and llm_provider for a model override".into()),
    }
    let mut resources = Vec::new();
    for worktree in nodes.iter().filter(|node| node["type"] == "worktree") {
        let id = worktree["id"].as_str().unwrap_or("");
        if let Some(step) = steps
            .iter()
            .rev()
            .find(|s| s.node_id == id && s.status == "succeeded")
        {
            let binding = &step.output;
            crate::workflow_git::verify_binding(binding, run_id).await?;
            if let (Some(repo), Some(number)) = (
                binding["repository"].as_str(),
                binding["pull_number"].as_u64(),
            ) {
                resources.push(format!("github:pr:{}#{number}", repo.to_lowercase()));
            }
        }
    }
    for step in steps.iter().filter(|step| step.status == "succeeded") {
        let output = &step.output;
        if let (Some(repo), Some(number)) =
            (output["repository"].as_str(), output["number"].as_u64())
        {
            resources.push(format!("github:pr:{}#{number}", repo.to_lowercase()));
        }
    }
    config["resumed_node"] = serde_json::json!(failed.node_id);
    state
        .store
        .claim_retry(run_id, &failed.node_id, &resources, &config)?;
    let resumed_node = failed.node_id.clone();
    let next_node = resumed_node.clone();
    let state = state.clone();
    let run_id = run_id.to_string();
    let updated = state.store.get_run(&run_id).ok_or("Run vanished")?;
    tokio::spawn(async move {
        match run_with_timeout(
            &state,
            &run_id,
            &workflow,
            Some(ResumePoint::At(&next_node)),
            0,
            &[],
        )
        .await
        {
            Ok(Ok(_)) => {}
            Ok(Err(error)) | Err(error) => {
                state
                    .store
                    .update_run_status(&run_id, "failed", Some(&error))
            }
        }
    });
    Ok((updated, resumed_node))
}

pub async fn retry_run(
    State(state): State<Arc<AppState>>,
    AxumPath(run_id): AxumPath<String>,
    Json(body): Json<RetryRunBody>,
) -> Response {
    match retry_failed_run(&state, &run_id, body).await {
        Ok((run, node)) => Json(serde_json::json!({"run":run,"resumed_node":node})).into_response(),
        Err(error) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({"error":error})),
        )
            .into_response(),
    }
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

#[cfg(test)]
mod workflow_runtime_tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn timed_out_agent_continues_with_its_partial_changes() {
        let root = std::env::temp_dir().join(format!("zc-agent-retry-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let checkpoint = root.join("change.txt");
        let result = retry_agent_timeouts(1, |index| {
            let checkpoint = checkpoint.clone();
            async move {
                if index == 0 {
                    std::fs::write(&checkpoint, "partial fix").unwrap();
                    Err(crate::acp::AGENT_STEP_TIMEOUT.to_string())
                } else {
                    assert_eq!(std::fs::read_to_string(&checkpoint).unwrap(), "partial fix");
                    std::fs::write(&checkpoint, "completed fix").unwrap();
                    Ok("finished")
                }
            }
        })
        .await;
        assert_eq!(result.unwrap(), "finished");
        assert_eq!(
            std::fs::read_to_string(checkpoint).unwrap(),
            "completed fix"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn agent_retries_are_bounded_and_do_not_retry_cancellation_or_provider_errors() {
        for (error, expected_calls) in [
            (crate::acp::AGENT_STEP_TIMEOUT, 2),
            ("Workflow run cancelled", 1),
            ("ACP prompt failed: provider rejected model", 1),
        ] {
            let mut calls = 0;
            let result = retry_agent_timeouts::<(), _, _>(1, |_| {
                calls += 1;
                std::future::ready(Err(error.to_string()))
            })
            .await;
            assert_eq!(result.unwrap_err(), error);
            assert_eq!(calls, expected_calls);
        }
        let mut calls = 0;
        assert!(retry_agent_timeouts::<(), _, _>(0, |_| {
            calls += 1;
            std::future::ready(Err(crate::acp::AGENT_STEP_TIMEOUT.to_string()))
        })
        .await
        .is_err());
        assert_eq!(calls, 1);
    }

    #[test]
    fn condition_routes_false_to_else_instead_of_first_edge() {
        let node = json!({"id":"check","type":"condition"});
        let ctx = json!({"nodes":{"check":{"output":{"result":false}}}});
        assert!(!edge_matches(&json!({"when":"true"}), Some(&node), &ctx));
        assert!(edge_matches(
            &json!({"sourceHandle":"false"}),
            Some(&node),
            &ctx
        ));
        assert!(!eval_simple_condition("nodes.missing.output.ok", &ctx));
    }

    #[test]
    fn conditions_and_templates_use_jsonata_semantics() {
        let ctx = json!({
            "trigger": {
                "data": {
                    "labels": ["bug", "priority:high"],
                    "count": 2,
                    "repository": {"full_name": "owner/project"}
                }
            }
        });
        assert!(eval_condition("'bug' in trigger.data.labels", &ctx).unwrap());
        assert!(eval_condition("trigger.data.count = 2", &ctx).unwrap());
        assert!(!eval_condition("'docs' in trigger.data.labels", &ctx).unwrap());
        assert!(eval_condition("trigger.data.count > ", &ctx).is_err());
        assert_eq!(
            render_template(
                "{{ trigger.data.repository.full_name }} #{{ trigger.data.count * 2 }}",
                &ctx
            )
            .unwrap(),
            "owner/project #4"
        );
    }

    #[test]
    fn github_label_gate_matches_issue_label_objects() {
        let ctx = json!({
            "nodes": {
                "read_issue": {
                    "output": {
                        "issue": {
                            "labels": [
                                {"name": "bug"},
                                {"name": "agent"}
                            ]
                        }
                    }
                }
            }
        });
        assert!(
            eval_condition("'agent' in nodes.read_issue.output.issue.labels.name", &ctx).unwrap()
        );
        assert!(
            !eval_condition("'docs' in nodes.read_issue.output.issue.labels.name", &ctx).unwrap()
        );
    }

    #[test]
    fn parallel_requires_two_non_empty_branches() {
        let error = parallel_branches(&json!({
            "branches": [["only_branch"]],
            "join": "all"
        }))
        .unwrap_err();
        assert!(error.contains("at least two"));
    }

    #[test]
    fn nested_action_parameters_are_rendered() {
        let params = json!({"repo":"{{ trigger.data.repository.full_name }}","body":{"issue":"{{ trigger.data.issue.number }}"}});
        let ctx = json!({"trigger":{"data":{"repository":{"full_name":"fixture/project"},"issue":{"number":7}}}});
        assert_eq!(
            render_value(&params, &ctx).unwrap(),
            json!({"repo":"fixture/project","body":{"issue":"7"}})
        );
    }

    #[test]
    fn wait_durations_and_loop_expressions_are_parsed() {
        assert_eq!(parse_duration("250ms").unwrap(), Duration::from_millis(250));
        assert_eq!(parse_duration("1.5s").unwrap(), Duration::from_millis(1500));
        assert_eq!(parse_duration("2m").unwrap(), Duration::from_secs(120));
        assert!(parse_duration("soon").is_err());
        let context = json!({"trigger":{"data":{"items":[1,2,3]}}});
        assert_eq!(
            resolve_array_expression("trigger.data.items", &context).unwrap(),
            vec![json!(1), json!(2), json!(3)]
        );
        assert_eq!(
            resolve_array_expression("[4, 5]", &context).unwrap(),
            vec![json!(4), json!(5)]
        );
    }

    #[tokio::test]
    async fn javascript_node_receives_runtime_context_and_returns_json() {
        let context = json!({
            "trigger": {"data": {"items": ["first", "second"]}},
            "nodes": {"seed": {"output": [10, 20]}},
            "selected_item": "second"
        });
        let execution = execute_code_node(
            &json!({
                "language": "javascript",
                "timeout_ms": 5000,
                "code": "return { item: selected_item, nested: nodes.seed.output[1] };"
            }),
            &context,
        )
        .await
        .unwrap();
        assert_eq!(execution.output, json!({"item":"second","nested":20}));
    }

    #[tokio::test]
    async fn http_options_reach_the_server() {
        use axum::{routing::patch, Router};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            axum::serve(listener, Router::new().route("/", patch(
                |headers: axum::http::HeaderMap, Json(body): Json<serde_json::Value>| async move {
                    assert_eq!(headers.get("x-workflow-test").unwrap(), "configured");
                    assert_eq!(body["nested"]["value"], 42);
                    Json(json!({"received":true}))
                }
            ))).await.unwrap();
        });
        let output = execute_connector_action(
            std::path::Path::new("/tmp"), "http", "request",
            &json!({"url":url,"method":"PATCH","headers":{"x-workflow-test":"configured"},"body":{"nested":{"value":42}}}), None,
        ).await.unwrap();
        server.abort();
        assert_eq!(output["status"], 200);
        assert_eq!(
            serde_json::from_str::<serde_json::Value>(output["body"].as_str().unwrap()).unwrap()
                ["received"],
            true
        );
    }

    #[tokio::test]
    async fn shell_uses_selected_directory_and_reports_failure() {
        let root = std::env::temp_dir().join(format!("zc-shell-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        std::fs::write(root.join("fixture.txt"), "isolated").unwrap();
        let output = execute_connector_action(
            &root,
            "shell",
            "exec",
            &json!({"command":"cat fixture.txt; exit 7"}),
            Some(&root),
        )
        .await
        .unwrap();
        assert_eq!(output["stdout"], "isolated");
        assert_eq!(output["exitCode"], 7);
        assert!(
            execute_connector_action(&root, "unknown", "fake", &json!({}), Some(&root))
                .await
                .is_err()
        );
        assert!(execute_connector_action(
            &root,
            "shell",
            "exec",
            &json!({"command":"sleep 2","timeout_ms":1}),
            Some(&root)
        )
        .await
        .is_err());
        std::fs::remove_dir_all(root).unwrap();
    }
}
