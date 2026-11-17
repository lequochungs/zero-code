//! Git operations for workflows use argument vectors, never interpolated shell scripts.
use crate::AppState;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use tokio::process::Command;

pub async fn git(cwd: &Path, args: &[&str]) -> Result<String, String> {
    let mut cmd = Command::new("git");
    cmd.current_dir(cwd)
        .args(args)
        .env("GIT_TERMINAL_PROMPT", "0")
        .kill_on_drop(true);
    let out = tokio::time::timeout(std::time::Duration::from_secs(120), cmd.output())
        .await
        .map_err(|_| "Git operation timed out".to_string())?
        .map_err(|e| e.to_string())?;
    if !out.status.success() {
        return Err(format!(
            "git {}: {}",
            args.first().unwrap_or(&""),
            String::from_utf8_lossy(&out.stderr).trim()
        ));
    }
    Ok(String::from_utf8_lossy(&out.stdout).trim().to_string())
}

fn repository(remote: &str) -> Option<String> {
    let path = remote.trim().trim_end_matches('/').trim_end_matches(".git");
    let tail = path
        .strip_prefix("https://github.com/")
        .or_else(|| path.strip_prefix("http://github.com/"))
        .or_else(|| path.strip_prefix("git@github.com:"))
        .or_else(|| path.strip_prefix("ssh://git@github.com/"))?;
    let parts: Vec<_> = tail.split('/').collect();
    (parts.len() == 2
        && parts.iter().all(|s| {
            !s.is_empty()
                && s.chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        }))
    .then(|| tail.to_string())
}

pub async fn resolve_workspace(state: &AppState, node: &Value) -> Result<Value, String> {
    let id = node["workspace_id"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("Select a registered workspace")?;
    let ws = state
        .workspaces
        .get(id)
        .ok_or("Workspace no longer exists")?;
    let cwd = std::fs::canonicalize(&ws.path).map_err(|e| e.to_string())?;
    let root = git(&cwd, &["rev-parse", "--show-toplevel"]).await?;
    let root = std::fs::canonicalize(root).map_err(|e| e.to_string())?;
    if root != cwd {
        return Err("Workspace must be the root of its Git repository".into());
    }
    let remote = git(&cwd, &["config", "--get", "remote.origin.url"]).await?;
    let repo = repository(&remote).ok_or("Workspace origin must point to a GitHub repository")?;
    let expected = node["repository"].as_str().unwrap_or("");
    if expected.is_empty() || !repo.eq_ignore_ascii_case(expected) {
        return Err(format!(
            "Workspace origin ({repo}) does not match event repository ({expected})"
        ));
    }
    let base = node["base_branch"]
        .as_str()
        .filter(|s| !s.is_empty())
        .unwrap_or("main");
    git(&cwd, &["check-ref-format", "--branch", base]).await?;
    Ok(json!({"workspace_id":id, "cwd":cwd, "repository":repo, "base_branch":base}))
}

pub fn referenced_cwd(node: &Value, context: &Value) -> Result<Option<PathBuf>, String> {
    let Some(from) = node["workspace_from"].as_str().filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let path = context["nodes"][from]["output"]["cwd"]
        .as_str()
        .ok_or_else(|| format!("Workspace node '{from}' has not produced a directory"))?;
    let cwd =
        std::fs::canonicalize(path).map_err(|e| format!("Workspace directory unavailable: {e}"))?;
    Ok(Some(cwd))
}

pub async fn create_worktree(
    data_dir: &Path,
    run_id: &str,
    node_id: &str,
    source: &Value,
) -> Result<Value, String> {
    let cwd = Path::new(
        source["cwd"]
            .as_str()
            .ok_or("Worktree requires a preceding Workspace node")?,
    );
    let base = source["base_branch"]
        .as_str()
        .ok_or("Missing base branch")?;
    // Always fetch the requested branch; stale local branches must not become the PR base.
    git(cwd, &["fetch", "--no-tags", "origin", base]).await?;
    let commit = git(cwd, &["rev-parse", "--verify", "FETCH_HEAD^{commit}"]).await?;
    let digest = |s: &str| {
        use sha2::{Digest, Sha256};
        format!("{:x}", Sha256::digest(s.as_bytes()))[..16].to_string()
    };
    let key = format!("{}-{}", digest(run_id), digest(node_id));
    let branch = format!("zero-code/{key}");
    let parent = data_dir.join("worktrees");
    std::fs::create_dir_all(&parent).map_err(|e| e.to_string())?;
    let parent = std::fs::canonicalize(parent).map_err(|e| e.to_string())?;
    let target = parent.join(&key);
    // Refuse collisions instead of resetting or adopting an unowned worktree.
    if target.exists() {
        return Err("Worktree already exists for this run; start a new run".into());
    }
    git(
        cwd,
        &[
            "worktree",
            "add",
            "-b",
            &branch,
            target.to_str().ok_or("Invalid worktree path")?,
            &commit,
        ],
    )
    .await?;
    Ok(
        json!({"cwd":target,"branch":branch,"base_commit":commit,"base_branch":base,
        "repository":source["repository"],"workspace_id":source["workspace_id"]}),
    )
}

pub async fn publish(cwd: &Path, params: &Value) -> Result<Value, String> {
    let branch = git(cwd, &["branch", "--show-current"]).await?;
    if !branch.starts_with("zero-code/") {
        return Err("Publish requires a managed zero-code worktree branch".into());
    }
    let message = params["message"]
        .as_str()
        .filter(|v| !v.trim().is_empty())
        .ok_or("Commit message is required")?;
    git(cwd, &["add", "--all"]).await?;
    let staged = git(cwd, &["diff", "--cached", "--name-only"]).await?;
    if staged.is_empty() {
        return Err("Agent produced no changes to publish".into());
    }
    git(cwd, &["commit", "-m", message]).await?;
    git(
        cwd,
        &[
            "push",
            "--set-upstream",
            "origin",
            &format!("HEAD:refs/heads/{branch}"),
        ],
    )
    .await?;
    Ok(json!({"branch":branch,"commit":git(cwd, &["rev-parse","HEAD"]).await?}))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn github_remote_identity() {
        assert_eq!(
            repository("git@github.com:owner/project.git"),
            Some("owner/project".into())
        );
        assert_eq!(
            repository("https://github.com/owner/project.git"),
            Some("owner/project".into())
        );
        assert_eq!(repository("https://evil.test/owner/project"), None);
        assert_eq!(repository("https://github.com/owner/project/extra"), None);
    }
    #[test]
    fn missing_workspace_reference_fails_closed() {
        assert!(referenced_cwd(&json!({"workspace_from":"missing"}), &json!({})).is_err());
    }
}

#[cfg(test)]
mod isolation_tests {
    use super::*;
    #[tokio::test]
    async fn worktree_tracks_fetched_base_without_touching_dirty_source() {
        let root = std::env::temp_dir().join(format!("zc-worktree-{}", uuid::Uuid::new_v4()));
        let source = root.join("source");
        std::fs::create_dir_all(&source).unwrap();
        git(&source, &["init", "-b", "main"]).await.unwrap();
        git(&source, &["config", "user.name", "Fixture"])
            .await
            .unwrap();
        git(&source, &["config", "user.email", "fixture@example.test"])
            .await
            .unwrap();
        std::fs::write(source.join("file.txt"), "base").unwrap();
        git(&source, &["add", "file.txt"]).await.unwrap();
        git(&source, &["commit", "-m", "fixture"]).await.unwrap();
        // Self remote keeps the test offline while exercising fetch and Git worktree.
        git(
            &source,
            &["remote", "add", "origin", source.to_str().unwrap()],
        )
        .await
        .unwrap();
        std::fs::write(source.join("file.txt"), "dirty user edit").unwrap();
        let ctx = json!({"cwd":source,"base_branch":"main","repository":"fixture/project","workspace_id":"fixture"});
        let tree = create_worktree(&root, "run-a", "tree", &ctx).await.unwrap();
        let cwd = Path::new(tree["cwd"].as_str().unwrap());
        assert_eq!(
            std::fs::read_to_string(cwd.join("file.txt")).unwrap(),
            "base"
        );
        assert_eq!(
            std::fs::read_to_string(source.join("file.txt")).unwrap(),
            "dirty user edit"
        );
        assert!(create_worktree(&root, "run-a", "tree", &ctx).await.is_err());
        assert_ne!(
            create_worktree(&root, "run-b", "tree", &ctx).await.unwrap()["branch"],
            tree["branch"]
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
