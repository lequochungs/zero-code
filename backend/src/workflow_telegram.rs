use serde_json::{json, Value};

fn token() -> Result<String, String> {
    std::env::var("TELEGRAM_BOT_TOKEN")
        .map_err(|_| "Set TELEGRAM_BOT_TOKEN on the backend for Telegram actions".to_string())
}

fn chat_id(params: &Value) -> Result<String, String> {
    params["chat_id"]
        .as_str()
        .filter(|value| !value.trim().is_empty())
        .map(str::to_string)
        .or_else(|| std::env::var("TELEGRAM_CHAT_ID").ok())
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| "Telegram chat_id is required".to_string())
}

async fn call(method: &str, body: Value) -> Result<Value, String> {
    let token = token()?;
    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|error| error.to_string())?;
    let response = client
        .post(format!("https://api.telegram.org/bot{token}/{method}"))
        .json(&body)
        .send()
        .await
        .map_err(|_| "Telegram request failed".to_string())?;
    let status = response.status();
    let result: Value = response
        .json()
        .await
        .map_err(|_| "Invalid Telegram JSON response".to_string())?;
    if !status.is_success() || result["ok"] != true {
        return Err(format!(
            "Telegram HTTP {}: {}",
            status.as_u16(),
            result["description"].as_str().unwrap_or("Request failed")
        ));
    }
    Ok(result["result"].clone())
}

pub async fn execute(action: &str, params: &Value) -> Result<Value, String> {
    let chat_id = chat_id(params)?;
    match action {
        "message.send" => {
            let text = params["text"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .ok_or("Telegram message text is required")?;
            let message = call(
                "sendMessage",
                json!({
                    "chat_id": chat_id,
                    "text": text,
                    "parse_mode": params["parse_mode"].as_str().unwrap_or("Markdown"),
                }),
            )
            .await?;
            Ok(json!({
                "message_id": message["message_id"],
                "chat_id": message["chat"]["id"],
            }))
        }
        "message.send_approval" => {
            let prompt = params["prompt"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .ok_or("Telegram approval prompt is required")?;
            let gate_id = params["gate_id"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .ok_or("Telegram gate_id is required")?;
            let run_id = params["run_id"]
                .as_str()
                .filter(|value| !value.trim().is_empty())
                .ok_or("Telegram run_id is required")?;
            let message = call(
                "sendMessage",
                json!({
                    "chat_id": chat_id,
                    "text": prompt,
                    "reply_markup": {
                        "inline_keyboard": [[
                            {"text":"Approve","callback_data":format!("zc:approve:{gate_id}:{run_id}")},
                            {"text":"Reject","callback_data":format!("zc:reject:{gate_id}:{run_id}")}
                        ]]
                    }
                }),
            )
            .await?;
            Ok(json!({
                "message_id": message["message_id"],
                "chat_id": message["chat"]["id"],
                "gate_id": gate_id,
                "run_id": run_id,
            }))
        }
        _ => Err(format!("Unsupported Telegram action: {action}")),
    }
}
