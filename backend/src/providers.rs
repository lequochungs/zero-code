//! App-owned OpenAI-compatible providers. Secrets never leave the backend API.
use crate::AppState;
use axum::{
    extract::{Path as AxumPath, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    env, fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::Duration,
};

type ApiResult = Result<Json<Value>, (StatusCode, Json<Value>)>;
fn bad(message: impl ToString) -> (StatusCode, Json<Value>) {
    (
        StatusCode::BAD_REQUEST,
        Json(json!({"error": message.to_string()})),
    )
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Model {
    pub id: String,
    pub name: String,
    pub context_window: Option<u64>,
    pub max_output_tokens: Option<u64>,
    pub reasoning_levels: Vec<String>,
    pub supports_images: bool,
}
#[derive(Clone, Serialize, Deserialize)]
pub struct Provider {
    pub id: String,
    pub name: String,
    pub base_url: String,
    pub catalog_url: Option<String>,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub env_key: String,
    pub default_model: String,
    #[serde(default)]
    pub models: Vec<Model>,
    #[serde(default)]
    pub catalog: Value,
}
#[derive(Clone, Default, Serialize, Deserialize)]
struct RegistryData {
    default_provider: Option<String>,
    providers: Vec<Provider>,
}
pub struct ProviderRegistry {
    path: PathBuf,
    data: Mutex<RegistryData>,
}

fn private_write(path: &Path, bytes: &[u8]) -> Result<(), String> {
    use std::io::Write;
    fs::create_dir_all(path.parent().ok_or("Invalid storage path")?).map_err(|e| e.to_string())?;
    let tmp = path.with_extension(format!("{}.tmp", uuid::Uuid::new_v4()));
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(&tmp).map_err(|e| e.to_string())?;
    let result = (|| {
        file.write_all(bytes)?;
        file.sync_all()?;
        fs::rename(&tmp, path)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(|e| e.to_string())
}
fn validate_url(raw: &str) -> Result<String, String> {
    let url = reqwest::Url::parse(raw.trim()).map_err(|_| "Invalid provider URL")?;
    if !matches!(url.scheme(), "http" | "https")
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("Use an HTTP(S) URL without credentials, query or fragment".into());
    }
    Ok(url.as_str().trim_end_matches('/').to_string())
}
impl ProviderRegistry {
    pub fn open(data_dir: &Path) -> Result<Arc<Self>, String> {
        let path = data_dir.join("providers.json");
        let data = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice(&bytes)
                .map_err(|e| format!("Invalid providers.json: {e}"))?,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => RegistryData::default(),
            Err(e) => return Err(e.to_string()),
        };
        Ok(Arc::new(Self {
            path,
            data: Mutex::new(data),
        }))
    }
    fn update(
        &self,
        action: impl FnOnce(&mut RegistryData) -> Result<(), String>,
    ) -> Result<(), String> {
        let mut guard = self
            .data
            .lock()
            .map_err(|_| "Provider registry lock failed")?;
        let mut next = guard.clone();
        action(&mut next)?;
        private_write(
            &self.path,
            &serde_json::to_vec_pretty(&next).map_err(|e| e.to_string())?,
        )?;
        *guard = next;
        Ok(())
    }
    pub fn resolve(&self, id: Option<&str>) -> Result<Option<Provider>, String> {
        if id == Some("native") {
            return Ok(None);
        }
        let data = self
            .data
            .lock()
            .map_err(|_| "Provider registry lock failed")?;
        let id = id
            .filter(|s| !s.is_empty() && *s != "default")
            .or(data.default_provider.as_deref());
        match id {
            Some(id) => data
                .providers
                .iter()
                .find(|p| p.id == id)
                .cloned()
                .map(Some)
                .ok_or_else(|| format!("Unknown LLM provider: {id}")),
            None => Ok(None),
        }
    }
    fn public(&self) -> Value {
        let data = self.data.lock().unwrap();
        json!({"default_provider": data.default_provider, "providers": data.providers.iter().map(|p| json!({"id":p.id,"name":p.name,"base_url":p.base_url,"catalog_url":p.catalog_url,"env_key":p.env_key,"has_api_key":!p.api_key.is_empty() || (!p.env_key.is_empty() && env::var(&p.env_key).is_ok_and(|v| !v.is_empty())),"default_model":p.default_model,"models":p.models})).collect::<Vec<_>>()})
    }
    fn save(&self, mut p: Provider, make_default: bool, clear_api_key: bool) -> Result<(), String> {
        p.base_url = validate_url(&p.base_url)?;
        p.catalog_url = p
            .catalog_url
            .filter(|s| !s.trim().is_empty())
            .map(|s| validate_url(&s))
            .transpose()?;
        if p.name.trim().is_empty() || p.default_model.trim().is_empty() {
            return Err("Name and default model are required".into());
        }
        if p.id.is_empty() {
            p.id = uuid::Uuid::new_v4().to_string();
        }
        if matches!(p.id.as_str(), "default" | "native") {
            return Err("Provider ID is reserved".into());
        }
        if !p
            .id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
        {
            return Err("Invalid provider ID".into());
        }
        if !p.env_key.is_empty()
            && !p
                .env_key
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_')
        {
            return Err("Invalid environment variable name".into());
        }
        if clear_api_key {
            p.api_key.clear();
        }
        self.update(|data| {
            if let Some(old) = data.providers.iter_mut().find(|old| old.id == p.id) {
                if p.api_key.is_empty() && !clear_api_key {
                    p.api_key = old.api_key.clone();
                }
                if p.base_url == old.base_url && p.catalog_url == old.catalog_url {
                    p.models = old.models.clone();
                    p.catalog = old.catalog.clone();
                } else {
                    p.models.clear();
                    p.catalog = Value::Null;
                }
                *old = p.clone();
            } else {
                data.providers.push(p.clone());
            }
            if make_default || data.default_provider.is_none() {
                data.default_provider = Some(p.id);
            }
            Ok(())
        })
    }
}
/// AGY serves every Gemini Flash level from one `gemini-3.8-flash` model and
/// takes the level from `thought_level`, while the app catalogue names the
/// level inside the id. The folded id is accepted as an alias of the concrete
/// catalogue entry it stands for.
fn agy_gemini_flash_alias<'a>(models: &'a [Model], selected: &'a str) -> Option<&'a str> {
    if selected != "gemini-3.8-flash" {
        return None;
    }
    models
        .iter()
        .find(|model| model.id.starts_with("gemini-3.8-flash"))
        .map(|model| model.id.as_str())
}

/// AGY 1.5.x reads model metadata from one fixed file per platform and does
/// not honour `ANTIGRAVITY_ADMIN_SETTINGS_PATH`, so a per-provider copy never
/// reaches the adapter. Models it does not know there fall back to a 32k
/// context / 4k output default.
fn agy_admin_settings_path() -> Option<PathBuf> {
    if cfg!(target_os = "macos") {
        env::var_os("HOME").map(|home| {
            PathBuf::from(home).join("Library/Application Support/Antigravity/admin_settings.json")
        })
    } else if cfg!(windows) {
        env::var_os("PROGRAMDATA").map(|dir| {
            PathBuf::from(dir)
                .join("Antigravity")
                .join("admin_settings.json")
        })
    } else {
        Some(PathBuf::from("/etc/antigravity/admin_settings.json"))
    }
}

/// Model ids the adapter will find in its own admin settings file.
fn agy_declared_models(path: &Path) -> Option<HashSet<String>> {
    let raw = fs::read(path).ok()?;
    let parsed: Value = serde_json::from_slice(&raw).ok()?;
    Some(
        parsed
            .pointer("/models/list")
            .and_then(Value::as_array)?
            .iter()
            .filter_map(|model| model.get("modelId").and_then(Value::as_str))
            .map(str::to_string)
            .collect(),
    )
}

impl Provider {
    pub fn instructions_for_model(&self, model: &str) -> Option<&str> {
        self.catalog
            .get("models")
            .and_then(Value::as_array)
            .and_then(|models| {
                models.iter().find(|candidate| {
                    candidate
                        .get("slug")
                        .or_else(|| candidate.get("id"))
                        .and_then(Value::as_str)
                        == Some(model)
                })
            })
            .and_then(|model| model.pointer("/model_messages/instructions_template"))
            .and_then(Value::as_str)
            .filter(|instructions| !instructions.trim().is_empty())
    }

    fn key(&self) -> Result<String, String> {
        if !self.api_key.is_empty() {
            return Ok(self.api_key.clone());
        }
        if self.env_key.is_empty() {
            return Ok(String::new());
        }
        env::var(&self.env_key)
            .map_err(|_| format!("Missing environment variable {}", self.env_key))
    }
    fn client(&self) -> Result<reqwest::Client, String> {
        reqwest::Client::builder()
            .user_agent("ZeroCode/0.1")
            .timeout(Duration::from_secs(120))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|e| e.to_string())
    }
    fn authorize(
        &self,
        request: reqwest::RequestBuilder,
    ) -> Result<reqwest::RequestBuilder, String> {
        let key = self.key()?;
        Ok(if key.is_empty() {
            request
        } else {
            request.bearer_auth(key)
        })
    }
    async fn fetch_catalog(&self) -> Result<(Vec<Model>, Value), String> {
        let urls = if let Some(url) = &self.catalog_url {
            vec![url.clone()]
        } else {
            vec![
                format!("{}/model-catalog", self.base_url),
                format!("{}/models", self.base_url),
            ]
        };
        for (index, url) in urls.iter().enumerate() {
            let res = self
                .authorize(self.client()?.get(url))?
                .send()
                .await
                .map_err(|_| "Could not reach model catalog")?;
            if res.status() == StatusCode::NOT_FOUND && index + 1 < urls.len() {
                continue;
            }
            if !res.status().is_success() {
                return Err(format!("Catalog returned HTTP {}", res.status()));
            }
            let raw: Value = res.json().await.map_err(|_| "Invalid catalog JSON")?;
            let models = normalize_catalog(&raw)?;
            return Ok((models, raw));
        }
        Err("No model catalog found".into())
    }
    pub fn engine_env(
        &self,
        data_dir: &Path,
        engine: &str,
        model: Option<&str>,
    ) -> Result<HashMap<String, String>, String> {
        let mut vars = HashMap::new();
        let key = self.key()?;
        let selected = model
            .filter(|m| !m.is_empty())
            .unwrap_or(&self.default_model);
        let concrete = if engine == "agy" {
            agy_gemini_flash_alias(&self.models, selected)
        } else {
            None
        };
        if concrete.is_none() && !self.models.iter().any(|m| m.id == selected) {
            return Err(format!(
                "Model {selected} is not in {} catalog; sync models first",
                self.name
            ));
        }
        // A tier must name a concrete catalogue entry, never the folded alias.
        let selected_model = concrete.unwrap_or(selected);
        let dir = data_dir.join("provider-runtime").join(&self.id);
        fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
        let dir = fs::canonicalize(dir).map_err(|e| e.to_string())?;
        if engine == "agy" {
            let models = self.models.iter().map(|m| {
                let context = m.context_window.ok_or_else(|| format!("{} lacks context_window; AGY requires explicit token limits",m.id))?;
                let output = m.max_output_tokens.ok_or_else(|| format!("{} lacks max_output_tokens; AGY requires explicit token limits",m.id))?;
                // Leave room for input even when the catalog's maximum completion is as large as its context.
                Ok(json!({"modelId":m.id,"displayName":m.name,"maxTokens":context,"maxOutputTokens":output.min(context / 4),"supportsThinking":!m.reasoning_levels.is_empty(),"supportsImages":m.supports_images}))
            }).collect::<Result<Vec<_>,String>>()?;
            let path = dir.join("admin_settings.json");
            private_write(
                &path,
                &serde_json::to_vec(&json!({"models":{"list":models}})).unwrap(),
            )?;
            // Keep the copy for adapters that honour the override, but AGY
            // itself only reads its system file; say so when the catalogue is
            // missing there, because unknown models get 32k/4k defaults.
            if let Some(system) = agy_admin_settings_path() {
                if let Some(declared) = agy_declared_models(&system) {
                    let missing: Vec<&str> = self
                        .models
                        .iter()
                        .map(|m| m.id.as_str())
                        .filter(|id| !declared.contains(*id))
                        .collect();
                    if !missing.is_empty() {
                        eprintln!(
                            "[zero-code-rust] AGY reads {}; these models are not declared there, so AGY falls back to 32k context / 4k output: {}",
                            system.display(),
                            missing.join(", ")
                        );
                    }
                }
            }
            vars.insert(
                "ANTIGRAVITY_ADMIN_SETTINGS_PATH".into(),
                path.to_string_lossy().into(),
            );
            vars.insert(
                "AGY_LLM_GATEWAY_URL".into(),
                self.base_url.trim_end_matches("/v1").into(),
            );
            vars.insert("AGY_LLM_GATEWAY_WIRE_PROTOCOL".into(), "openai".into());
            vars.insert("AGY_LLM_GATEWAY_API_KEY".into(), key);
            let mut gateway_models = self.models.iter().map(|m| m.id.clone()).collect::<Vec<_>>();
            if concrete.is_some() {
                gateway_models.push("gemini-3.8-flash".into());
            }
            vars.insert("AGY_LLM_GATEWAY_MODELS".into(), gateway_models.join(","));
            for tier in ["PRO", "FLASH", "FLASH_LITE"] {
                vars.insert(
                    format!("AGY_LLM_GATEWAY_TIER_{tier}"),
                    selected_model.into(),
                );
            }
        } else {
            // An app-owned Codex home preserves our sessions across restarts without modifying ~/.codex.
            let home = dir.join("codex");
            fs::create_dir_all(&home).map_err(|e| e.to_string())?;
            let catalog_path = home.join("models.json");
            let instructions_path = home.join(format!(
                "model-instructions-{}.md",
                hex::encode(Sha256::digest(selected.as_bytes()))
            ));
            let instructions = self.instructions_for_model(selected);
            let mut codex_catalog = self.catalog.clone();
            if instructions.is_some() {
                private_write(&instructions_path, instructions.unwrap().as_bytes())?;
                // The app owns the active model's base prompt through
                // model_instructions_file. Leaving catalog-owned prompts here
                // makes Codex append a second, stale prompt when models change.
                if let Some(models) = codex_catalog
                    .get_mut("models")
                    .and_then(Value::as_array_mut)
                {
                    for model in models {
                        if let Some(messages) = model
                            .get_mut("model_messages")
                            .and_then(Value::as_object_mut)
                        {
                            messages.insert("instructions_template".into(), json!(""));
                        }
                        if let Some(model) = model.as_object_mut() {
                            model.insert("use_responses_lite".into(), json!(false));
                        }
                    }
                }
            }
            if codex_catalog.get("models").is_some() {
                private_write(&catalog_path, &serde_json::to_vec(&codex_catalog).unwrap())?;
            }
            let mut config = json!({"web_search":"disabled","model":selected,"model_provider":"zero_code","model_providers":{"zero_code":{"name":self.name,"base_url":self.base_url,"env_key":"ZC_PROVIDER_API_KEY","wire_api":"responses","requires_openai_auth":false}}});
            if instructions.is_some() {
                config["model_instructions_file"] = json!(instructions_path);
            }
            // The isolated home owns provider credentials and sessions, but
            // should still expose the operator's configured MCP servers.
            // CUA is added separately through ACP's per-session mcpServers.
            let source_home = env::var_os("CODEX_HOME")
                .map(PathBuf::from)
                .or_else(|| env::var_os("HOME").map(|home| PathBuf::from(home).join(".codex")));
            if let Some(source_home) = source_home {
                let source_path = source_home.join("config.toml");
                match fs::read_to_string(&source_path) {
                    Ok(raw) => {
                        let source: toml::Value = toml::from_str(&raw).map_err(|e| {
                            format!("Invalid Codex config {}: {e}", source_path.display())
                        })?;
                        if let Some(servers) = source.get("mcp_servers") {
                            if !servers.is_table() {
                                return Err(format!(
                                    "mcp_servers must be a table in {}",
                                    source_path.display()
                                ));
                            }
                            config["mcp_servers"] =
                                serde_json::to_value(servers).map_err(|e| e.to_string())?;
                        }
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}
                    Err(e) => {
                        return Err(format!("Cannot read {}: {e}", source_path.display()));
                    }
                }
            }
            if key.is_empty() {
                config["model_providers"]["zero_code"]
                    .as_object_mut()
                    .unwrap()
                    .remove("env_key");
            }
            if self.catalog.get("models").is_some() {
                config["model_catalog_json"] = json!(catalog_path);
            }
            let mut startup_config = config.clone();
            startup_config["model"] = json!(self.default_model);
            let toml: toml::Value = serde_json::from_value(startup_config)
                .map_err(|e| format!("Invalid Codex configuration: {e}"))?;
            private_write(
                &home.join("config.toml"),
                toml::to_string(&toml)
                    .map_err(|e| e.to_string())?
                    .as_bytes(),
            )?;
            vars.insert("CODEX_HOME".into(), home.to_string_lossy().into());
            vars.insert("ZC_PROVIDER_API_KEY".into(), key);
            vars.insert("CODEX_CONFIG".into(), config.to_string());
            vars.insert("MODEL_PROVIDER".into(), "zero_code".into());
        }
        Ok(vars)
    }
    pub async fn complete(
        &self,
        node: &Value,
        prompt: &str,
        system: &str,
    ) -> Result<Value, String> {
        let model = node
            .get("model")
            .and_then(Value::as_str)
            .filter(|s| !s.is_empty())
            .unwrap_or(&self.default_model);
        let metadata = self
            .models
            .iter()
            .find(|m| m.id == model)
            .ok_or_else(|| format!("Unknown model {model}; sync provider catalog"))?;
        let mut messages = vec![];
        if !system.is_empty() {
            messages.push(json!({"role":"system","content":system}));
        }
        messages.push(json!({"role":"user","content":prompt}));
        let mut body = json!({"model":model,"messages":messages,"max_tokens":metadata.max_output_tokens.unwrap_or(4096).min(8192)});
        if let Some(t) = node.get("temperature") {
            body["temperature"] = t.clone();
        }
        let json_output = node.get("output_format").and_then(Value::as_str) == Some("json");
        if json_output {
            body["response_format"] = json!({"type":"json_object"});
        }
        let res = self
            .authorize(
                self.client()?
                    .post(format!("{}/chat/completions", self.base_url))
                    .json(&body),
            )?
            .send()
            .await
            .map_err(|_| "LLM request failed or timed out")?;
        if !res.status().is_success() {
            // Upstream rejections (unsupported temperature, response_format,
            // oversized prompt) are otherwise indistinguishable from a 400 we
            // caused, so keep the provider's own message.
            let status = res.status();
            let detail = res
                .text()
                .await
                .unwrap_or_default()
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ");
            let detail = detail.chars().take(300).collect::<String>();
            return Err(if detail.is_empty() {
                format!("LLM provider returned HTTP {status}")
            } else {
                format!("LLM provider returned HTTP {status}: {detail}")
            });
        }
        let raw: Value = res.json().await.map_err(|_| "Invalid LLM response JSON")?;
        let choice = &raw["choices"][0];
        if choice["finish_reason"] == "length" {
            return Err("LLM output was truncated".into());
        }
        let text = choice["message"]["content"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or("LLM returned no text")?;
        let mut result = json!({"text":text,"summary":text,"model":model,"provider":self.id,"usage":raw["usage"]});
        if json_output {
            result["data"] =
                serde_json::from_str(text).map_err(|_| "LLM did not return valid JSON")?;
        }
        Ok(result)
    }
}
fn normalize_catalog(raw: &Value) -> Result<Vec<Model>, String> {
    let entries = raw
        .get("models")
        .or_else(|| raw.get("data"))
        .and_then(Value::as_array)
        .ok_or("Catalog must contain models or data array")?;
    let mut seen = HashSet::new();
    let mut models = vec![];
    for v in entries {
        if v.get("supported_in_api").and_then(Value::as_bool) == Some(false) {
            continue;
        }
        let id = v
            .get("slug")
            .or_else(|| v.get("id"))
            .and_then(Value::as_str)
            .ok_or("Catalog model lacks id/slug")?;
        if id.is_empty() || !seen.insert(id.to_string()) {
            continue;
        }
        let context = v
            .get("context_window")
            .and_then(Value::as_u64)
            .filter(|n| *n > 0);
        let output = v
            .get("max_output_tokens")
            .and_then(Value::as_u64)
            .filter(|n| *n > 0);
        if context.zip(output).is_some_and(|(c, o)| o >= c) {
            return Err(format!(
                "Invalid token limits for {id}: output must be smaller than context"
            ));
        }
        models.push(Model {
            id: id.into(),
            name: v
                .get("display_name")
                .and_then(Value::as_str)
                .unwrap_or(id)
                .into(),
            context_window: context,
            max_output_tokens: output,
            reasoning_levels: v
                .get("supported_reasoning_levels")
                .and_then(Value::as_array)
                .map(|a| {
                    a.iter()
                        .filter_map(|v| {
                            v.as_str()
                                .or_else(|| v.get("effort").and_then(Value::as_str))
                        })
                        .map(str::to_string)
                        .collect()
                })
                .unwrap_or_default(),
            supports_images: v
                .get("input_modalities")
                .and_then(Value::as_array)
                .is_some_and(|a| a.iter().any(|v| v == "image")),
        });
    }
    if models.is_empty() {
        return Err("Catalog contains no usable models".into());
    }
    Ok(models)
}

pub async fn list(State(s): State<Arc<AppState>>) -> Json<Value> {
    Json(s.providers.public())
}
#[derive(Deserialize)]
pub struct SaveRequest {
    #[serde(flatten)]
    provider: Provider,
    #[serde(default)]
    make_default: bool,
    #[serde(default)]
    clear_api_key: bool,
}
pub async fn save(State(s): State<Arc<AppState>>, Json(r): Json<SaveRequest>) -> ApiResult {
    s.providers
        .save(r.provider, r.make_default, r.clear_api_key)
        .map_err(bad)?;
    Ok(Json(s.providers.public()))
}
pub async fn delete(State(s): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult {
    s.providers
        .update(|d| {
            if d.default_provider.as_deref() == Some(&id) {
                return Err("Choose another default provider before deleting this one".into());
            }
            d.providers.retain(|p| p.id != id);
            Ok(())
        })
        .map_err(bad)?;
    Ok(Json(s.providers.public()))
}
pub async fn sync(State(s): State<Arc<AppState>>, AxumPath(id): AxumPath<String>) -> ApiResult {
    let p = s
        .providers
        .resolve(Some(&id))
        .map_err(bad)?
        .ok_or_else(|| bad("Provider not found"))?;
    let (models, raw) = p.fetch_catalog().await.map_err(bad)?;
    if !models.iter().any(|m| m.id == p.default_model) {
        return Err(bad(
            "Default model is absent from catalog; update it before syncing",
        ));
    }
    s.providers
        .update(|d| {
            let current = d
                .providers
                .iter_mut()
                .find(|v| v.id == id)
                .ok_or("Provider was removed")?;
            if current.base_url != p.base_url
                || current.catalog_url != p.catalog_url
                || current.api_key != p.api_key
                || current.env_key != p.env_key
                || current.default_model != p.default_model
            {
                return Err("Provider changed while syncing; retry".into());
            }
            current.models = models;
            current.catalog = raw;
            Ok(())
        })
        .map_err(bad)?;
    Ok(Json(s.providers.public()))
}
pub async fn import_codex(State(s): State<Arc<AppState>>) -> ApiResult {
    let home = env::var_os("CODEX_HOME")
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(env::var("HOME").unwrap_or_default()).join(".codex"));
    let raw = fs::read_to_string(home.join("config.toml"))
        .map_err(|_| bad("Cannot read local Codex config"))?;
    let config: toml::Value =
        toml::from_str(&raw).map_err(|_| bad("Invalid local Codex config"))?;
    let id = config
        .get("model_provider")
        .and_then(toml::Value::as_str)
        .ok_or_else(|| bad("Codex has no custom model provider"))?;
    let p = config
        .get("model_providers")
        .and_then(|v| v.get(id))
        .ok_or_else(|| bad("Codex provider configuration missing"))?;
    let text = |key: &str| {
        p.get(key)
            .and_then(toml::Value::as_str)
            .unwrap_or_default()
            .to_string()
    };
    let provider = Provider {
        id: format!("codex-{id}"),
        name: text("name"),
        base_url: text("base_url"),
        catalog_url: p
            .get("model_catalog_url")
            .and_then(toml::Value::as_str)
            .map(str::to_string),
        api_key: String::new(),
        env_key: text("env_key"),
        default_model: config
            .get("model")
            .and_then(toml::Value::as_str)
            .unwrap_or_default()
            .into(),
        models: vec![],
        catalog: Value::Null,
    };
    provider.key().map_err(bad)?;
    let provider_id = provider.id.clone();
    s.providers.save(provider, true, false).map_err(bad)?;
    sync(State(s), AxumPath(provider_id)).await
}
pub async fn complete(State(s): State<Arc<AppState>>, Json(node): Json<Value>) -> Response {
    let result = async {
        let provider = s
            .providers
            .resolve(node.get("provider").and_then(Value::as_str))?
            .ok_or("Configure an LLM provider in Settings first")?;
        provider
            .complete(
                &node,
                node["prompt"].as_str().unwrap_or_default(),
                node["system_prompt"].as_str().unwrap_or_default(),
            )
            .await
    }
    .await;
    match result {
        Ok(v) => Json(v).into_response(),
        Err(e) => bad(e).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn catalog_shapes_and_budgets() {
        let m=normalize_catalog(&json!({"models":[{"slug":"terra","context_window":500000,"max_output_tokens":128000,"supported_reasoning_levels":[{"effort":"high"}],"input_modalities":["image"]}]})).unwrap();
        assert_eq!(m[0].max_output_tokens, Some(128000));
        assert_eq!(m[0].reasoning_levels, vec!["high"]);
        assert!(m[0].supports_images);
        assert_eq!(
            normalize_catalog(&json!({"data":[{"id":"plain"},{"id":"plain"}]}))
                .unwrap()
                .len(),
            1
        );
        assert!(normalize_catalog(
            &json!({"models":[{"slug":"bad","context_window":100,"max_output_tokens":100}]})
        )
        .is_err());
    }
    #[test]
    fn persistence_redacts_and_preserves_secret() {
        let dir = env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let registry = ProviderRegistry::open(&dir).unwrap();
        let mut p:Provider=serde_json::from_value(json!({"id":"test","name":"Test","base_url":"https://example.com/v1","catalog_url":null,"default_model":"m","api_key":"private-test-key"})).unwrap();
        registry.save(p.clone(), true, false).unwrap();
        assert!(!registry.public().to_string().contains("private-test-key"));
        p.api_key.clear();
        registry.save(p, false, false).unwrap();
        assert_eq!(
            ProviderRegistry::open(&dir)
                .unwrap()
                .resolve(None)
                .unwrap()
                .unwrap()
                .key()
                .unwrap(),
            "private-test-key"
        );
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(
                fs::metadata(dir.join("providers.json"))
                    .unwrap()
                    .permissions()
                    .mode()
                    & 0o777,
                0o600
            );
        }
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn engines_share_credentials_and_preserve_catalog_limits() {
        let dir = env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let raw = json!({"models":[
            {"slug":"terra","display_name":"Terra","context_window":500000,"max_output_tokens":128000,"model_messages":{"instructions_template":"You are Terra."}},
            {"slug":"gemini","display_name":"Gemini","context_window":1000000,"max_output_tokens":64000,"model_messages":{"instructions_template":"You are Antigravity."}}
        ]});
        let p = Provider {
            id: "test".into(),
            name: "Test".into(),
            base_url: "https://example.com/v1".into(),
            catalog_url: None,
            api_key: "test-secret".into(),
            env_key: String::new(),
            default_model: "terra".into(),
            models: normalize_catalog(&raw).unwrap(),
            catalog: raw,
        };
        let codex = p.engine_env(&dir, "codex", None).unwrap();
        let agy = p.engine_env(&dir, "agy", None).unwrap();
        assert_eq!(codex["ZC_PROVIDER_API_KEY"], agy["AGY_LLM_GATEWAY_API_KEY"]);
        assert!(!agy.contains_key("CODEX_CONFIG"));
        assert!(!agy.contains_key("CODEX_HOME"));
        assert!(!agy.contains_key("ZC_PROVIDER_API_KEY"));
        let config: Value = serde_json::from_str(&codex["CODEX_CONFIG"]).unwrap();
        assert_eq!(config["web_search"], "disabled");
        assert!(!codex["CODEX_CONFIG"].contains("test-secret"));
        let instructions_path = config["model_instructions_file"].as_str().unwrap();
        assert_eq!(
            fs::read_to_string(instructions_path).unwrap(),
            "You are Terra."
        );
        let runtime_catalog: Value = serde_json::from_slice(
            &fs::read(config["model_catalog_json"].as_str().unwrap()).unwrap(),
        )
        .unwrap();
        assert_eq!(
            runtime_catalog["models"][0]["model_messages"]["instructions_template"],
            ""
        );
        assert_eq!(runtime_catalog["models"][0]["use_responses_lite"], false);
        let gemini = p.engine_env(&dir, "codex", Some("gemini")).unwrap();
        let gemini_config: Value = serde_json::from_str(&gemini["CODEX_CONFIG"]).unwrap();
        assert_eq!(
            fs::read_to_string(gemini_config["model_instructions_file"].as_str().unwrap()).unwrap(),
            "You are Antigravity."
        );
        assert_ne!(
            instructions_path,
            gemini_config["model_instructions_file"].as_str().unwrap()
        );
        let admin: Value =
            serde_json::from_slice(&fs::read(&agy["ANTIGRAVITY_ADMIN_SETTINGS_PATH"]).unwrap())
                .unwrap();
        assert_eq!(admin["models"]["list"][0]["maxTokens"], 500000);
        assert_eq!(admin["models"]["list"][0]["maxOutputTokens"], 125000);
        assert_eq!(p.models[0].max_output_tokens, Some(128000));
        let mut missing = p.clone();
        missing.models[0].max_output_tokens = None;
        assert!(missing.engine_env(&dir, "agy", None).is_err());
        assert!(p.engine_env(&dir, "codex", Some("unknown")).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn agy_accepts_the_folded_gemini_flash_id_and_codex_keeps_the_exact_one() {
        let dir = env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let raw = json!({"models":[
            {"slug":"gemini-3.8-flash-medium","display_name":"Gemini 3.8 Flash (Medium)","context_window":1048576,"max_output_tokens":65536},
            {"slug":"gemini-3.8-flash-high","display_name":"Gemini 3.8 Flash (High)","context_window":1048576,"max_output_tokens":65536}
        ]});
        let p = Provider {
            id: "paws".into(),
            name: "Paws".into(),
            base_url: "https://example.com/v1".into(),
            catalog_url: None,
            api_key: "test-secret".into(),
            env_key: String::new(),
            default_model: "gemini-3.8-flash-medium".into(),
            models: normalize_catalog(&raw).unwrap(),
            catalog: raw,
        };

        let agy = p.engine_env(&dir, "agy", Some("gemini-3.8-flash")).unwrap();
        let gateway = agy.get("AGY_LLM_GATEWAY_MODELS").unwrap();
        assert!(gateway.split(',').any(|id| id == "gemini-3.8-flash"));
        assert_eq!(agy["AGY_LLM_GATEWAY_TIER_PRO"], "gemini-3.8-flash-medium");

        let codex = p
            .engine_env(&dir, "codex", Some("gemini-3.8-flash-medium"))
            .unwrap();
        let codex_config: Value = serde_json::from_str(&codex["CODEX_CONFIG"]).unwrap();
        assert_eq!(codex_config["model"], "gemini-3.8-flash-medium");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn failed_updates_leave_registry_intact() {
        let dir = env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        let registry = ProviderRegistry::open(&dir).unwrap();
        let mut p:Provider=serde_json::from_value(json!({"id":"test","name":"Test","base_url":"https://example.com/v1","catalog_url":null,"default_model":"m","api_key":"secret"})).unwrap();
        registry.save(p.clone(), true, false).unwrap();
        p.base_url = "https://secret@example.com/v1".into();
        assert!(registry.save(p.clone(), false, false).is_err());
        assert_eq!(
            registry.resolve(None).unwrap().unwrap().base_url,
            "https://example.com/v1"
        );
        p.base_url = "https://example.com/v1".into();
        p.api_key.clear();
        registry.save(p, false, true).unwrap();
        assert_eq!(registry.resolve(None).unwrap().unwrap().key().unwrap(), "");
        assert!(registry.resolve(Some("missing")).is_err());
        fs::remove_dir_all(dir).unwrap();
    }
}
