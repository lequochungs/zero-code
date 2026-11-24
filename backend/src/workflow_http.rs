use std::{sync::Arc, time::Duration};

use axum::{
    extract::{rejection::JsonRejection, DefaultBodyLimit, Path, Query, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

use crate::{executor::start_workflow_run, AppState};

const HTTP_CONNECTOR: &str = "http";
const HTTP_EVENT: &str = "http.request";
const MAX_WAIT_SECS: u64 = 30;
const RUN_HEADER: &str = "x-workflow-run-id";

pub fn endpoints() -> Router<Arc<AppState>> {
    Router::new()
        .route("/hooks/http/{id}", post(invoke))
        .route("/hooks/http/{id}/runs/{run_id}", get(result))
        .layer(DefaultBodyLimit::max(256 * 1024))
}

fn no_store(mut response: Response) -> Response {
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response.headers_mut().insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    response
}

fn error(status: StatusCode, message: &str) -> Response {
    no_store((status, Json(json!({"error": message}))).into_response())
}

fn unauthorized() -> Response {
    let mut response = error(
        StatusCode::UNAUTHORIZED,
        "Valid workflow bearer token required",
    );
    response
        .headers_mut()
        .insert(header::WWW_AUTHENTICATE, HeaderValue::from_static("Bearer"));
    response
}

fn internal(detail: impl std::fmt::Display) -> Response {
    eprintln!("[workflow-http] {detail}");
    error(
        StatusCode::INTERNAL_SERVER_ERROR,
        "Workflow HTTP request failed",
    )
}

fn configured(workflow_record: &Value) -> bool {
    workflow_record["workflow"]["nodes"]
        .as_array()
        .and_then(|nodes| nodes.iter().find(|node| node["type"] == "trigger"))
        .is_some_and(|trigger| {
            trigger["connector"] == HTTP_CONNECTOR && trigger["event"] == HTTP_EVENT
        })
}

fn token_id(state: &AppState, id: &str, headers: &HeaderMap) -> Result<String, Response> {
    let token = headers
        .get(header::AUTHORIZATION)
        .and_then(|value| value.to_str().ok())
        .and_then(|value| value.split_once(' '))
        .filter(|(scheme, token)| {
            scheme.eq_ignore_ascii_case("bearer") && token.len() == 68 && token.starts_with("zwh_")
        })
        .map(|(_, token)| token);
    let Some(token) = token else {
        return Err(unauthorized());
    };
    let digest = Sha256::digest(token.as_bytes());
    state
        .store
        .http_token_id(id, Some(&digest))
        .map_err(internal)?
        .ok_or_else(unauthorized)
}

pub async fn token_status(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    let Some(workflow) = state.store.get_workflow(&id) else {
        return error(StatusCode::NOT_FOUND, "Workflow not found");
    };
    match state.store.http_token_id(&id, None) {
        Ok(token) => no_store(
            Json(json!({"configured": configured(&workflow), "active": token.is_some()}))
                .into_response(),
        ),
        Err(err) => internal(err),
    }
}

pub async fn issue_token(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    Json(()): Json<()>,
) -> Response {
    let Some(workflow) = state.store.get_workflow(&id) else {
        return error(StatusCode::NOT_FOUND, "Workflow not found");
    };
    if !configured(&workflow) {
        return error(
            StatusCode::CONFLICT,
            "Save an HTTP Request trigger before issuing a token",
        );
    }
    let mut random = [0_u8; 32];
    if let Err(err) = OsRng.try_fill_bytes(&mut random) {
        return internal(err);
    }
    let token = format!("zwh_{}", hex::encode(random));
    let digest = Sha256::digest(token.as_bytes());
    let token_id = uuid::Uuid::new_v4().to_string();
    match state.store.set_http_token(&id, Some((&token_id, &digest))) {
        Ok(()) => no_store((StatusCode::CREATED, Json(json!({"token": token}))).into_response()),
        Err(err) => internal(err),
    }
}

pub async fn revoke_token(State(state): State<Arc<AppState>>, Path(id): Path<String>) -> Response {
    match state.store.set_http_token(&id, None) {
        Ok(()) => no_store(StatusCode::NO_CONTENT.into_response()),
        Err(err) => internal(err),
    }
}

#[derive(Deserialize)]
struct InvokeQuery {
    wait: Option<u64>,
}

async fn invoke(
    State(state): State<Arc<AppState>>,
    Path(id): Path<String>,
    headers: HeaderMap,
    Query(query): Query<InvokeQuery>,
    body: Result<Json<Value>, JsonRejection>,
) -> Response {
    let token_id = match token_id(&state, &id, &headers) {
        Ok(token) => token,
        Err(response) => return response,
    };
    let wait = query.wait.unwrap_or(MAX_WAIT_SECS);
    if wait > MAX_WAIT_SECS {
        return error(
            StatusCode::BAD_REQUEST,
            "wait must be between 0 and 30 seconds",
        );
    }
    let payload = match body {
        Ok(Json(value)) if value.is_object() => value,
        Ok(_) => return error(StatusCode::BAD_REQUEST, "Expected a JSON object"),
        Err(rejection) => {
            return error(
                rejection.status(),
                "Expected a valid JSON object of at most 256 KiB",
            )
        }
    };
    let Some(workflow) = state.store.get_workflow(&id) else {
        return error(StatusCode::NOT_FOUND, "HTTP workflow not found");
    };
    if !configured(&workflow) || workflow["enabled"] != true {
        return error(StatusCode::NOT_FOUND, "HTTP workflow not enabled");
    }
    let run = match start_workflow_run(&state, &id, workflow, payload, "http", Some(&token_id)) {
        Ok(run) => run,
        Err(err) if err == "HTTP token has been revoked" => return unauthorized(),
        Err(err) if err == "This item already has an active workflow run" => {
            return error(StatusCode::CONFLICT, &err)
        }
        Err(err) => return internal(err),
    };
    if wait == 0 {
        return run_result(&id, &run.id, "running", None);
    }
    let deadline = tokio::time::Instant::now() + Duration::from_secs(wait);
    loop {
        match state.store.http_run_result(&id, &run.id, &token_id) {
            Ok(Some((status, _)))
                if status == "running" && tokio::time::Instant::now() < deadline =>
            {
                tokio::time::sleep_until(
                    deadline.min(tokio::time::Instant::now() + Duration::from_millis(200)),
                )
                .await;
            }
            Ok(Some((status, response))) => return run_result(&id, &run.id, &status, response),
            Ok(None) => return error(StatusCode::NOT_FOUND, "Run not found"),
            Err(err) => return internal(err),
        }
    }
}

async fn result(
    State(state): State<Arc<AppState>>,
    Path((id, run_id)): Path<(String, String)>,
    headers: HeaderMap,
) -> Response {
    let token = match token_id(&state, &id, &headers) {
        Ok(token) => token,
        Err(response) => return response,
    };
    match state.store.http_run_result(&id, &run_id, &token) {
        Ok(Some((status, response))) => run_result(&id, &run_id, &status, response),
        Ok(None) => error(StatusCode::NOT_FOUND, "Run not found"),
        Err(err) => internal(err),
    }
}

fn run_result(id: &str, run_id: &str, status: &str, saved_response: Option<String>) -> Response {
    let mut response = match status {
        "running" | "waiting" => {
            let url = format!("/hooks/http/{}/runs/{run_id}", urlencoding::encode(id));
            let mut response = (
                StatusCode::ACCEPTED,
                Json(json!({"run_id": run_id, "status": status, "result_url": url})),
            )
                .into_response();
            if let Ok(location) = HeaderValue::from_str(&url) {
                response.headers_mut().insert(header::LOCATION, location);
            }
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
            response
        }
        "cancelled" => error(StatusCode::CONFLICT, "Workflow run was cancelled"),
        _ => match saved_response {
            Some(raw) => match serde_json::from_str::<EndResponse>(&raw) {
                Ok(response) => response.into_response(),
                Err(err) => internal(err),
            },
            None if status == "succeeded" => error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Workflow finished without an HTTP Response",
            ),
            None => error(StatusCode::INTERNAL_SERVER_ERROR, "Workflow run failed"),
        },
    };
    if let Ok(value) = HeaderValue::from_str(run_id) {
        response.headers_mut().insert(RUN_HEADER, value);
    }
    no_store(response)
}

#[derive(Serialize, Deserialize)]
pub(crate) struct EndResponse {
    status: u16,
    headers: Vec<(String, String)>,
    body: Value,
}

fn response_header(name: &str) -> Result<HeaderName, String> {
    let name =
        HeaderName::from_bytes(name.as_bytes()).map_err(|_| "Invalid HTTP response header name")?;
    if !matches!(name.as_str(), "content-language" | "retry-after")
        && !(name.as_str().starts_with("x-workflow-") && name.as_str() != RUN_HEADER)
    {
        return Err(format!("HTTP response header {name} is not allowed"));
    }
    Ok(name)
}

impl EndResponse {
    pub(crate) fn new(
        config: &Value,
        headers: Option<&Value>,
        body: &Value,
        failed: bool,
    ) -> Result<String, String> {
        if !config.is_object() {
            return Err("http_response must be a table".into());
        }
        let status = match config.get("status") {
            Some(value) => value
                .as_u64()
                .ok_or("HTTP response status must be an integer")?,
            None if failed => 500,
            None => 200,
        };
        if status == 202 || !matches!(status, 200..=299 | 400..=599) {
            return Err("HTTP response status must be 200–299 (except 202) or 400–599".into());
        }
        let mut rendered_headers = Vec::new();
        if let Some(headers) = headers {
            for (name, value) in headers
                .as_object()
                .ok_or("HTTP response headers must be an object")?
            {
                let name = response_header(name)?;
                let value = value
                    .as_str()
                    .ok_or("HTTP response header values must be strings")?;
                HeaderValue::from_str(value).map_err(|_| "Invalid HTTP response header value")?;
                rendered_headers.push((name.to_string(), value.to_string()));
            }
        }
        serde_json::to_string(&Self {
            status: status as u16,
            headers: rendered_headers,
            body: body.clone(),
        })
        .map_err(|err| err.to_string())
    }

    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        let mut response = if matches!(self.status, 204 | 205) {
            status.into_response()
        } else {
            (status, Json(self.body)).into_response()
        };
        for (name, value) in self.headers {
            if let (Ok(name), Ok(value)) = (response_header(&name), HeaderValue::from_str(&value)) {
                response.headers_mut().insert(name, value);
            }
        }
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn workflow_http_only_returns_results_owned_by_the_active_token() {
        let root = std::env::temp_dir().join(format!("zc-http-{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&root).unwrap();
        let auth = crate::auth::AuthManager::init(
            root.join("users.json"),
            "test-secret".into(),
            None,
            None,
            false,
        );
        let cookie = auth
            .serialize_cookie(&auth.issue_session("admin"), 600)
            .split(';')
            .next()
            .unwrap()
            .to_owned();
        let state = Arc::new(AppState {
            root_dir: root.clone(),
            data_dir: root.clone(),
            build_dir: root.clone(),
            auth,
            workspaces: crate::workspaces::WorkspaceRegistry::init(
                root.join("workspaces.json"),
                root.clone(),
            ),
            store: crate::store::WorkflowStore::open(std::path::Path::new(":memory:")),
            providers: crate::providers::ProviderRegistry::open(&root).unwrap(),
        });
        for id in ["chat", "other"] {
            state.store.save_workflow(&format!(r#"
id = "{id}"
name = "HTTP test"

[[nodes]]
id = "request"
type = "trigger"
connector = "http"
event = "http.request"

[[nodes]]
id = "end"
type = "end"
status = "failed"
http_response = {{ status = 422, headers = {{ X-Workflow-Source = "{{{{ trigger.data.source }}}}" }} }}
output = {{ reply = "{{{{ trigger.data.message }}}}" }}

[[edges]]
from = "request"
to = "end"
"#), None, None).unwrap();
        }
        let app = Router::new()
            .route(
                "/api/workflows/{id}/http-token",
                get(token_status).post(issue_token).delete(revoke_token),
            )
            .route("/api/runs/{id}", get(crate::executor::get_run))
            .fallback(crate::spa_fallback)
            .layer(axum::middleware::from_fn_with_state(
                state.clone(),
                crate::auth_guard,
            ))
            .merge(endpoints())
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}", listener.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        let client = reqwest::Client::builder()
            .timeout(Duration::from_secs(5))
            .build()
            .unwrap();
        let issue = format!("{base}/api/workflows/chat/http-token");
        let endpoint = format!("{base}/hooks/http/chat");
        let input = json!({"message":"Hello", "source":"chat"});

        assert_eq!(
            client.post(&issue).json(&()).send().await.unwrap().status(),
            401
        );
        let issue_token = || async {
            let response = client
                .post(&issue)
                .header(header::COOKIE, &cookie)
                .json(&())
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), 201);
            response.json::<Value>().await.unwrap()["token"]
                .as_str()
                .unwrap()
                .to_owned()
        };
        let token = issue_token().await;
        assert_eq!(
            client
                .post(&endpoint)
                .header(header::COOKIE, &cookie)
                .json(&input)
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
        assert_eq!(
            client
                .post(format!("{base}/hooks/http/other"))
                .bearer_auth(&token)
                .json(&input)
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
        let sync = client
            .post(&endpoint)
            .bearer_auth(&token)
            .json(&input)
            .send()
            .await
            .unwrap();
        assert_eq!(sync.status(), 422);
        assert_eq!(sync.headers()["x-workflow-source"], "chat");
        let run_id = sync.headers()[RUN_HEADER].to_str().unwrap().to_owned();
        assert_eq!(
            sync.json::<Value>().await.unwrap(),
            json!({"reply":"Hello"})
        );
        assert_eq!(
            client
                .get(format!("{base}/api/runs/{run_id}"))
                .bearer_auth(&token)
                .send()
                .await
                .unwrap()
                .status(),
            401
        );

        let manual = crate::executor::execute_workflow_run(&state, "chat", input.clone(), "http")
            .await
            .unwrap();
        assert_eq!(
            client
                .get(format!("{endpoint}/runs/{}", manual.id))
                .bearer_auth(&token)
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        let pending = client
            .post(format!("{endpoint}?wait=0"))
            .bearer_auth(&token)
            .json(&input)
            .send()
            .await
            .unwrap();
        assert_eq!(pending.status(), 202);
        let result_url = format!(
            "{base}{}",
            pending.headers()[header::LOCATION].to_str().unwrap()
        );
        tokio::time::timeout(Duration::from_secs(4), async {
            loop {
                let response = client
                    .get(&result_url)
                    .bearer_auth(&token)
                    .send()
                    .await
                    .unwrap();
                if response.status() != 202 {
                    assert_eq!(response.status(), 422);
                    assert_eq!(
                        response.json::<Value>().await.unwrap(),
                        json!({"reply":"Hello"})
                    );
                    break;
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap();

        let new_token = issue_token().await;
        assert_eq!(
            client
                .get(&result_url)
                .bearer_auth(&token)
                .send()
                .await
                .unwrap()
                .status(),
            401
        );
        assert_eq!(
            client
                .get(&result_url)
                .bearer_auth(&new_token)
                .send()
                .await
                .unwrap()
                .status(),
            404
        );
        assert_eq!(
            client
                .delete(&issue)
                .header(header::COOKIE, &cookie)
                .send()
                .await
                .unwrap()
                .status(),
            204
        );
        assert_eq!(
            client
                .post(&endpoint)
                .bearer_auth(&new_token)
                .json(&input)
                .send()
                .await
                .unwrap()
                .status(),
            401
        );

        server.abort();
        std::fs::remove_dir_all(root).unwrap();
    }
}
