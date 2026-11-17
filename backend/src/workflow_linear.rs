use serde_json::{json, Value};

async fn graphql(query: &str, variables: Value) -> Result<Value, String> {
    let key = std::env::var("LINEAR_API_KEY")
        .map_err(|_| "Set LINEAR_API_KEY on the backend for Linear actions".to_string())?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .post("https://api.linear.app/graphql")
        .header("Authorization", key)
        .json(&json!({"query": query, "variables": variables}))
        .send()
        .await
        .map_err(|_| "Linear request failed".to_string())?;
    let status = response.status();
    let payload: Value = response
        .json()
        .await
        .map_err(|_| "Invalid Linear JSON response".to_string())?;
    if !status.is_success() {
        return Err(format!("Linear HTTP {}", status.as_u16()));
    }
    if !payload["errors"].is_null() {
        let message = payload["errors"][0]["message"]
            .as_str()
            .unwrap_or("Request failed");
        return Err(format!("Linear GraphQL error: {message}"));
    }
    Ok(payload["data"].clone())
}

fn required<'a>(params: &'a Value, key: &str) -> Result<&'a str, String> {
    params[key]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| format!("Linear {key} is required"))
}

async fn resolve_team(raw: &str) -> Result<(String, String, Vec<Value>), String> {
    let query = r#"
      query ResolveTeam($id: String!, $key: String!) {
        team(id: $id) { id key states { nodes { id name } } }
        teams(filter: { key: { eq: $key } }) { nodes { id key states { nodes { id name } } } }
      }
    "#;
    let data = graphql(query, json!({"id": raw, "key": raw.to_ascii_uppercase()})).await?;
    let team = if data["team"].is_object() {
        &data["team"]
    } else {
        &data["teams"]["nodes"][0]
    };
    let id = team["id"]
        .as_str()
        .ok_or("Linear team not found")?
        .to_string();
    let key = team["key"].as_str().unwrap_or(raw).to_string();
    let states = team["states"]["nodes"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    Ok((id, key, states))
}

fn resolve_state_id(raw: &str, states: &[Value]) -> Result<String, String> {
    if states.iter().any(|state| state["id"] == raw) {
        return Ok(raw.to_string());
    }
    states
        .iter()
        .find(|state| {
            state["name"]
                .as_str()
                .is_some_and(|name| name.eq_ignore_ascii_case(raw))
        })
        .and_then(|state| state["id"].as_str())
        .map(str::to_string)
        .ok_or_else(|| format!("Linear workflow state {raw} was not found"))
}

async fn resolve_issue(raw: &str) -> Result<(String, String, Vec<Value>), String> {
    let issue_query = r#"
      query Issue($id: String!) {
        issue(id: $id) {
          id
          team { id key states { nodes { id name } } }
        }
      }
    "#;
    let direct = graphql(issue_query, json!({"id": raw})).await?;
    let mut issue = direct["issue"].clone();
    if issue.is_null() {
        let (team_key, number) = raw
            .split_once('-')
            .ok_or("Linear issue must use a UUID or team identifier such as ENG-123")?;
        let number: i64 = number
            .parse()
            .map_err(|_| "Linear issue identifier has an invalid number")?;
        let identifier_query = r#"
          query IssueByIdentifier($key: String!, $number: Float!) {
            issues(filter: { team: { key: { eq: $key } }, number: { eq: $number } }) {
              nodes { id team { id key states { nodes { id name } } } }
            }
          }
        "#;
        let data = graphql(
            identifier_query,
            json!({"key": team_key.to_ascii_uppercase(), "number": number as f64}),
        )
        .await?;
        issue = data["issues"]["nodes"][0].clone();
    }
    let issue_id = issue["id"]
        .as_str()
        .ok_or("Linear issue not found")?
        .to_string();
    let team_id = issue["team"]["id"]
        .as_str()
        .ok_or("Linear issue team not found")?
        .to_string();
    let states = issue["team"]["states"]["nodes"]
        .as_array()
        .cloned()
        .unwrap_or_default();
    Ok((issue_id, team_id, states))
}

pub async fn execute(action: &str, params: &Value) -> Result<Value, String> {
    match action {
        "issue.create" => {
            let (team_id, _, states) = resolve_team(required(params, "team_id")?).await?;
            let state_id = params["state_id"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .map(|value| resolve_state_id(value, &states))
                .transpose()?;
            let description = params["description"].as_str();
            let data = graphql(
                r#"
                  mutation CreateIssue($input: IssueCreateInput!) {
                    issueCreate(input: $input) {
                      success
                      issue { id identifier title url state { id name } team { id key } }
                    }
                  }
                "#,
                json!({"input": {
                    "teamId": team_id,
                    "title": required(params, "title")?,
                    "description": description,
                    "stateId": state_id,
                }}),
            )
            .await?;
            if data["issueCreate"]["success"] != true {
                return Err("Linear issue creation failed".into());
            }
            Ok(data["issueCreate"]["issue"].clone())
        }
        "issue.update_state" => {
            let (issue_id, _, states) = resolve_issue(required(params, "issue_id")?).await?;
            let state_id = resolve_state_id(required(params, "state")?, &states)?;
            let data = graphql(
                r#"
                  mutation UpdateIssue($id: String!, $input: IssueUpdateInput!) {
                    issueUpdate(id: $id, input: $input) {
                      success
                      issue { id identifier state { id name } }
                    }
                  }
                "#,
                json!({"id": issue_id, "input": {"stateId": state_id}}),
            )
            .await?;
            if data["issueUpdate"]["success"] != true {
                return Err("Linear issue state update failed".into());
            }
            Ok(data["issueUpdate"]["issue"].clone())
        }
        "issue.comment" => {
            let (issue_id, _, _) = resolve_issue(required(params, "issue_id")?).await?;
            let data = graphql(
                r#"
                  mutation Comment($input: CommentCreateInput!) {
                    commentCreate(input: $input) {
                      success
                      comment { id body url }
                    }
                  }
                "#,
                json!({"input": {"issueId": issue_id, "body": required(params, "body")?}}),
            )
            .await?;
            if data["commentCreate"]["success"] != true {
                return Err("Linear comment creation failed".into());
            }
            Ok(data["commentCreate"]["comment"].clone())
        }
        _ => Err(format!("Unsupported Linear action: {action}")),
    }
}
