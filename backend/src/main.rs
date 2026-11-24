mod acp;
mod acp_sdk;
mod auth;
mod cua;
mod executor;
mod providers;
mod scheduler;
mod store;
mod terminal;
mod workflow_agent_queue;
mod workflow_git;
mod workflow_github;
mod workflow_http;
mod workflow_linear;
mod workflow_telegram;
mod workspaces;

use axum::{
    body::Body,
    extract::{Request, State},
    http::{header, HeaderValue, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Router,
};
use std::{
    env, fs,
    path::{Path, PathBuf},
    sync::Arc,
};

use auth::{resolve_auth_secret, AuthManager};
use store::WorkflowStore;
use workspaces::WorkspaceRegistry;

pub struct AppState {
    pub root_dir: PathBuf,
    pub data_dir: PathBuf,
    pub build_dir: PathBuf,
    pub auth: Arc<AuthManager>,
    pub workspaces: Arc<WorkspaceRegistry>,
    pub store: Arc<WorkflowStore>,
    pub providers: Arc<providers::ProviderRegistry>,
}

fn is_public_asset(pathname: &str) -> bool {
    // An explicit robots.txt is served before the SPA fallback would answer it
    // with index.html (which crawlers read as markup, not as a directive).
    pathname.starts_with("/assets/")
        || matches!(
            pathname,
            "/login" | "/favicon.svg" | "/robots.txt" | "/site.webmanifest"
        )
}

/// The whole app is a private workspace behind a session cookie, so every
/// crawler is refused instead of being handed the SPA shell.
const ROBOTS_TXT: &str = "User-agent: *\nDisallow: /\n";

async fn auth_guard(State(state): State<Arc<AppState>>, req: Request, next: Next) -> Response {
    let pathname = req.uri().path().to_string();
    let method = req.method().clone();

    if pathname.starts_with("/api/auth/") || pathname.starts_with("/ws/") {
        return next.run(req).await;
    }
    if state.auth.read_session(req.headers()).is_some() {
        return next.run(req).await;
    }
    if is_public_asset(&pathname) {
        return next.run(req).await;
    }
    if pathname.starts_with("/api/") || pathname.starts_with("/hooks/") {
        return (
            StatusCode::UNAUTHORIZED,
            axum::Json(serde_json::json!({ "error": "Unauthorized" })),
        )
            .into_response();
    }

    let accepts_html = req
        .headers()
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .map(|s| s.contains("text/html"))
        .unwrap_or(false);

    if (method == Method::GET || method == Method::HEAD) && accepts_html {
        let query = req
            .uri()
            .query()
            .map(|q| format!("?{q}"))
            .unwrap_or_default();
        let next_url = urlencoding::encode(&format!("{pathname}{query}")).into_owned();
        let mut res = StatusCode::FOUND.into_response();
        if let Ok(hv) = HeaderValue::from_str(&format!("/login?next={next_url}")) {
            res.headers_mut().insert(header::LOCATION, hv);
        }
        return res;
    }

    next.run(req).await
}

fn mime_for_ext(ext: &str) -> &'static str {
    match ext {
        "css" => "text/css; charset=utf-8",
        "html" => "text/html; charset=utf-8",
        "ico" => "image/x-icon",
        "jpeg" | "jpg" => "image/jpeg",
        "js" => "text/javascript; charset=utf-8",
        "json" | "map" => "application/json; charset=utf-8",
        "png" => "image/png",
        "svg" => "image/svg+xml",
        "txt" => "text/plain; charset=utf-8",
        "webmanifest" => "application/manifest+json; charset=utf-8",
        "webp" => "image/webp",
        "woff" => "font/woff",
        "woff2" => "font/woff2",
        _ => "application/octet-stream",
    }
}

fn serve_file(path: &Path, cache_control: &str) -> Option<Response> {
    let bytes = fs::read(path).ok()?;
    let ext = path
        .extension()
        .map(|e| e.to_string_lossy().to_lowercase())
        .unwrap_or_default();
    let mime = mime_for_ext(&ext);
    Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, mime)
        .header(header::CACHE_CONTROL, cache_control)
        .body(Body::from(bytes))
        .ok()
}

async fn spa_fallback(State(state): State<Arc<AppState>>, req: Request) -> Response {
    let method = req.method();
    if method != Method::GET && method != Method::HEAD {
        return (StatusCode::NOT_FOUND, "Not found").into_response();
    }
    let pathname = req.uri().path();
    let rel = pathname.trim_start_matches('/');

    if rel == "robots.txt" {
        return Response::builder()
            .status(StatusCode::OK)
            .header(header::CONTENT_TYPE, "text/plain; charset=utf-8")
            .header(header::CACHE_CONTROL, "public, max-age=3600")
            .body(Body::from(ROBOTS_TXT))
            .unwrap_or_else(|_| (StatusCode::OK, ROBOTS_TXT).into_response());
    }

    for base in [state.build_dir.join("client"), state.build_dir.clone()] {
        if !rel.is_empty() && !rel.contains("..") {
            let candidate = base.join(rel);
            if candidate.is_file() {
                let cache = if rel.starts_with("assets/") {
                    "public, max-age=31536000, immutable"
                } else {
                    "no-cache"
                };
                if let Some(res) = serve_file(&candidate, cache) {
                    return res;
                }
            }
        }
        if rel.is_empty() || Path::new(rel).extension().is_none() {
            let index = base.join("index.html");
            if let Some(res) = serve_file(&index, "no-cache") {
                return res;
            }
        }
    }

    (StatusCode::NOT_FOUND, "Not found").into_response()
}

#[tokio::main]
async fn main() {
    let root_dir = env::current_dir().unwrap_or_else(|_| PathBuf::from("."));
    let port: u16 = env::var("PORT")
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(3001);
    let host = env::var("HOST").unwrap_or_else(|_| "127.0.0.1".to_string());

    let data_dir = env::var("ZC_DATA_DIR")
        .map(PathBuf::from)
        .unwrap_or_else(|_| root_dir.join(".zero-code"));
    let build_dir = root_dir.join("build");

    let users_file = env::var("ZC_USERS_FILE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| data_dir.join("users.json"));
    let secret = resolve_auth_secret(
        &data_dir.join("auth-secret"),
        env::var("ZC_AUTH_SECRET").ok(),
    );
    let auth = AuthManager::init(
        users_file,
        secret,
        Some(env::var("ZC_ADMIN_USER").unwrap_or_else(|_| "admin".to_string())),
        Some(env::var("ZC_ADMIN_PASSWORD").unwrap_or_else(|_| "admin".to_string())),
        env::var("ZC_COOKIE_SECURE").as_deref() == Ok("1"),
    );

    let workspaces_file = env::var("WORKSPACES_FILE")
        .map(PathBuf::from)
        .unwrap_or_else(|_| data_dir.join("workspaces.json"));
    let default_root = env::var("ZC_WORKSPACE_ROOT")
        .map(PathBuf::from)
        .unwrap_or_else(|_| root_dir.clone());
    let workspaces = WorkspaceRegistry::init(workspaces_file, default_root);

    let db_path = env::var("WORKFLOW_DB_PATH")
        .map(PathBuf::from)
        .unwrap_or_else(|_| root_dir.join("workflows.db"));
    let workflow_worker = env::var("ZC_WORKFLOW_WORKER").as_deref() == Ok("1");
    let store = if workflow_worker {
        WorkflowStore::open_with_chat_cleanup(&db_path, false)
    } else {
        WorkflowStore::open(&db_path)
    };
    if let Ok(raw) = env::var("WORKFLOW_MAX_CONCURRENT_AGENTS") {
        let capacity = workflow_agent_queue::parse_limit(&raw)
            .expect("Invalid workflow agent concurrency limit");
        store
            .set_workflow_agent_limit(capacity)
            .expect("Set workflow agent concurrency limit");
    }

    let providers = providers::ProviderRegistry::open(&data_dir).expect("Open provider registry");
    let state = Arc::new(AppState {
        providers,
        root_dir,
        data_dir,
        build_dir,
        auth,
        workspaces,
        store: store.clone(),
    });

    let app = Router::new()
        .route("/api/providers", get(providers::list).post(providers::save))
        .route("/api/providers/import-codex", post(providers::import_codex))
        .route(
            "/api/providers/{id}",
            axum::routing::delete(providers::delete),
        )
        .route("/api/providers/{id}/sync", post(providers::sync))
        .route("/api/providers/complete", post(providers::complete))
        // Auth
        .route("/api/auth/me", get(auth::get_me))
        .route("/api/auth/login", post(auth::post_login))
        .route("/api/auth/logout", post(auth::post_logout))
        // Filesystem & Workspaces
        .route("/api/fs/dirs", get(workspaces::get_fs_dirs))
        .route(
            "/api/workspaces",
            get(workspaces::list_workspaces).post(workspaces::add_workspace),
        )
        .route(
            "/api/workspaces/{id}",
            get(workspaces::get_workspace)
                .patch(workspaces::patch_workspace)
                .delete(workspaces::delete_workspace),
        )
        .route(
            "/api/workspaces/{id}/{action}",
            get(workspaces::workspace_action),
        )
        // ACP Agent Catalog & Sessions
        .route("/api/agent/config", get(acp::get_agent_config))
        .route("/api/agent/sessions", get(acp::get_agent_sessions))
        .route(
            "/api/chat/conversations/{id}",
            get(acp::get_chat_conversation).delete(acp::delete_chat_conversation),
        )
        .route(
            "/api/chat/conversations/{id}/messages",
            get(acp::get_chat_messages),
        )
        // TryCua Desktop VM
        .route("/api/cua/status", get(cua::handle_cua_status))
        .route("/api/cua/action", post(cua::handle_cua_action))
        .route("/api/cua/frame", get(cua::handle_cua_frame))
        .route("/api/cua/exec", post(cua::handle_cua_exec))
        // Workflows, Runs & Gates
        .route(
            "/api/workflows",
            get(executor::list_workflows).post(executor::save_workflow),
        )
        .route(
            "/api/workflows/{id}",
            get(executor::get_workflow)
                .patch(executor::set_workflow_enabled)
                .delete(executor::delete_workflow),
        )
        .route(
            "/api/workflows/{id}/versions",
            get(executor::get_workflow_versions),
        )
        .route(
            "/api/workflows/{id}/rollback",
            post(executor::rollback_workflow),
        )
        .route(
            "/api/workflows/{id}/run",
            post(executor::trigger_workflow_run),
        )
        .route(
            "/api/workflows/{id}/http-token",
            get(workflow_http::token_status)
                .post(workflow_http::issue_token)
                .delete(workflow_http::revoke_token),
        )
        .route("/api/runs", get(executor::list_runs))
        .route("/api/runs/{id}", get(executor::get_run))
        .route("/api/runs/{id}/cancel", post(executor::cancel_run))
        .route("/api/runs/{id}/retry", post(executor::retry_run))
        // Workflow monitor: one snapshot for the live table, one SSE twin, and
        // a per-run detail with steps, gates and the executed definition.
        .route("/api/monitor", get(executor::monitor))
        .route("/api/monitor/stream", get(executor::monitor_stream))
        .route("/api/monitor/runs/{id}", get(executor::run_monitor_detail))
        .route("/api/gates", get(executor::list_gates))
        .route("/api/gates/{id}/resolve", post(executor::resolve_gate))
        // WebSockets
        .route("/ws/cua/secondary", get(cua::ws_secondary_viewer))
        .route("/ws/agent", get(acp::ws_agent_handler))
        .route("/ws/terminal", get(terminal::ws_terminal_handler))
        .fallback(spa_fallback)
        .layer(middleware::from_fn_with_state(state.clone(), auth_guard))
        // Only these routes use workflow bearer tokens instead of app sessions.
        .merge(workflow_http::endpoints())
        .with_state(state.clone());

    let addr = format!("{host}:{port}");
    let listener = tokio::net::TcpListener::bind(&addr)
        .await
        .expect("failed to bind address");
    // Sweep detached agent sessions; a refresh must not leak a codex process.
    let sweep = std::env::var("ZC_IDLE_SWEEP_SECS")
        .ok()
        .and_then(|raw| raw.parse::<u64>().ok())
        .unwrap_or(60);
    tokio::spawn(async move {
        loop {
            tokio::time::sleep(std::time::Duration::from_secs(sweep)).await;
            acp::reap_idle_sessions();
        }
    });
    // Background poller & scheduler for GitHub events, cron triggers, etc.
    let poll_interval = std::env::var("ZC_POLL_INTERVAL_SECS")
        .ok()
        .and_then(|v| v.parse::<u64>().ok())
        .unwrap_or(60);
    let sched_state = state.clone();
    if !workflow_worker {
        tokio::spawn(async move {
            scheduler::run_scheduler_loop(sched_state, poll_interval).await;
        });
    }
    // A restart used to orphan every adapter that was mid-turn: nothing ran
    // our cleanup, so the codex-acp children outlived the server. Stop them
    // before leaving, then exit.
    tokio::spawn(async move {
        wait_for_shutdown_signal().await;
        acp::shutdown_all_sessions().await;
        std::process::exit(0);
    });
    println!("[zero-code-rust] listening on http://{addr}");
    axum::serve(listener, app).await.expect("server error");
}

async fn wait_for_shutdown_signal() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let Ok(mut term) = signal(SignalKind::terminate()) else {
            return;
        };
        let Ok(mut int) = signal(SignalKind::interrupt()) else {
            return;
        };
        tokio::select! {
            _ = term.recv() => {}
            _ = int.recv() => {}
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
    }
}
