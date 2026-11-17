use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use hmac::{Hmac, Mac};
use rand::RngCore;
use scrypt::{scrypt, Params};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::{
    collections::HashMap,
    fs,
    path::{Path, PathBuf},
    sync::{Arc, Mutex},
    time::{SystemTime, UNIX_EPOCH},
};
use unicode_normalization::UnicodeNormalization;

use crate::AppState;

pub const SESSION_COOKIE: &str = "zc_session";
const SESSION_TTL_MS: u64 = 1000 * 60 * 60 * 24 * 7;
const LOGIN_WINDOW_MS: u64 = 1000 * 60 * 10;
const LOGIN_MAX_ATTEMPTS: u32 = 8;

type HmacSha256 = Hmac<Sha256>;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AuthUser {
    pub username: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct StoredUser {
    username: String,
    salt: String,
    hash: String,
    created_at: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct UsersFile {
    version: u32,
    users: Vec<StoredUser>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct SessionPayload {
    u: String,
    exp: u64,
}

struct AttemptRecord {
    count: u32,
    first: u64,
}

pub struct AuthManager {
    users: Mutex<HashMap<String, StoredUser>>,
    attempts: Mutex<HashMap<String, AttemptRecord>>,
    secret: String,
    secure_cookies: bool,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

pub fn hash_password(password: &str, salt: Option<String>) -> (String, String) {
    let salt_str = salt.unwrap_or_else(|| {
        let mut bytes = [0u8; 16];
        rand::thread_rng().fill_bytes(&mut bytes);
        hex::encode(bytes)
    });
    let normalized: String = password.nfkc().collect();
    // Matches Node.js crypto.scryptSync defaults: N=16384 (log_n=14), r=8, p=1, keylen=64
    let params = Params::new(14, 8, 1, 64).expect("valid scrypt params");
    let mut output = [0u8; 64];
    scrypt(
        normalized.as_bytes(),
        salt_str.as_bytes(),
        &params,
        &mut output,
    )
    .expect("scrypt computation succeeded");
    (salt_str, hex::encode(output))
}

pub fn verify_password(password: &str, salt: &str, expected_hash_hex: &str) -> bool {
    let (_, computed_hex) = hash_password(password, Some(salt.to_string()));
    if computed_hex.len() != expected_hash_hex.len() {
        return false;
    }
    let mut diff = 0u8;
    for (a, b) in computed_hex.bytes().zip(expected_hash_hex.bytes()) {
        diff |= a ^ b;
    }
    diff == 0
}

pub fn resolve_auth_secret(file: &Path, from_env: Option<String>) -> String {
    if let Some(env_val) = from_env {
        let trimmed = env_val.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    if let Ok(existing) = fs::read_to_string(file) {
        let trimmed = existing.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    let secret = hex::encode(bytes);
    if let Some(parent) = file.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let _ = fs::write(file, format!("{secret}\n"));
    secret
}

impl AuthManager {
    pub fn init(
        users_file: PathBuf,
        secret: String,
        seed_username: Option<String>,
        seed_password: Option<String>,
        secure_cookies: bool,
    ) -> Arc<Self> {
        let parsed: Option<UsersFile> = fs::read_to_string(&users_file)
            .ok()
            .and_then(|raw| serde_json::from_str(&raw).ok());

        let file = match parsed {
            Some(f) if !f.users.is_empty() => f,
            _ => {
                let u = seed_username.unwrap_or_else(|| "admin".to_string());
                let p = seed_password.unwrap_or_else(|| "admin".to_string());
                let (salt, hash) = hash_password(&p, None);
                let seeded = UsersFile {
                    version: 1,
                    users: vec![StoredUser {
                        username: u,
                        salt,
                        hash,
                        created_at: chrono::Utc::now().to_rfc3339(),
                    }],
                };
                if let Some(parent) = users_file.parent() {
                    let _ = fs::create_dir_all(parent);
                }
                if let Ok(json) = serde_json::to_string_pretty(&seeded) {
                    let _ = fs::write(&users_file, format!("{json}\n"));
                }
                seeded
            }
        };

        let mut map = HashMap::new();
        for user in file.users {
            map.insert(user.username.clone(), user);
        }

        Arc::new(Self {
            users: Mutex::new(map),
            attempts: Mutex::new(HashMap::new()),
            secret,
            secure_cookies,
        })
    }

    fn sign(&self, payload: &str) -> String {
        let mut mac =
            HmacSha256::new_from_slice(self.secret.as_bytes()).expect("HMAC accepts any key size");
        mac.update(payload.as_bytes());
        URL_SAFE_NO_PAD.encode(mac.finalize().into_bytes())
    }

    pub fn issue_session(&self, username: &str) -> String {
        let payload = SessionPayload {
            u: username.to_string(),
            exp: now_ms() + SESSION_TTL_MS,
        };
        let json = serde_json::to_string(&payload).unwrap_or_default();
        let encoded = URL_SAFE_NO_PAD.encode(json.as_bytes());
        let sig = self.sign(&encoded);
        format!("{encoded}.{sig}")
    }

    pub fn serialize_cookie(&self, value: &str, max_age_seconds: u64) -> String {
        let mut attrs = vec![
            format!("{}={}", SESSION_COOKIE, urlencoding::encode(value)),
            "Path=/".to_string(),
            "HttpOnly".to_string(),
            "SameSite=Lax".to_string(),
            format!("Max-Age={max_age_seconds}"),
        ];
        if self.secure_cookies {
            attrs.push("Secure".to_string());
        }
        attrs.join("; ")
    }

    pub fn read_session(&self, headers: &HeaderMap) -> Option<AuthUser> {
        let cookie_header = headers.get(header::COOKIE)?.to_str().ok()?;
        let mut session_raw = None;
        for part in cookie_header.split(';') {
            if let Some((name, val)) = part.split_once('=') {
                if name.trim() == SESSION_COOKIE {
                    session_raw = urlencoding::decode(val.trim()).ok().map(|s| s.into_owned());
                    break;
                }
            }
        }
        let raw = session_raw?;
        let (encoded, signature) = raw.rsplit_once('.')?;
        if encoded.is_empty() {
            return None;
        }
        let expected = self.sign(encoded);
        if signature != expected {
            return None;
        }
        let decoded = URL_SAFE_NO_PAD.decode(encoded.as_bytes()).ok()?;
        let payload: SessionPayload = serde_json::from_slice(&decoded).ok()?;
        if payload.exp < now_ms() {
            return None;
        }
        let users = self.users.lock().ok()?;
        if !users.contains_key(&payload.u) {
            return None;
        }
        Some(AuthUser {
            username: payload.u,
        })
    }

    fn too_many_attempts(&self, key: &str) -> Option<u64> {
        let mut attempts = self.attempts.lock().ok()?;
        let entry = attempts.get(key)?;
        let elapsed = now_ms().saturating_sub(entry.first);
        if elapsed > LOGIN_WINDOW_MS {
            attempts.remove(key);
            return None;
        }
        if entry.count < LOGIN_MAX_ATTEMPTS {
            return None;
        }
        Some((LOGIN_WINDOW_MS - elapsed).div_ceil(1000))
    }

    fn record_failure(&self, key: String) {
        if let Ok(mut attempts) = self.attempts.lock() {
            let now = now_ms();
            match attempts.get_mut(&key) {
                Some(entry) if now.saturating_sub(entry.first) <= LOGIN_WINDOW_MS => {
                    entry.count += 1;
                }
                _ => {
                    attempts.insert(
                        key,
                        AttemptRecord {
                            count: 1,
                            first: now,
                        },
                    );
                }
            }
        }
    }

    fn clear_attempts(&self, key: &str) {
        if let Ok(mut attempts) = self.attempts.lock() {
            attempts.remove(key);
        }
    }
}

pub async fn get_me(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Response {
    match state.auth.read_session(&headers) {
        Some(user) => Json(serde_json::json!({ "user": user })).into_response(),
        None => (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "Unauthorized" })),
        )
            .into_response(),
    }
}

#[derive(Deserialize)]
pub struct LoginRequest {
    username: Option<String>,
    password: Option<String>,
}

pub async fn post_login(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(input): Json<LoginRequest>,
) -> Response {
    let ip = headers
        .get("x-forwarded-for")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.split(',').next())
        .unwrap_or("local")
        .trim()
        .to_string();
    let key = format!("{ip}:/api/auth/login");

    if let Some(retry_after) = state.auth.too_many_attempts(&key) {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(serde_json::json!({
                "error": format!("Too many attempts. Retry in {retry_after}s.")
            })),
        )
            .into_response();
    }

    let username = input.username.unwrap_or_default().trim().to_string();
    let password = input.password.unwrap_or_default();

    let valid_user = {
        let users = state.auth.users.lock().unwrap();
        users.get(&username).and_then(|stored| {
            if verify_password(&password, &stored.salt, &stored.hash) {
                Some(stored.username.clone())
            } else {
                None
            }
        })
    };

    let Some(username) = valid_user else {
        state.auth.record_failure(key);
        return (
            StatusCode::UNAUTHORIZED,
            Json(serde_json::json!({ "error": "Invalid username or password" })),
        )
            .into_response();
    };

    state.auth.clear_attempts(&key);
    let token = state.auth.issue_session(&username);
    let cookie = state.auth.serialize_cookie(&token, SESSION_TTL_MS / 1000);

    let mut res = Json(serde_json::json!({ "user": { "username": username } })).into_response();
    if let Ok(hv) = HeaderValue::from_str(&cookie) {
        res.headers_mut().insert(header::SET_COOKIE, hv);
    }
    res
}

pub async fn post_logout(State(state): State<Arc<AppState>>) -> Response {
    let cookie = state.auth.serialize_cookie("", 0);
    let mut res = Json(serde_json::json!({ "ok": true })).into_response();
    if let Ok(hv) = HeaderValue::from_str(&cookie) {
        res.headers_mut().insert(header::SET_COOKIE, hv);
    }
    res
}
