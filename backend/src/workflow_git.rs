//! Git operations for workflows use argument vectors, never interpolated shell scripts.
use crate::AppState;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock, Weak};
use tokio::process::Command;

pub async fn lock_worktree(cwd: &Path) -> tokio::sync::OwnedMutexGuard<()> {
    type Locks = Mutex<std::collections::HashMap<PathBuf, Weak<tokio::sync::Mutex<()>>>>;
    static LOCKS: OnceLock<Locks> = OnceLock::new();
    let lock = {
        let mut locks = LOCKS.get_or_init(Mutex::default).lock().unwrap();
        locks.retain(|_, value| value.strong_count() > 0);
        let lock = locks.get(cwd).and_then(Weak::upgrade).unwrap_or_default();
        locks.insert(cwd.to_path_buf(), Arc::downgrade(&lock));
        lock
    };
    lock.lock_owned().await
}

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
    Ok(
        json!({"workspace_id":id, "cwd":cwd, "repository":repo, "base_branch":base,"origin_url":remote}),
    )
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
    pr: Option<&Value>,
) -> Result<Value, String> {
    let cwd = Path::new(
        source["cwd"]
            .as_str()
            .ok_or("Worktree requires a preceding Workspace node")?,
    );
    let base = source["base_branch"]
        .as_str()
        .ok_or("Missing base branch")?;
    let origin = git(cwd, &["remote", "get-url", "origin"]).await?;
    let push_origin = git(cwd, &["remote", "get-url", "--push", "origin"]).await?;
    if source["origin_url"]
        .as_str()
        .is_some_and(|expected| expected != origin)
        || repository(&origin).is_some_and(|repo| {
            !source["repository"]
                .as_str()
                .is_some_and(|expected| expected.eq_ignore_ascii_case(&repo))
        })
    {
        return Err("Workspace origin changed after repository selection".into());
    }
    if origin != push_origin
        && !repository(&push_origin)
            .zip(repository(&origin))
            .is_some_and(|(push, fetch)| push.eq_ignore_ascii_case(&fetch))
    {
        return Err("Origin push URL points to a different repository".into());
    }
    let digest = |s: &str| {
        use sha2::{Digest, Sha256};
        format!("{:x}", Sha256::digest(s.as_bytes()))[..16].to_string()
    };
    let key = format!("{}-{}", digest(run_id), digest(node_id));
    let branch = format!("zero-code/{key}");
    git(cwd, &["check-ref-format", "--branch", base]).await?;
    let base_ref = format!("refs/zero-code/{key}/base");
    // FETCH_HEAD and remote-tracking branches are shared by every worktree.
    // Resolve only refs unique to this run, including during concurrent fetches.
    let base_spec = format!("refs/heads/{base}:{base_ref}");
    let head_ref = format!("refs/zero-code/{key}/head");
    if let Some(pr) = pr {
        if pr["base_branch"].as_str() != Some(base) {
            return Err("PR base branch does not match the selected workspace base".into());
        }
        let number = pr["number"].as_u64().ok_or("Missing PR number")?;
        let head_spec = format!("refs/pull/{number}/head:{head_ref}");
        git(
            cwd,
            &[
                "fetch",
                "--no-tags",
                "--no-write-fetch-head",
                &origin,
                &base_spec,
                &head_spec,
            ],
        )
        .await?;
    } else {
        git(
            cwd,
            &[
                "fetch",
                "--no-tags",
                "--no-write-fetch-head",
                &origin,
                &base_spec,
            ],
        )
        .await?;
    }
    let base_commit = git(
        cwd,
        &["rev-parse", "--verify", &format!("{base_ref}^{{commit}}")],
    )
    .await?;
    let commit = if let Some(pr) = pr {
        let commit = git(
            cwd,
            &["rev-parse", "--verify", &format!("{head_ref}^{{commit}}")],
        )
        .await?;
        if Some(commit.as_str()) != pr["head_sha"].as_str() {
            return Err("PR head changed during checkout; start a new run".into());
        }
        commit
    } else {
        base_commit.clone()
    };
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
    let common = git(
        &target,
        &["rev-parse", "--path-format=absolute", "--git-common-dir"],
    )
    .await?;
    let git_dir = git(&target, &["rev-parse", "--absolute-git-dir"]).await?;
    Ok(json!({
        "cwd":target,"branch":branch,"base_commit":base_commit,"base_branch":base,
        "start_commit":commit,"run_id":run_id,"git_common_dir":common,"git_dir":git_dir,
        "origin_url":origin,"push_origin_url":push_origin,"push_branch":pr.map(|p| p["head_branch"].clone()).unwrap_or(json!(branch)),
        "head_sha":pr.map(|p| p["head_sha"].clone()).unwrap_or(Value::Null),
        "pull_number":pr.map(|p| p["number"].clone()).unwrap_or(Value::Null),
        "repository":source["repository"],"workspace_id":source["workspace_id"]
    }))
}

pub async fn verify_binding(binding: &Value, run_id: &str) -> Result<PathBuf, String> {
    if binding["run_id"].as_str() != Some(run_id) {
        return Err("Worktree belongs to another run or has no run binding".into());
    }
    let cwd = PathBuf::from(
        binding["cwd"]
            .as_str()
            .ok_or("Missing bound worktree path")?,
    );
    if std::fs::canonicalize(&cwd).map_err(|e| e.to_string())? != cwd {
        return Err("Worktree path changed".into());
    }
    for (args, expected, label) in [
        (
            vec!["rev-parse", "--show-toplevel"],
            &binding["cwd"],
            "root",
        ),
        (
            vec!["branch", "--show-current"],
            &binding["branch"],
            "branch",
        ),
        (
            vec!["rev-parse", "--absolute-git-dir"],
            &binding["git_dir"],
            "Git directory",
        ),
        (
            vec!["rev-parse", "--path-format=absolute", "--git-common-dir"],
            &binding["git_common_dir"],
            "repository",
        ),
        (
            vec!["remote", "get-url", "origin"],
            &binding["origin_url"],
            "origin",
        ),
        (
            vec!["remote", "get-url", "--push", "origin"],
            &binding["push_origin_url"],
            "push origin",
        ),
    ] {
        if Some(git(&cwd, &args).await?.as_str()) != expected.as_str() {
            return Err(format!("Worktree {label} no longer matches this run"));
        }
    }
    let start = binding["start_commit"]
        .as_str()
        .ok_or("Missing bound starting commit")?;
    git(&cwd, &["merge-base", "--is-ancestor", start, "HEAD"])
        .await
        .map_err(|_| "Worktree history no longer descends from its bound starting commit")?;
    Ok(cwd)
}

fn verify_pr_identity(binding: &Value, snapshot: &Value) -> Result<(), String> {
    if binding["repository"] != snapshot["repository"]
        || binding["push_branch"] != snapshot["head_branch"]
        || binding["base_branch"] != snapshot["base_branch"]
        || binding["pull_number"]
            .as_u64()
            .is_some_and(|n| Some(n) != snapshot["number"].as_u64())
    {
        return Err("PR repository, number, or branches do not match this worktree".into());
    }
    Ok(())
}

/// The PR API can briefly return the pre-push SHA. Only wait for it while the
/// actual remote branch still points at the exact local commit we verified.
pub async fn verify_pr_binding(binding: &Value, snapshot: &Value) -> Result<Value, String> {
    let repo = binding["repository"]
        .as_str()
        .ok_or("Missing bound repository")?;
    let number = snapshot["number"].as_u64().ok_or("Missing PR number")?;
    tokio::time::timeout(
        std::time::Duration::from_secs(30),
        verify_pr_binding_with_refresh(
            binding,
            snapshot.clone(),
            || async {
                crate::workflow_github::pr_snapshot(
                    repo,
                    &crate::workflow_github::pull_request(repo, number).await?,
                )
            },
            std::time::Duration::from_secs(2),
            10,
        ),
    )
    .await
    .map_err(|_| {
        "Timed out confirming PR head; no checkout or remote branch was changed".to_string()
    })?
}

async fn verify_pr_binding_with_refresh<F, Fut>(
    binding: &Value,
    mut snapshot: Value,
    mut refresh: F,
    retry_delay: std::time::Duration,
    attempts: usize,
) -> Result<Value, String>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
{
    let cwd = verify_binding(binding, binding["run_id"].as_str().unwrap_or("")).await?;
    let local = git(&cwd, &["rev-parse", "HEAD"]).await?;
    let number = snapshot["number"].as_u64().ok_or("Missing PR number")?;
    let branch = binding["push_branch"]
        .as_str()
        .ok_or("Missing push branch")?;
    let remote_url = binding["push_origin_url"]
        .as_str()
        .ok_or("Missing push URL")?;
    let refname = format!("refs/heads/{branch}");
    for attempt in 0..attempts {
        verify_pr_identity(binding, &snapshot)?;
        if snapshot["number"].as_u64() != Some(number) {
            return Err("GitHub returned a different PR during confirmation".into());
        }
        verify_binding(binding, binding["run_id"].as_str().unwrap_or("")).await?;
        if git(&cwd, &["rev-parse", "HEAD"]).await? != local {
            return Err("Local HEAD changed during PR confirmation".into());
        }
        let refs = git(&cwd, &["ls-remote", "--heads", remote_url, &refname]).await?;
        let remote = refs.split_whitespace().next().unwrap_or("(missing)");
        let api = snapshot["head_sha"].as_str().ok_or("Missing PR head SHA")?;
        if remote != local {
            return Err(format!(
                "PR branch {branch} changed on remote: local={local}, remote={remote}, API={api}; refusing stale confirmation"
            ));
        }
        if api == local {
            return Ok(snapshot);
        }
        // An unrelated/newer API head is not post-push propagation delay.
        git(&cwd, &["merge-base", "--is-ancestor", api, &local])
            .await
            .map_err(|_| format!("PR API head is not an ancestor of the verified commit: local={local}, remote={remote}, API={api}"))?;
        if attempt + 1 == attempts {
            return Err(format!(
                "GitHub PR API has not caught up after push: local={local}, remote={remote}, API={api}; retry confirmation later"
            ));
        }
        tokio::time::sleep(retry_delay).await;
        snapshot = refresh().await?;
    }
    Err("PR confirmation requires at least one attempt".into())
}

pub async fn review_fingerprint(cwd: &Path) -> Result<String, String> {
    use sha2::{Digest, Sha256};
    let mut digest = Sha256::new();
    for args in [
        vec!["rev-parse", "HEAD"],
        vec!["status", "--porcelain", "--untracked-files=all"],
        vec!["diff", "--binary", "HEAD"],
    ] {
        let value = git(cwd, &args).await?;
        digest.update(value.len().to_le_bytes());
        digest.update(value.as_bytes());
    }
    let untracked = git(cwd, &["ls-files", "--others", "--exclude-standard", "-z"]).await?;
    let mut bytes = 0u64;
    for path in untracked.split('\0').filter(|s| !s.is_empty()) {
        let path = cwd.join(path);
        let metadata = std::fs::symlink_metadata(&path).map_err(|e| e.to_string())?;
        digest.update(metadata.len().to_le_bytes());
        if metadata.file_type().is_symlink() {
            let target = std::fs::read_link(path).map_err(|e| e.to_string())?;
            digest.update(target.as_os_str().as_encoded_bytes());
        } else {
            bytes = bytes.saturating_add(metadata.len());
            if bytes > 25 * 1024 * 1024 {
                return Err("Too many untracked bytes to verify a read-only review".into());
            }
            digest.update(std::fs::read(path).map_err(|e| e.to_string())?);
        }
    }
    Ok(hex::encode(digest.finalize()))
}

pub async fn publish(cwd: &Path, params: &Value, binding: &Value) -> Result<Value, String> {
    verify_binding(binding, binding["run_id"].as_str().unwrap_or("")).await?;
    let branch = binding["push_branch"]
        .as_str()
        .ok_or("Missing bound push branch")?;
    git(cwd, &["check-ref-format", "--branch", branch]).await?;
    let expected = params["expected_head"].as_str().filter(|s| !s.is_empty());
    if let Some(expected) = expected {
        // The lease is an atomic compare-and-swap, never permission to rewrite history.
        git(cwd, &["merge-base", "--is-ancestor", expected, "HEAD"])
            .await
            .map_err(|_| {
                "Update must descend from the expected PR head; refusing history rewrite"
            })?;
    }
    if let Some(number) = params["pull_number"]
        .as_u64()
        .or_else(|| params["pull_number"].as_str()?.parse().ok())
    {
        let repo = binding["repository"]
            .as_str()
            .ok_or("Missing bound repository")?;
        let snapshot = crate::workflow_github::pr_snapshot(
            repo,
            &crate::workflow_github::pull_request(repo, number).await?,
        )?;
        if snapshot["head_branch"].as_str() != Some(branch)
            || snapshot["base_branch"] != binding["base_branch"]
            || snapshot["head_sha"].as_str() != expected
            || binding["pull_number"].as_u64().is_some_and(|n| n != number)
        {
            return Err(
                "PR changed since review or does not match this worktree; refusing push".into(),
            );
        }
    }
    let refname = format!("refs/heads/{branch}");
    let push_url = binding["push_origin_url"]
        .as_str()
        .ok_or("Missing bound push URL")?;
    let remote = git(cwd, &["ls-remote", "--heads", push_url, &refname]).await?;
    let remote_sha = remote.split_whitespace().next();
    if remote_sha != expected {
        return Err(
            "Remote branch changed or already exists; refusing to publish stale code".into(),
        );
    }
    let message = params["message"]
        .as_str()
        .filter(|v| !v.trim().is_empty())
        .ok_or("Commit message is required")?;
    git(cwd, &["add", "--all"]).await?;
    let staged = git(cwd, &["diff", "--cached", "--name-only"]).await?;
    if staged.is_empty() && params["allow_empty"] != true {
        return Err("Agent produced no changes to publish".into());
    }
    if !staged.is_empty() {
        git(cwd, &["commit", "-m", message]).await?;
    }
    verify_binding(binding, binding["run_id"].as_str().unwrap_or("")).await?;
    git(
        cwd,
        &[
            "push",
            &format!("--force-with-lease={refname}:{}", expected.unwrap_or("")),
            push_url,
            &format!("HEAD:{refname}"),
        ],
    )
    .await?;
    Ok(
        json!({"branch":branch,"commit":git(cwd, &["rev-parse","HEAD"]).await?,"changed":!staged.is_empty()}),
    )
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
    async fn review_detects_edits_to_preexisting_untracked_files() {
        let (root, source) = fixture().await;
        let cwd = Path::new(source["cwd"].as_str().unwrap());
        std::fs::write(cwd.join("note.txt"), "before review").unwrap();
        let before = review_fingerprint(cwd).await.unwrap();
        std::fs::write(cwd.join("note.txt"), "after review").unwrap();
        assert_ne!(review_fingerprint(cwd).await.unwrap(), before);
        std::fs::remove_dir_all(root).unwrap();
    }
    async fn fixture() -> (PathBuf, Value) {
        let root = std::env::temp_dir().join(format!("zc-pr-isolation-{}", uuid::Uuid::new_v4()));
        let source = root.join("source");
        let remote = root.join("remote.git");
        std::fs::create_dir_all(&source).unwrap();
        git(&source, &["init", "-b", "main"]).await.unwrap();
        git(&source, &["config", "user.name", "Fixture"])
            .await
            .unwrap();
        git(&source, &["config", "user.email", "fixture@example.test"])
            .await
            .unwrap();
        std::fs::write(source.join("file.txt"), "base").unwrap();
        git(&source, &["add", "."]).await.unwrap();
        git(&source, &["commit", "-m", "base"]).await.unwrap();
        git(&source, &["init", "--bare", remote.to_str().unwrap()])
            .await
            .unwrap();
        git(
            &source,
            &["remote", "add", "origin", remote.to_str().unwrap()],
        )
        .await
        .unwrap();
        git(&source, &["push", "origin", "main"]).await.unwrap();
        (
            root,
            json!({"cwd":source,"base_branch":"main","repository":"fixture/project","workspace_id":"fixture"}),
        )
    }

    #[tokio::test]
    async fn confirmation_waits_for_stale_api_and_returns_the_pushed_head() {
        let (root, source) = fixture().await;
        let tree = create_worktree(&root, "confirm-run", "tree", &source, None)
            .await
            .unwrap();
        let cwd = Path::new(tree["cwd"].as_str().unwrap());
        std::fs::write(cwd.join("file.txt"), "implementation").unwrap();
        let initial = publish(cwd, &json!({"message":"Implement"}), &tree)
            .await
            .unwrap();
        let stale = json!({
            "number":17, "repository":"fixture/project",
            "head_branch":tree["push_branch"], "base_branch":"main",
            "head_sha":initial["commit"]
        });
        std::fs::write(cwd.join("file.txt"), "review fix").unwrap();
        let pushed = publish(
            cwd,
            &json!({"message":"Fix review", "expected_head":initial["commit"]}),
            &tree,
        )
        .await
        .unwrap();
        let mut fresh = stale.clone();
        fresh["head_sha"] = pushed["commit"].clone();
        let mut requests = 0;
        let confirmed = verify_pr_binding_with_refresh(
            &tree,
            stale.clone(),
            || {
                requests += 1;
                std::future::ready(Ok(if requests == 1 {
                    stale.clone()
                } else {
                    fresh.clone()
                }))
            },
            std::time::Duration::ZERO,
            3,
        )
        .await
        .unwrap();
        assert_eq!(requests, 2);
        assert_eq!(confirmed["head_sha"], pushed["commit"]);
        assert_eq!(
            git(cwd, &["rev-parse", "HEAD"]).await.unwrap(),
            pushed["commit"]
        );
        let error = verify_pr_binding_with_refresh(
            &tree,
            stale.clone(),
            || std::future::ready(Ok(stale.clone())),
            std::time::Duration::ZERO,
            2,
        )
        .await
        .unwrap_err();
        assert!(error.contains("has not caught up"));
        assert!(error.contains(pushed["commit"].as_str().unwrap()));

        // A cached API success must not hide a real remote update.
        let refname = format!("refs/heads/{}", tree["push_branch"].as_str().unwrap());
        git(
            &root.join("remote.git"),
            &["update-ref", &refname, initial["commit"].as_str().unwrap()],
        )
        .await
        .unwrap();
        let error = verify_pr_binding_with_refresh(
            &tree,
            fresh,
            || std::future::ready(Err("Must reject remote changes without retrying API".into())),
            std::time::Duration::ZERO,
            3,
        )
        .await
        .unwrap_err();
        assert!(error.contains("changed on remote"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn confirmation_rejects_retargeted_pr_and_checkout_changes_during_refresh() {
        let (root, source) = fixture().await;
        let tree = create_worktree(&root, "confirm-run", "tree", &source, None)
            .await
            .unwrap();
        let cwd = Path::new(tree["cwd"].as_str().unwrap());
        std::fs::write(cwd.join("file.txt"), "implementation").unwrap();
        let pushed = publish(cwd, &json!({"message":"Implement"}), &tree)
            .await
            .unwrap();
        let stale = json!({
            "number":17, "repository":"fixture/project",
            "head_branch":tree["push_branch"], "base_branch":"main",
            "head_sha":tree["start_commit"]
        });
        let mut retargeted = stale.clone();
        retargeted["base_branch"] = json!("another-base");
        assert!(verify_pr_binding_with_refresh(
            &tree,
            stale.clone(),
            || std::future::ready(Ok(retargeted.clone())),
            std::time::Duration::ZERO,
            2,
        )
        .await
        .unwrap_err()
        .contains("branches do not match"));

        let mut fresh = stale.clone();
        fresh["head_sha"] = pushed["commit"].clone();
        assert!(verify_pr_binding_with_refresh(
            &tree,
            stale,
            || async {
                git(cwd, &["switch", "-c", "wrong-checkout"]).await?;
                Ok(fresh.clone())
            },
            std::time::Duration::ZERO,
            2,
        )
        .await
        .unwrap_err()
        .contains("branch no longer matches"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn concurrent_fetches_pin_distinct_bases_and_preserve_source() {
        let (root, source) = fixture().await;
        let mut changed_origin = source.clone();
        changed_origin["origin_url"] = json!("a different remote");
        assert!(
            create_worktree(&root, "wrong-origin", "tree", &changed_origin, None)
                .await
                .unwrap_err()
                .contains("origin changed")
        );
        let cwd = Path::new(source["cwd"].as_str().unwrap());
        let original = git(cwd, &["rev-parse", "HEAD"]).await.unwrap();
        git(cwd, &["switch", "-c", "other"]).await.unwrap();
        std::fs::write(cwd.join("file.txt"), "other").unwrap();
        git(cwd, &["commit", "-am", "other base"]).await.unwrap();
        let other_sha = git(cwd, &["rev-parse", "HEAD"]).await.unwrap();
        git(cwd, &["push", "origin", "other"]).await.unwrap();
        git(cwd, &["switch", "main"]).await.unwrap();
        std::fs::write(cwd.join("file.txt"), "dirty source").unwrap();
        let mut other = source.clone();
        other["base_branch"] = json!("other");
        let (a, b) = tokio::join!(
            create_worktree(&root, "run-a", "tree", &source, None),
            create_worktree(&root, "run-b", "tree", &other, None)
        );
        let (a, b) = (a.unwrap(), b.unwrap());
        assert_eq!(a["start_commit"], original);
        assert_eq!(b["start_commit"], other_sha);
        assert_ne!(a["cwd"], b["cwd"]);
        assert_ne!(a["branch"], b["branch"]);
        assert!(verify_binding(&a, "run-b").await.is_err());
        assert_eq!(
            std::fs::read_to_string(cwd.join("file.txt")).unwrap(),
            "dirty source"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn concurrent_publishes_are_isolated_and_stale_updates_fail_closed() {
        let (root, source) = fixture().await;
        let (a, b) = tokio::join!(
            create_worktree(&root, "run-a", "tree", &source, None),
            create_worktree(&root, "run-b", "tree", &source, None)
        );
        let (a, b) = (a.unwrap(), b.unwrap());
        let ac = Path::new(a["cwd"].as_str().unwrap());
        let bc = Path::new(b["cwd"].as_str().unwrap());
        std::fs::write(ac.join("file.txt"), "PR A").unwrap();
        std::fs::write(bc.join("file.txt"), "PR B").unwrap();
        let params = json!({"message":"Fixture change"});
        let (ap, bp) = tokio::join!(publish(ac, &params, &a), publish(bc, &params, &b));
        let (ap, bp) = (ap.unwrap(), bp.unwrap());
        assert_ne!(ap["commit"], bp["commit"]);
        assert_eq!(
            git(
                ac,
                &[
                    "show",
                    &format!("{}:file.txt", ap["commit"].as_str().unwrap())
                ]
            )
            .await
            .unwrap(),
            "PR A"
        );
        assert_eq!(
            git(
                bc,
                &[
                    "show",
                    &format!("{}:file.txt", bp["commit"].as_str().unwrap())
                ]
            )
            .await
            .unwrap(),
            "PR B"
        );
        std::fs::write(ac.join("file.txt"), "reviewed PR A").unwrap();
        let update = json!({"message":"Address review","expected_head":ap["commit"]});
        let updated = publish(ac, &update, &a).await.unwrap();
        assert_ne!(updated["commit"], ap["commit"]);
        let empty = json!({"message":"No further changes","expected_head":updated["commit"],"allow_empty":true});
        assert_eq!(publish(ac, &empty, &a).await.unwrap()["changed"], false);
        let remote = root.join("remote.git");
        let refname = format!("refs/heads/{}", a["push_branch"].as_str().unwrap());
        git(
            &remote,
            &["update-ref", &refname, bp["commit"].as_str().unwrap()],
        )
        .await
        .unwrap();
        std::fs::write(ac.join("file.txt"), "stale A update").unwrap();
        let update = json!({"message":"Stale update","expected_head":updated["commit"]});
        assert!(publish(ac, &update, &a)
            .await
            .unwrap_err()
            .contains("Remote branch changed"));
        assert_eq!(
            git(&remote, &["rev-parse", &refname]).await.unwrap(),
            bp["commit"].as_str().unwrap()
        );
        git(ac, &["switch", "-c", "zero-code/wrong"]).await.unwrap();
        assert!(verify_binding(&a, "run-a")
            .await
            .unwrap_err()
            .contains("branch"));
        std::fs::remove_dir_all(root).unwrap();
    }

    #[tokio::test]
    async fn existing_pr_uses_exact_head_in_a_new_local_branch() {
        let (root, source) = fixture().await;
        let cwd = Path::new(source["cwd"].as_str().unwrap());
        git(cwd, &["switch", "-c", "feature"]).await.unwrap();
        std::fs::write(cwd.join("file.txt"), "PR change").unwrap();
        git(cwd, &["commit", "-am", "PR"]).await.unwrap();
        let sha = git(cwd, &["rev-parse", "HEAD"]).await.unwrap();
        git(
            cwd,
            &[
                "push",
                "origin",
                "HEAD:refs/heads/feature",
                "HEAD:refs/pull/17/head",
            ],
        )
        .await
        .unwrap();
        git(cwd, &["switch", "main"]).await.unwrap();
        let pr = json!({"number":17,"repository":"fixture/project","head_branch":"feature","head_sha":sha,"base_branch":"main"});
        let tree = create_worktree(&root, "review-17", "tree", &source, Some(&pr))
            .await
            .unwrap();
        assert_ne!(tree["branch"], "feature");
        assert_eq!(tree["push_branch"], "feature");
        assert_eq!(
            git(
                Path::new(tree["cwd"].as_str().unwrap()),
                &["rev-parse", "HEAD"]
            )
            .await
            .unwrap(),
            sha
        );
        verify_binding(&tree, "review-17").await.unwrap();
        verify_pr_binding(&tree, &pr).await.unwrap();
        let mut wrong = pr.clone();
        wrong["number"] = json!(18);
        assert!(verify_pr_binding(&tree, &wrong).await.is_err());
        assert_eq!(
            git(cwd, &["branch", "--show-current"]).await.unwrap(),
            "main"
        );
        std::fs::remove_dir_all(root).unwrap();
    }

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
        let tree = create_worktree(&root, "run-a", "tree", &ctx, None)
            .await
            .unwrap();
        let cwd = Path::new(tree["cwd"].as_str().unwrap());
        assert_eq!(
            std::fs::read_to_string(cwd.join("file.txt")).unwrap(),
            "base"
        );
        assert_eq!(
            std::fs::read_to_string(source.join("file.txt")).unwrap(),
            "dirty user edit"
        );
        assert!(create_worktree(&root, "run-a", "tree", &ctx, None)
            .await
            .is_err());
        assert_ne!(
            create_worktree(&root, "run-b", "tree", &ctx, None)
                .await
                .unwrap()["branch"],
            tree["branch"]
        );
        std::fs::remove_dir_all(root).unwrap();
    }
}
