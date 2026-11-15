use axum::{
    body::Body,
    extract::{Path as AxumPath, Query, State},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    Json,
};
use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64_STANDARD};
use serde::{Deserialize, Serialize};
use std::{
    collections::HashSet,
    env, fs,
    path::{Path, PathBuf},
    process::Command,
    sync::{Arc, Mutex},
};
use uuid::Uuid;

use crate::AppState;

const MAX_FILE_BYTES: usize = 512 * 1024;
const MAX_LISTING_ENTRIES: usize = 400;
const MAX_TREE_PATHS: usize = 20_000;
const MAX_IMAGE_BYTES: usize = 4 * 1024 * 1024;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceRecord {
    pub id: String,
    pub name: String,
    pub path: String,
    #[serde(default)]
    pub created_at: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct RegistryFile {
    version: u32,
    workspaces: Vec<WorkspaceRecord>,
}

pub struct WorkspaceRegistry {
    file: PathBuf,
    workspaces: Mutex<Vec<WorkspaceRecord>>,
}

fn expand_home(input: &str) -> PathBuf {
    let home = env::var("HOME").unwrap_or_else(|_| "/".to_string());
    if input == "~" {
        return PathBuf::from(home);
    }
    if let Some(rest) = input.strip_prefix("~/") {
        return PathBuf::from(home).join(rest);
    }
    PathBuf::from(input)
}

impl WorkspaceRegistry {
    pub fn init(file: PathBuf, default_root: PathBuf) -> Arc<Self> {
        let mut list = Vec::new();
        let loaded = fs::read_to_string(&file)
            .ok()
            .and_then(|raw| serde_json::from_str::<RegistryFile>(&raw).ok());

        if let Some(parsed) = loaded {
            list = parsed.workspaces;
        } else if let Ok(canonical) = fs::canonicalize(&default_root) {
            let name = canonical
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_else(|| canonical.to_string_lossy().to_string());
            list.push(WorkspaceRecord {
                id: Uuid::new_v4().to_string(),
                name,
                path: canonical.to_string_lossy().to_string(),
                created_at: Some(chrono::Utc::now().to_rfc3339()),
            });
            if let Some(parent) = file.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if let Ok(json) = serde_json::to_string_pretty(&RegistryFile {
                version: 1,
                workspaces: list.clone(),
            }) {
                let _ = fs::write(&file, format!("{json}\n"));
            }
        }

        Arc::new(Self {
            file,
            workspaces: Mutex::new(list),
        })
    }

    pub fn list(&self) -> Vec<WorkspaceRecord> {
        self.workspaces.lock().unwrap().clone()
    }

    pub fn get(&self, id: &str) -> Option<WorkspaceRecord> {
        self.workspaces
            .lock()
            .unwrap()
            .iter()
            .find(|w| w.id == id)
            .cloned()
    }

    fn persist(&self, list: &[WorkspaceRecord]) {
        if let Some(parent) = self.file.parent() {
            let _ = fs::create_dir_all(parent);
        }
        if let Ok(json) = serde_json::to_string_pretty(&RegistryFile {
            version: 1,
            workspaces: list.to_vec(),
        }) {
            let _ = fs::write(&self.file, format!("{json}\n"));
        }
    }

    pub fn add(
        &self,
        path_str: &str,
        name: Option<String>,
    ) -> Result<(WorkspaceRecord, bool), (StatusCode, String)> {
        let trimmed = path_str.trim();
        if trimmed.is_empty() {
            return Err((
                StatusCode::BAD_REQUEST,
                "A folder path is required.".to_string(),
            ));
        }
        let expanded = expand_home(trimmed);
        let meta = fs::metadata(&expanded).map_err(|_| {
            (
                StatusCode::NOT_FOUND,
                format!("Folder not found: {}", expanded.display()),
            )
        })?;
        if !meta.is_dir() {
            return Err((
                StatusCode::BAD_REQUEST,
                format!("Not a folder: {}", expanded.display()),
            ));
        }
        let resolved = fs::canonicalize(&expanded).unwrap_or(expanded);
        let resolved_str = resolved.to_string_lossy().to_string();

        let mut list = self.workspaces.lock().unwrap();
        if let Some(existing) = list.iter().find(|w| w.path == resolved_str) {
            return Ok((existing.clone(), false));
        }

        let display_name = name
            .map(|n| n.trim().chars().take(80).collect::<String>())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| {
                resolved
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_else(|| resolved_str.clone())
            });

        let record = WorkspaceRecord {
            id: Uuid::new_v4().to_string(),
            name: display_name,
            path: resolved_str,
            created_at: Some(chrono::Utc::now().to_rfc3339()),
        };
        list.push(record.clone());
        self.persist(&list);
        Ok((record, true))
    }

    pub fn rename(&self, id: &str, name: &str) -> Result<WorkspaceRecord, (StatusCode, String)> {
        let trimmed: String = name.trim().chars().take(80).collect();
        if trimmed.is_empty() {
            return Err((StatusCode::BAD_REQUEST, "A name is required.".to_string()));
        }
        let mut list = self.workspaces.lock().unwrap();
        let Some(ws) = list.iter_mut().find(|w| w.id == id) else {
            return Err((StatusCode::NOT_FOUND, "Workspace not found.".to_string()));
        };
        ws.name = trimmed;
        let updated = ws.clone();
        self.persist(&list);
        Ok(updated)
    }

    pub fn remove(&self, id: &str) -> bool {
        let mut list = self.workspaces.lock().unwrap();
        let before = list.len();
        list.retain(|w| w.id != id);
        if list.len() != before {
            self.persist(&list);
            true
        } else {
            false
        }
    }
}

fn git_branch(root: &str) -> Option<String> {
    let out = Command::new("git")
        .args(["rev-parse", "--abbrev-ref", "HEAD"])
        .current_dir(root)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let b = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if b.is_empty() || b == "HEAD" {
        None
    } else {
        Some(b)
    }
}

fn resolve_inside_root(root: &Path, requested: &str) -> Option<PathBuf> {
    let root_str = root.to_string_lossy();
    let stripped = requested
        .strip_prefix("file://")
        .unwrap_or(requested)
        .trim();
    let rel_part = if let Some(after_root) = stripped.strip_prefix(root_str.as_ref()) {
        after_root.trim_start_matches('/')
    } else {
        stripped.trim_start_matches('/')
    };
    let candidate = if rel_part.is_empty() || rel_part == "." {
        root.to_path_buf()
    } else {
        root.join(rel_part)
    };
    let mut normalized = PathBuf::new();
    for comp in candidate.components() {
        match comp {
            std::path::Component::ParentDir => {
                normalized.pop();
            }
            std::path::Component::CurDir => {}
            other => normalized.push(other),
        }
    }
    if normalized.starts_with(root) {
        Some(normalized)
    } else {
        None
    }
}

fn to_workspace_path(root: &Path, absolute: &Path) -> String {
    absolute
        .strip_prefix(root)
        .unwrap_or(absolute)
        .to_string_lossy()
        .replace('\\', "/")
}

fn ignored_dirs() -> HashSet<&'static str> {
    HashSet::from([
        "node_modules",
        ".git",
        "build",
        "dist",
        "coverage",
        ".react-router",
        ".next",
        ".vercel",
        ".tmp",
        "target",
    ])
}

#[derive(Deserialize)]
pub struct FsDirsQuery {
    path: Option<String>,
}

pub async fn get_fs_dirs(Query(q): Query<FsDirsQuery>) -> Response {
    let home = env::var("HOME").unwrap_or_else(|_| "/".to_string());
    let target = q
        .path
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .map(expand_home)
        .unwrap_or_else(|| PathBuf::from(&home));

    let Ok(resolved) = fs::canonicalize(&target) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Folder not found: {}", target.display()) })),
        )
            .into_response();
    };

    let parent = resolved
        .parent()
        .map(|p| p.to_string_lossy().to_string());

    let mut entries = Vec::new();
    if let Ok(rd) = fs::read_dir(&resolved) {
        for entry in rd.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            if let Ok(ft) = entry.file_type() {
                if ft.is_dir() {
                    let p = entry.path();
                    let is_repo = p.join(".git").exists();
                    entries.push(serde_json::json!({
                        "name": name,
                        "path": p.to_string_lossy(),
                        "isRepo": is_repo,
                    }));
                }
            }
        }
    }
    entries.sort_by(|a, b| {
        let na = a.get("name").and_then(|v| v.as_str()).unwrap_or("");
        let nb = b.get("name").and_then(|v| v.as_str()).unwrap_or("");
        na.cmp(nb)
    });
    let truncated = entries.len() > 250;
    entries.truncate(250);

    Json(serde_json::json!({
        "path": resolved.to_string_lossy(),
        "parent": parent,
        "home": home,
        "entries": entries,
        "truncated": truncated,
    }))
    .into_response()
}

pub async fn list_workspaces(State(state): State<Arc<AppState>>) -> Response {
    let list = state.workspaces.list();
    let enriched: Vec<serde_json::Value> = list
        .into_iter()
        .map(|ws| {
            let branch = git_branch(&ws.path);
            serde_json::json!({
                "id": ws.id,
                "name": ws.name,
                "path": ws.path,
                "createdAt": ws.created_at,
                "branch": branch,
            })
        })
        .collect();
    Json(serde_json::json!({ "workspaces": enriched })).into_response()
}

#[derive(Deserialize)]
pub struct AddWorkspaceBody {
    path: Option<String>,
    name: Option<String>,
}

pub async fn add_workspace(
    State(state): State<Arc<AppState>>,
    Json(body): Json<AddWorkspaceBody>,
) -> Response {
    match state
        .workspaces
        .add(&body.path.unwrap_or_default(), body.name)
    {
        Ok((workspace, created)) => (
            if created {
                StatusCode::CREATED
            } else {
                StatusCode::OK
            },
            Json(serde_json::json!({ "workspace": workspace, "created": created })),
        )
            .into_response(),
        Err((status, msg)) => {
            (status, Json(serde_json::json!({ "error": msg }))).into_response()
        }
    }
}

pub async fn get_workspace(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    match state.workspaces.get(&id) {
        Some(ws) => Json(serde_json::json!({ "workspace": ws })).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Workspace not found" })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct RenameBody {
    name: Option<String>,
}

pub async fn patch_workspace(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
    Json(body): Json<RenameBody>,
) -> Response {
    match state
        .workspaces
        .rename(&id, &body.name.unwrap_or_default())
    {
        Ok(ws) => Json(serde_json::json!({ "workspace": ws })).into_response(),
        Err((status, msg)) => {
            (status, Json(serde_json::json!({ "error": msg }))).into_response()
        }
    }
}

pub async fn delete_workspace(
    State(state): State<Arc<AppState>>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let removed = state.workspaces.remove(&id);
    (
        if removed {
            StatusCode::OK
        } else {
            StatusCode::NOT_FOUND
        },
        Json(serde_json::json!({ "removed": removed })),
    )
        .into_response()
}

#[derive(Deserialize)]
pub struct PathQuery {
    path: Option<String>,
}

pub async fn workspace_action(
    State(state): State<Arc<AppState>>,
    AxumPath((id, action)): AxumPath<(String, String)>,
    Query(q): Query<PathQuery>,
) -> Response {
    let Some(ws) = state.workspaces.get(&id) else {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Workspace not found" })),
        )
            .into_response();
    };
    let root = PathBuf::from(&ws.path);

    match action.as_str() {
        "info" => Json(serde_json::json!({
            "id": ws.id,
            "name": ws.name,
            "root": ws.path,
        }))
        .into_response(),

        "tree" => {
            let req_path = q.path.unwrap_or_default();
            let Some(abs) = resolve_inside_root(&root, &req_path) else {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": "Invalid path" })),
                )
                    .into_response();
            };
            let ignored = ignored_dirs();
            let mut entries = Vec::new();
            if let Ok(rd) = fs::read_dir(&abs) {
                for entry in rd.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
                    if is_dir && ignored.contains(name.as_str()) {
                        continue;
                    }
                    let ep = entry.path();
                    let size = if !is_dir {
                        fs::metadata(&ep).ok().map(|m| m.len())
                    } else {
                        None
                    };
                    entries.push(serde_json::json!({
                        "name": name,
                        "path": to_workspace_path(&root, &ep),
                        "kind": if is_dir { "directory" } else { "file" },
                        "size": size,
                    }));
                }
            }
            entries.truncate(MAX_LISTING_ENTRIES);
            Json(serde_json::json!({
                "id": ws.id,
                "name": ws.name,
                "root": ws.path,
                "path": to_workspace_path(&root, &abs),
                "entries": entries,
            }))
            .into_response()
        }

        "files" => {
            let mut paths: Vec<String> = Vec::new();
            if let Ok(out) = Command::new("git")
                .args([
                    "ls-files",
                    "-z",
                    "--cached",
                    "--others",
                    "--exclude-standard",
                ])
                .current_dir(&root)
                .output()
            {
                if out.status.success() {
                    paths = out
                        .stdout
                        .split(|&b| b == 0)
                        .filter(|s| !s.is_empty())
                        .map(|s| String::from_utf8_lossy(s).to_string())
                        .collect();
                }
            }
            if paths.is_empty() {
                fn walk(
                    root: &Path,
                    dir: &Path,
                    depth: usize,
                    ignored: &HashSet<&str>,
                    out: &mut Vec<String>,
                ) {
                    if out.len() >= MAX_TREE_PATHS || depth > 16 {
                        return;
                    }
                    let Ok(rd) = fs::read_dir(dir) else { return };
                    for entry in rd.flatten() {
                        if out.len() >= MAX_TREE_PATHS {
                            return;
                        }
                        let name = entry.file_name().to_string_lossy().to_string();
                        let p = entry.path();
                        if p.is_dir() {
                            if !ignored.contains(name.as_str()) {
                                walk(root, &p, depth + 1, ignored, out);
                            }
                        } else if p.is_file() {
                            out.push(to_workspace_path(root, &p));
                        }
                    }
                }
                walk(&root, &root, 0, &ignored_dirs(), &mut paths);
            }
            paths.sort();
            paths.truncate(MAX_TREE_PATHS);
            Json(serde_json::json!({
                "id": ws.id,
                "name": ws.name,
                "root": ws.path,
                "paths": paths,
            }))
            .into_response()
        }

        "file" => {
            let req_path = q.path.unwrap_or_default();
            let Some(abs) = resolve_inside_root(&root, &req_path) else {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": "Invalid path" })),
                )
                    .into_response();
            };
            let Ok(meta) = fs::metadata(&abs) else {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": "Not a file" })),
                )
                    .into_response();
            };
            if !meta.is_file() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": "Not a file" })),
                )
                    .into_response();
            }
            let ext = abs
                .extension()
                .map(|e| e.to_string_lossy().to_lowercase())
                .unwrap_or_default();
            let image_mime = match ext.as_str() {
                "png" => Some("image/png"),
                "jpg" | "jpeg" => Some("image/jpeg"),
                "gif" => Some("image/gif"),
                "webp" => Some("image/webp"),
                "bmp" => Some("image/bmp"),
                "ico" => Some("image/x-icon"),
                "avif" => Some("image/avif"),
                _ => None,
            };
            let size = meta.len() as usize;
            let rel = to_workspace_path(&root, &abs);
            if let Some(mime) = image_mime {
                if size <= MAX_IMAGE_BYTES {
                    if let Ok(bytes) = fs::read(&abs) {
                        let b64 = BASE64_STANDARD.encode(&bytes);
                        return Json(serde_json::json!({
                            "path": rel,
                            "size": size,
                            "truncated": false,
                            "content": "",
                            "kind": "image",
                            "mimeType": mime,
                            "dataUrl": format!("data:{mime};base64,{b64}"),
                        }))
                        .into_response();
                    }
                }
            }
            if size > MAX_FILE_BYTES * 8 {
                return (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    Json(serde_json::json!({
                        "path": rel,
                        "size": size,
                        "truncated": false,
                        "content": "",
                        "kind": "binary",
                        "error": "File is too large to preview",
                    })),
                )
                    .into_response();
            }
            let Ok(bytes) = fs::read(&abs) else {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": "Failed to read file" })),
                )
                    .into_response();
            };
            if bytes.contains(&0) {
                return (
                    StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    Json(serde_json::json!({
                        "path": rel,
                        "size": size,
                        "truncated": false,
                        "content": "",
                        "kind": "binary",
                        "error": "Binary file",
                    })),
                )
                    .into_response();
            }
            let truncated = bytes.len() > MAX_FILE_BYTES;
            let slice = &bytes[..bytes.len().min(MAX_FILE_BYTES)];
            let content = String::from_utf8_lossy(slice).to_string();
            Json(serde_json::json!({
                "path": rel,
                "size": size,
                "truncated": truncated,
                "content": content,
                "kind": "text",
            }))
            .into_response()
        }

        "raw" => {
            let raw_input = q.path.unwrap_or_default();
            let req_path = raw_input
                .trim()
                .strip_prefix("file://")
                .unwrap_or(raw_input.trim())
                .to_string();
            if req_path.is_empty() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": "Missing path" })),
                )
                    .into_response();
            }

            let mut candidates: Vec<PathBuf> = Vec::new();
            if let Some(in_root) = resolve_inside_root(&root, &req_path) {
                candidates.push(in_root);
            }
            if let Some(after_vm) = req_path.strip_prefix("/home/cua/workspace/") {
                let vm_home = state.data_dir.join("vm-home");
                if let Some(in_vm) = resolve_inside_root(&vm_home, after_vm) {
                    candidates.push(in_vm);
                }
            }
            if let Some(after_tmp) = req_path.strip_prefix("/tmp/") {
                let ext = Path::new(after_tmp)
                    .extension()
                    .map(|e| e.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                let is_img = matches!(
                    ext.as_str(),
                    "png" | "jpg" | "jpeg" | "gif" | "webp" | "bmp" | "ico" | "avif"
                );
                if is_img {
                    if let Some(in_tmp) = resolve_inside_root(Path::new("/tmp"), after_tmp) {
                        candidates.push(in_tmp);
                    }
                }
            }

            for candidate in candidates {
                let Ok(meta) = fs::metadata(&candidate) else {
                    continue;
                };
                if !meta.is_file() || (meta.len() as usize) > MAX_IMAGE_BYTES * 4 {
                    continue;
                }
                let Ok(bytes) = fs::read(&candidate) else {
                    continue;
                };
                let ext = candidate
                    .extension()
                    .map(|e| e.to_string_lossy().to_lowercase())
                    .unwrap_or_default();
                let mime = match ext.as_str() {
                    "png" => "image/png",
                    "jpg" | "jpeg" => "image/jpeg",
                    "gif" => "image/gif",
                    "webp" => "image/webp",
                    "bmp" => "image/bmp",
                    "ico" => "image/x-icon",
                    "avif" => "image/avif",
                    "svg" => "image/svg+xml",
                    _ => "application/octet-stream",
                };
                if let Ok(res) = Response::builder()
                    .status(StatusCode::OK)
                    .header(header::CONTENT_TYPE, mime)
                    .header(header::CACHE_CONTROL, "no-cache")
                    .body(Body::from(bytes))
                {
                    return res;
                }
            }

            (
                StatusCode::NOT_FOUND,
                Json(serde_json::json!({ "error": "File not found" })),
            )
                .into_response()
        }

        "git" => {
            let changes = git_status(&ws.path);
            Json(serde_json::json!({
                "id": ws.id,
                "name": ws.name,
                "root": ws.path,
                "available": changes.is_some(),
                "changes": changes.unwrap_or_default(),
                "branch": git_branch(&ws.path),
            }))
            .into_response()
        }

        "diff" => {
            let req_path = q.path.unwrap_or_default();
            let Some(abs) = resolve_inside_root(&root, &req_path) else {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": "Invalid path" })),
                )
                    .into_response();
            };
            let changes = git_status(&ws.path).unwrap_or_default();
            let status_code = changes
                .iter()
                .find(|c| c.get("path").and_then(|v| v.as_str()) == Some(req_path.as_str()))
                .and_then(|c| c.get("status").and_then(|v| v.as_str()))
                .map(String::from);

            let exists = abs.is_file();
            let original = git_original_text(&ws.path, &req_path);
            let mut modified = String::new();
            let mut binary = false;
            if exists {
                if let Ok(bytes) = fs::read(&abs) {
                    if bytes.contains(&0) {
                        binary = true;
                    } else {
                        modified =
                            String::from_utf8_lossy(&bytes[..bytes.len().min(MAX_FILE_BYTES)])
                                .to_string();
                    }
                }
            }
            let st = status_code.unwrap_or_else(|| {
                if exists {
                    "??".to_string()
                } else {
                    "D".to_string()
                }
            });
            let is_untracked = st == "??" || (original.is_empty() && exists);
            Json(serde_json::json!({
                "path": req_path,
                "status": st,
                "original": if is_untracked { "" } else { &original },
                "modified": modified,
                "binary": binary,
                "deleted": !exists,
                "truncated": false,
            }))
            .into_response()
        }

        _ => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Unknown action" })),
        )
            .into_response(),
    }
}

fn git_status(root: &str) -> Option<Vec<serde_json::Value>> {
    let out = Command::new("git")
        .args(["status", "--porcelain=v1", "-z"])
        .current_dir(root)
        .output()
        .ok()?;
    if !out.status.success() {
        return None;
    }
    let mut changes = Vec::new();
    for rec in out.stdout.split(|&b| b == 0) {
        if rec.len() < 4 {
            continue;
        }
        let s = String::from_utf8_lossy(rec);
        let status = s.get(0..2).unwrap_or("??").trim();
        let file_path = s.get(3..).unwrap_or("").trim();
        if !file_path.is_empty() {
            changes.push(serde_json::json!({
                "path": file_path,
                "status": if status.is_empty() { "??" } else { status },
            }));
        }
    }
    Some(changes)
}

fn git_original_text(root: &str, requested: &str) -> String {
    for spec in [format!(":{requested}"), format!("HEAD:{requested}")] {
        if let Ok(out) = Command::new("git")
            .args(["show", &spec])
            .current_dir(root)
            .output()
        {
            if out.status.success() {
                return String::from_utf8_lossy(&out.stdout).to_string();
            }
        }
    }
    String::new()
}
