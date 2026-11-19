use crate::executor::execute_workflow_run;
use crate::AppState;
use crate::workflow_github;
use chrono::{Datelike, Timelike};
use serde_json::{json, Value};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

pub async fn run_scheduler_loop(state: Arc<AppState>, poll_interval_secs: u64) {
    let interval = std::time::Duration::from_secs(poll_interval_secs);
    println!("[scheduler] started background polling loop (interval: {poll_interval_secs}s)");
    loop {
        tokio::time::sleep(interval).await;
        if let Err(err) = poll_all_workflows(&state).await {
            eprintln!("[scheduler] poll tick error: {err}");
        }
    }
}

async fn poll_all_workflows(state: &Arc<AppState>) -> Result<(), String> {
    let workflows = state.store.list_workflows();
    for wf in workflows {
        if !wf.enabled {
            continue;
        }
        let Some(full_wf) = state.store.get_workflow(&wf.id) else {
            continue;
        };
        if full_wf["enabled"].as_bool() != Some(true) {
            continue;
        }
        let Some(nodes) = full_wf["workflow"]["nodes"].as_array() else {
            continue;
        };
        let Some(trigger) = nodes.iter().find(|n| n["type"].as_str() == Some("trigger")) else {
            continue;
        };

        let connector = trigger["connector"].as_str().unwrap_or("manual");
        let event = trigger["event"].as_str().unwrap_or("");
        let with_params = &trigger["with"];

        match connector {
            "github" => {
                if let Err(err) = poll_github_workflow(state, &wf.id, event, with_params).await {
                    eprintln!("[scheduler] GitHub poll error for workflow '{}': {err}", wf.id);
                }
            }
            "cron" | "schedule" => {
                if let Err(err) = poll_cron_workflow(state, &wf.id, with_params).await {
                    eprintln!("[scheduler] Cron poll error for workflow '{}': {err}", wf.id);
                }
            }
            _ => {}
        }
    }
    Ok(())
}

async fn poll_github_workflow(
    state: &Arc<AppState>,
    workflow_id: &str,
    event_type: &str,
    with_params: &Value,
) -> Result<(), String> {
    let has_token = std::env::var("GITHUB_TOKEN").is_ok() || std::env::var("GH_TOKEN").is_ok();
    if !has_token {
        return Ok(());
    }

    let Some(repo) = with_params["repo"].as_str().map(|s| s.trim()).filter(|s| !s.is_empty()) else {
        return Ok(());
    };

    let repo_parts: Vec<&str> = repo.split('/').collect();
    if repo_parts.len() != 2 || repo_parts[0].is_empty() || repo_parts[1].is_empty() {
        return Err(format!("Invalid GitHub repository format: '{repo}'. Expected 'owner/repo'"));
    }
    let (owner, repo_name) = (repo_parts[0], repo_parts[1]);

    let now_ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_secs() as i64;

    if event_type == "issues.labeled" || event_type.starts_with("issues.") {
        poll_github_issue_events(state, workflow_id, repo, owner, repo_name, event_type, with_params, now_ts).await?;
    }

    Ok(())
}

async fn poll_github_issue_events(
    state: &Arc<AppState>,
    workflow_id: &str,
    repo: &str,
    owner: &str,
    repo_name: &str,
    event_type: &str,
    with_params: &Value,
    now_ts: i64,
) -> Result<(), String> {
    if event_type == "issues.opened" {
        let url = format!("/repos/{repo}/issues?state=all&sort=created&direction=desc&per_page=30");
        let issues_val = workflow_github::request(reqwest::Method::GET, &url, None).await?;
        let Some(items) = issues_val.as_array() else {
            return Ok(());
        };

        let real_issues: Vec<&Value> = items
            .iter()
            .filter(|i| i.get("pull_request").is_none())
            .collect();

        let poll_state = state.store.get_poll_cursor(workflow_id);
        if poll_state.is_none() {
            let max_id = real_issues.iter().filter_map(|i| i["id"].as_u64()).max().unwrap_or(0);
            state.store.update_poll_cursor(workflow_id, "github", Some(&max_id.to_string()), now_ts)?;
            return Ok(());
        }

        let (cursor_opt, _) = poll_state.unwrap();
        let last_id = cursor_opt.as_deref().unwrap_or("0").parse::<u64>().unwrap_or(0);

        let mut new_issues: Vec<&Value> = real_issues
            .into_iter()
            .filter(|i| i["id"].as_u64().unwrap_or(0) > last_id)
            .collect();

        new_issues.sort_by_key(|i| i["id"].as_u64().unwrap_or(0));

        let mut newest_id = last_id;
        for issue in new_issues {
            let issue_id = issue["id"].as_u64().unwrap_or(0);
            if issue_id > newest_id {
                newest_id = issue_id;
            }
            let payload = json!({
                "action": "opened",
                "repository": {
                    "full_name": repo,
                    "name": repo_name,
                    "owner": { "login": owner }
                },
                "issue": issue,
                "sender": issue["user"]
            });
            println!(
                "[scheduler] Triggering workflow '{}' for new GitHub issue #{} on {}",
                workflow_id,
                issue["number"].as_u64().unwrap_or(0),
                repo
            );
            let _ = execute_workflow_run(state, workflow_id, payload, "poller:github").await;
        }

        if newest_id > last_id {
            state.store.update_poll_cursor(workflow_id, "github", Some(&newest_id.to_string()), now_ts)?;
        }
        return Ok(());
    }

    // Default to /issues/events for issues.labeled or other issue events
    let url = format!("/repos/{repo}/issues/events?per_page=30");
    let events_val = workflow_github::request(reqwest::Method::GET, &url, None).await?;
    let Some(events) = events_val.as_array() else {
        return Ok(());
    };

    let poll_state = state.store.get_poll_cursor(workflow_id);
    if poll_state.is_none() {
        let max_id = events.iter().filter_map(|e| e["id"].as_u64()).max().unwrap_or(0);
        state.store.update_poll_cursor(workflow_id, "github", Some(&max_id.to_string()), now_ts)?;
        return Ok(());
    }

    let (cursor_opt, _) = poll_state.unwrap();
    let last_id = cursor_opt.as_deref().unwrap_or("0").parse::<u64>().unwrap_or(0);

    let target_label = with_params["label"].as_str().map(|s| s.trim()).filter(|s| !s.is_empty());

    let mut matched_events: Vec<&Value> = events
        .iter()
        .filter(|e| {
            let id = e["id"].as_u64().unwrap_or(0);
            if id <= last_id {
                return false;
            }
            if event_type == "issues.labeled" {
                if e["event"].as_str() != Some("labeled") {
                    return false;
                }
                if let Some(target) = target_label {
                    if e["label"]["name"].as_str() != Some(target) {
                        return false;
                    }
                }
            }
            true
        })
        .collect();

    matched_events.sort_by_key(|e| e["id"].as_u64().unwrap_or(0));

    let mut newest_id = last_id;
    for event in matched_events {
        let event_id = event["id"].as_u64().unwrap_or(0);
        if event_id > newest_id {
            newest_id = event_id;
        }

        let payload = json!({
            "action": event["event"].as_str().unwrap_or("labeled"),
            "repository": {
                "full_name": repo,
                "name": repo_name,
                "owner": { "login": owner }
            },
            "issue": event["issue"],
            "label": event["label"],
            "sender": event["actor"]
        });

        println!(
            "[scheduler] Triggering workflow '{}' for GitHub issue event (id: {}, action: {:?}, label: {:?})",
            workflow_id,
            event_id,
            event["event"].as_str(),
            event["label"]["name"].as_str()
        );
        let _ = execute_workflow_run(state, workflow_id, payload, "poller:github").await;
    }

    if newest_id > last_id {
        state.store.update_poll_cursor(workflow_id, "github", Some(&newest_id.to_string()), now_ts)?;
    }

    Ok(())
}

async fn poll_cron_workflow(
    state: &Arc<AppState>,
    workflow_id: &str,
    with_params: &Value,
) -> Result<(), String> {
    let schedule_expr = with_params["schedule"].as_str().unwrap_or("0 * * * *");
    let now = chrono::Local::now();
    let current_minute = now.format("%Y-%m-%d %H:%M").to_string();

    if let Some((Some(last_minute), _)) = state.store.get_poll_cursor(workflow_id) {
        if last_minute == current_minute {
            return Ok(());
        }
    }

    if cron_matches(schedule_expr, &now) {
        let payload = json!({
            "scheduled_at": now.to_rfc3339(),
            "cron": schedule_expr
        });
        println!(
            "[scheduler] Triggering workflow '{}' on cron schedule '{}'",
            workflow_id, schedule_expr
        );
        let _ = execute_workflow_run(state, workflow_id, payload, "poller:cron").await;
        let now_ts = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_secs() as i64;
        state.store.update_poll_cursor(
            workflow_id,
            "cron",
            Some(&current_minute),
            now_ts,
        )?;
    }

    Ok(())
}

pub fn cron_matches<Tz: chrono::TimeZone>(expr: &str, dt: &chrono::DateTime<Tz>) -> bool {
    let parts: Vec<&str> = expr.split_whitespace().collect();
    if parts.len() != 5 {
        return false;
    }

    let minute = dt.minute();
    let hour = dt.hour();
    let dom = dt.day();
    let month = dt.month();
    let dow = dt.weekday().num_days_from_sunday(); // 0 = Sunday, 1 = Monday, ... 6 = Saturday

    field_matches(parts[0], minute, 0, 59)
        && field_matches(parts[1], hour, 0, 23)
        && field_matches(parts[2], dom, 1, 31)
        && field_matches(parts[3], month, 1, 12)
        && field_matches_dow(parts[4], dow)
}

fn field_matches(part: &str, val: u32, min: u32, _max: u32) -> bool {
    for segment in part.split(',') {
        let segment = segment.trim();
        if segment == "*" {
            return true;
        }
        if let Some(step_str) = segment.strip_prefix("*/") {
            if let Ok(step) = step_str.parse::<u32>() {
                if step > 0 && val >= min && (val - min) % step == 0 {
                    return true;
                }
            }
            continue;
        }
        if let Some((start_s, end_s)) = segment.split_once('-') {
            if let (Ok(start), Ok(end)) = (start_s.parse::<u32>(), end_s.parse::<u32>()) {
                if val >= start && val <= end {
                    return true;
                }
            }
            continue;
        }
        if let Ok(num) = segment.parse::<u32>() {
            if val == num {
                return true;
            }
        }
    }
    false
}

fn field_matches_dow(part: &str, dow: u32) -> bool {
    // DOW in cron: 0 = Sun, 7 = Sun
    if part == "*" {
        return true;
    }
    for segment in part.split(',') {
        let segment = segment.trim();
        if let Ok(num) = segment.parse::<u32>() {
            if num == dow || (num == 7 && dow == 0) {
                return true;
            }
        }
    }
    field_matches(part, dow, 0, 6)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::TimeZone;

    #[test]
    fn test_cron_matches() {
        let dt = chrono::Utc.with_ymd_and_hms(2026, 11, 18, 9, 30, 0).unwrap(); // Wednesday

        assert!(cron_matches("* * * * *", &dt));
        assert!(cron_matches("30 9 * * *", &dt));
        assert!(cron_matches("*/15 * * * *", &dt));
        assert!(cron_matches("*/10 * * * *", &dt));
        assert!(!cron_matches("*/20 * * * *", &dt));
        assert!(!cron_matches("0 9 * * *", &dt));
        assert!(cron_matches("30 9 * * 3", &dt)); // Wednesday is 3 (Sun=0, Mon=1, Tue=2, Wed=3)
        assert!(!cron_matches("30 9 * * 1", &dt));
    }
}
