use serde_json::{json, Value};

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
    let token = std::env::var("GITHUB_TOKEN")
        .or_else(|_| std::env::var("GH_TOKEN"))
        .map_err(|_| "Set GITHUB_TOKEN or GH_TOKEN on the backend for GitHub actions")?;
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
            return Ok(json!({"exists":true,"number":pr["number"],"url":pr["html_url"]}));
        }
        if list.len() < 100 {
            return Ok(json!({"exists":false}));
        }
    }
    Err("Too many PRs to finish duplicate check safely".into())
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
            Ok(json!({"issue":issue,"marker":marker,"pr_exists":pr["exists"],"pr_url":pr["url"]}))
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
