use serde_json::{json, Value};
use tokio::process::Command;

async fn token_from_gh(mut command: Command) -> Result<String, String> {
    command.kill_on_drop(true);
    let output = tokio::time::timeout(std::time::Duration::from_secs(10), command.output())
        .await
        .map_err(|_| "GitHub CLI authentication timed out".to_string())?
        .map_err(|_| {
            "GitHub authentication unavailable: install gh and run gh auth login as the backend user, or set GITHUB_TOKEN/GH_TOKEN".to_string()
        })?;
    // Never include stdout/stderr here: either may contain credentials.
    if !output.status.success() {
        return Err(
            "GitHub authentication unavailable: run gh auth login as the backend user, or set GITHUB_TOKEN/GH_TOKEN".into(),
        );
    }
    let token = String::from_utf8(output.stdout)
        .map_err(|_| "GitHub CLI returned an invalid authentication token".to_string())?;
    let token = token.trim();
    if token.is_empty() {
        return Err("GitHub CLI returned no token; run gh auth login as the backend user".into());
    }
    Ok(token.to_string())
}

async fn auth_token() -> Result<String, String> {
    for key in ["GITHUB_TOKEN", "GH_TOKEN"] {
        if let Ok(token) = std::env::var(key) {
            if !token.trim().is_empty() {
                return Ok(token.trim().to_string());
            }
        }
    }
    let mut command = Command::new("gh");
    command.args(["auth", "token", "--hostname", "github.com"]);
    // Empty overrides must not hide the CLI's saved login.
    command.env_remove("GITHUB_TOKEN").env_remove("GH_TOKEN");
    token_from_gh(command).await
}

fn repo_param(params: &Value) -> Result<&str, String> {
    let repo = params["repo"]
        .as_str()
        .ok_or("GitHub repository is required")?;
    if repo.split('/').count() != 2
        || repo.split('/').any(|s| {
            s.is_empty()
                || s == "."
                || s == ".."
                || !s
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c))
        })
    {
        return Err("GitHub repository must be owner/repo".into());
    }
    Ok(repo)
}

fn issue_number(params: &Value) -> Result<u64, String> {
    params["issue_number"]
        .as_u64()
        .or_else(|| params["issue_number"].as_str()?.parse().ok())
        .filter(|number| *number > 0)
        .ok_or_else(|| "Issue number must be a positive integer".to_string())
}
pub(crate) async fn request(
    method: reqwest::Method,
    path: &str,
    body: Option<&Value>,
) -> Result<Value, String> {
    let token = auth_token().await?;
    let base = std::env::var("GITHUB_API_URL").unwrap_or_else(|_| "https://api.github.com".into());
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| e.to_string())?;
    let mut req = client
        .request(method, format!("{}{path}", base.trim_end_matches('/')))
        .bearer_auth(token)
        .header("User-Agent", "zero-code-workflow")
        .header("Accept", "application/vnd.github+json");
    if let Some(body) = body {
        req = req.json(body);
    }
    let response = req
        .send()
        .await
        .map_err(|_| "GitHub request failed".to_string())?;
    let status = response.status();
    let value: Value = response
        .json()
        .await
        .map_err(|_| "Invalid GitHub JSON response")?;
    if !status.is_success() {
        return Err(format!(
            "GitHub HTTP {}: {}",
            status.as_u16(),
            value["message"].as_str().unwrap_or("Request failed")
        ));
    }
    Ok(value)
}
async fn find_pr(repo: &str, marker: &str) -> Result<Value, String> {
    for page in 1..=100 {
        let prs = request(
            reqwest::Method::GET,
            &format!("/repos/{repo}/pulls?state=all&per_page=100&page={page}"),
            None,
        )
        .await?;
        let list = prs
            .as_array()
            .ok_or("GitHub pulls response must be an array")?;
        if let Some(pr) = list
            .iter()
            .find(|pr| pr["body"].as_str().unwrap_or("").contains(marker))
        {
            return Ok(
                json!({"exists":true,"number":pr["number"],"url":pr["html_url"],"state":pr["state"]}),
            );
        }
        if list.len() < 100 {
            return Ok(json!({"exists":false}));
        }
    }
    Err("Too many PRs to finish duplicate check safely".into())
}

pub async fn pull_request(repo: &str, number: u64) -> Result<Value, String> {
    repo_param(&json!({"repo":repo}))?;
    if number == 0 {
        return Err("Pull request number must be positive".into());
    }
    let pr = request(
        reqwest::Method::GET,
        &format!("/repos/{repo}/pulls/{number}"),
        None,
    )
    .await?;
    if pr["number"].as_u64() != Some(number)
        || !pr["base"]["repo"]["full_name"]
            .as_str()
            .is_some_and(|name| name.eq_ignore_ascii_case(repo))
    {
        return Err("GitHub returned a different pull request repository or number".into());
    }
    Ok(pr)
}

pub fn pr_snapshot(repo: &str, pr: &Value) -> Result<Value, String> {
    if pr["state"] != "open" || pr["merged"] == true {
        return Err("Pull request must still be open and unmerged".into());
    }
    if !pr["head"]["repo"]["full_name"]
        .as_str()
        .is_some_and(|name| name.eq_ignore_ascii_case(repo))
    {
        return Err("Automatic fixes require a PR branch in the selected repository; fork PRs are not supported".into());
    }
    for part in ["head", "base"] {
        for field in ["ref", "sha"] {
            if pr[part][field].as_str().is_none_or(|s| s.is_empty()) {
                return Err(format!("PR {part}.{field} is missing"));
            }
        }
    }
    Ok(json!({
        "number":pr["number"], "url":pr["html_url"], "repository":repo,
        "head_branch":pr["head"]["ref"], "head_sha":pr["head"]["sha"],
        "base_branch":pr["base"]["ref"], "base_sha":pr["base"]["sha"],
        "title":pr["title"], "body":pr["body"]
    }))
}

pub async fn execute(action: &str, params: &Value) -> Result<Value, String> {
    let repo = repo_param(params)?;
    match action {
        "issue.get" => {
            let number = issue_number(params)?;
            let issue = request(
                reqwest::Method::GET,
                &format!("/repos/{repo}/issues/{number}"),
                None,
            )
            .await?;
            if !issue["pull_request"].is_null() {
                return Err("Expected an issue, received a pull request".into());
            }
            let marker = format!("<!-- zero-code:issue={repo}#{number} -->");
            let pr = find_pr(repo, &marker).await?;
            Ok(
                json!({"issue":issue,"marker":marker,"pr_exists":pr["exists"],"pr_url":pr["url"],
                "pr_number":pr["number"],"pr_state":pr["state"]}),
            )
        }
        "issue.create" => {
            let title = params["title"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .ok_or("Issue title is required")?;
            let labels = params["labels"].as_str().map(|raw| {
                raw.split(',')
                    .map(str::trim)
                    .filter(|label| !label.is_empty())
                    .collect::<Vec<_>>()
            });
            let issue = request(
                reqwest::Method::POST,
                &format!("/repos/{repo}/issues"),
                Some(&json!({
                    "title": title,
                    "body": params["body"].as_str(),
                    "labels": labels,
                })),
            )
            .await?;
            Ok(json!({"number":issue["number"],"url":issue["html_url"]}))
        }
        "issue.comment" => {
            let number = issue_number(params)?;
            let body = params["body"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .ok_or("Comment body is required")?;
            let comment = request(
                reqwest::Method::POST,
                &format!("/repos/{repo}/issues/{number}/comments"),
                Some(&json!({"body": body})),
            )
            .await?;
            Ok(json!({"id":comment["id"],"url":comment["html_url"]}))
        }
        "label.add" => {
            let number = issue_number(params)?;
            let label = params["label"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .ok_or("Label name is required")?;
            let labels = request(
                reqwest::Method::POST,
                &format!("/repos/{repo}/issues/{number}/labels"),
                Some(&json!({"labels": [label]})),
            )
            .await?;
            Ok(json!({"labels": labels}))
        }
        "pull_request.get" => {
            let number = params["pull_number"]
                .as_u64()
                .or_else(|| params["pull_number"].as_str()?.parse().ok())
                .ok_or("Pull request number is required")?;
            pr_snapshot(repo, &pull_request(repo, number).await?)
        }
        "pull_request.create" => {
            let marker = params["marker"].as_str().unwrap_or("");
            if !marker.is_empty() {
                let existing = find_pr(repo, marker).await?;
                if existing["exists"] == true {
                    return Ok(existing);
                }
            }
            let mut body = params.clone();
            for key in ["head", "base", "title"] {
                if body[key].as_str().is_none_or(|s| s.is_empty()) {
                    return Err(format!("PR {key} is required"));
                }
            }
            body["body"] = json!(format!(
                "{}\n\n{marker}",
                params["body"].as_str().unwrap_or("")
            ));
            body.as_object_mut().unwrap().remove("marker");
            body.as_object_mut().unwrap().remove("repo");
            let pr = request(
                reqwest::Method::POST,
                &format!("/repos/{repo}/pulls"),
                Some(&body),
            )
            .await?;
            Ok(json!({"number":pr["number"],"url":pr["html_url"],"exists":false}))
        }
        "pull_request.review" => {
            let number = params["pull_number"]
                .as_u64()
                .filter(|number| *number > 0)
                .ok_or("Pull request number must be a positive integer")?;
            let event = params["event"].as_str().unwrap_or("COMMENT");
            if !matches!(event, "APPROVE" | "REQUEST_CHANGES" | "COMMENT") {
                return Err("PR review event must be APPROVE, REQUEST_CHANGES, or COMMENT".into());
            }
            let body = params["body"].as_str().unwrap_or("");
            if event == "REQUEST_CHANGES" && body.trim().is_empty() {
                return Err("A review body is required when requesting changes".into());
            }
            let review = request(
                reqwest::Method::POST,
                &format!("/repos/{repo}/pulls/{number}/reviews"),
                Some(&json!({"event": event, "body": body})),
            )
            .await?;
            Ok(json!({"id":review["id"],"state":review["state"],"url":review["html_url"]}))
        }
        "pull_request.merge" => {
            let number = params["pull_number"]
                .as_u64()
                .filter(|number| *number > 0)
                .ok_or("Pull request number must be a positive integer")?;
            let merge_method = params["merge_method"].as_str().unwrap_or("squash");
            if !matches!(merge_method, "squash" | "merge" | "rebase") {
                return Err("Merge method must be squash, merge, or rebase".into());
            }
            let merged = request(
                reqwest::Method::PUT,
                &format!("/repos/{repo}/pulls/{number}/merge"),
                Some(&json!({"merge_method": merge_method})),
            )
            .await?;
            Ok(json!({"merged":merged["merged"],"sha":merged["sha"],"message":merged["message"]}))
        }
        _ => Err(format!("Unsupported GitHub action: {action}")),
    }
}

#[cfg(all(test, unix))]
mod tests {
    use super::*;

    #[tokio::test]
    async fn cli_token_accepts_a_saved_login() {
        let mut command = Command::new("sh");
        command.args(["-c", "printf '  saved-test-token\\n'"]);
        assert_eq!(token_from_gh(command).await.unwrap(), "saved-test-token");
    }

    #[tokio::test]
    async fn cli_auth_failure_does_not_expose_command_output() {
        let mut command = Command::new("sh");
        command.args([
            "-c",
            "printf 'secret-stdout'; printf 'secret-stderr' >&2; exit 1",
        ]);
        let error = token_from_gh(command).await.unwrap_err();
        assert!(error.contains("gh auth login"));
        assert!(!error.contains("secret"));
    }

    #[tokio::test]
    async fn cli_auth_rejects_an_empty_token() {
        let mut command = Command::new("sh");
        command.args(["-c", "printf '\\n'"]);
        assert!(token_from_gh(command)
            .await
            .unwrap_err()
            .contains("no token"));
    }

    #[tokio::test]
    async fn missing_cli_explains_how_to_authenticate() {
        let command = Command::new("/nonexistent/zero-code-test-gh");
        assert!(token_from_gh(command)
            .await
            .unwrap_err()
            .contains("install gh"));
    }
}
