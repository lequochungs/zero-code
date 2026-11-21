//! ACP transport built on the community `agent-client-protocol` SDK.
//!
//! The SDK owns request ids, error routing, cancellation, and process-group
//! teardown. This module only says what goes in and what comes out.
//!
//! Two things stay deliberately untyped:
//!
//! * `codex-acp` answers `session/new` with a `models` object that is not part
//!   of the published schema, and it exposes `_session/steering`. Typed
//!   requests would silently drop both.
//! * Our own wire shape (`turn_rows`, the WebSocket messages) is JSON, so
//!   forwarding the adapter's JSON unchanged keeps one representation.
//!
//! Everything else — the transport, the request/response pairing, replies to
//! agent-initiated requests, and never orphaning the child — is the SDK's.

use agent_client_protocol::{
    on_receive_notification, on_receive_request, v1::Responder, AcpAgent, AcpAgentConfig, Agent,
    Client, Error as AcpError, UntypedMessage,
};
use serde_json::Value;
use std::{
    collections::HashMap,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::Duration,
};
use tokio::sync::oneshot;

/// How long `shutdown` waits for the SDK's own graceful stop (stdin EOF, then
/// SIGTERM, then SIGKILL) before it aborts the connection and with it the
/// process group.
const SHUTDOWN_WAIT: Duration = Duration::from_secs(8);

/// One live connection to an agent process.
///
/// Cloning is cheap and shares the same connection, which is what the session
/// manager needs: one clone drives requests, another owns the teardown.
#[derive(Clone)]
pub struct SdkClient {
    connection: agent_client_protocol::v1::ConnectionTo<Agent>,
    alive: Arc<AtomicBool>,
    stopping: Arc<AtomicBool>,
    stop: Arc<Mutex<Option<oneshot::Sender<()>>>>,
    task: Arc<Mutex<Option<tokio::task::JoinHandle<()>>>>,
}

impl SdkClient {
    /// Send one request and wait for its response, as untyped JSON.
    pub async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        if !self.alive.load(Ordering::SeqCst) {
            return Err("ACP agent process exited".to_string());
        }
        let request = UntypedMessage::new(method, params).map_err(|err| err.to_string())?;
        self.connection
            .send_request(request)
            .block_task()
            .await
            .map_err(|err| err.to_string())
    }

    /// Same as [`Self::call`], but gives up instead of leaving the UI on
    /// "Starting…" forever.
    pub async fn call_within(
        &self,
        method: &str,
        params: Value,
        limit: Duration,
    ) -> Result<Value, String> {
        match tokio::time::timeout(limit, self.call(method, params)).await {
            Ok(result) => result,
            Err(_) => Err(format!(
                "{method} did not answer within {}s",
                limit.as_secs()
            )),
        }
    }

    /// Send a notification. A failure only means the agent is already gone,
    /// which the exit hook reports once.
    pub fn notify(&self, method: &str, params: Value) {
        if !self.alive.load(Ordering::SeqCst) {
            return;
        }
        if let Ok(notification) = UntypedMessage::new(method, params) {
            let _ = self.connection.send_notification(notification);
        }
    }

    /// Finish the connection so the SDK can close stdin and terminate the
    /// child's process group. Callers that only drop this handle would leave
    /// the child running until the connection task is dropped.
    pub async fn shutdown(&self) {
        self.stopping.store(true, Ordering::SeqCst);
        if let Some(stop) = self.stop.lock().unwrap().take() {
            let _ = stop.send(());
        }
        let task = self.task.lock().unwrap().take();
        if let Some(mut task) = task {
            if tokio::time::timeout(SHUTDOWN_WAIT, &mut task)
                .await
                .is_err()
            {
                task.abort();
            }
        }
    }
}

/// Callbacks the session manager supplies for one agent process.
pub struct Hooks<U, P, E> {
    /// Every notification the agent sends, as `(method, params)`.
    pub on_notification: U,
    /// Every agent-initiated request that carries `session/request_permission`.
    pub on_permission: P,
    /// Called once when the connection ends without being asked to.
    pub on_exit: E,
}

/// Spawn an agent and connect to it, returning a handle once the connection is
/// up (the child is spawned but not yet initialized).
pub async fn spawn<U, P, E>(
    command: &str,
    args: &[String],
    cwd: &str,
    extra_env: &HashMap<String, String>,
    strip_env: &[String],
    hooks: Hooks<U, P, E>,
) -> Result<SdkClient, String>
where
    U: Fn(String, Value) + Send + Sync + 'static,
    P: Fn(Value, Responder<Value>) + Send + Sync + 'static,
    E: Fn(String) + Send + Sync + 'static,
{
    // Say which adapter actually starts. Codex chats and AGY chats share this
    // pool, and "a codex-acp process is running" is otherwise easy to
    // misread as the AGY session spawning Codex.
    eprintln!(
        "[zero-code-rust] spawning {} {}",
        command,
        args.join(" ")
    );
    let mut config = AcpAgentConfig::new("/bin/sh")
        .arg("-c")
        .arg(launch_script(command, args, cwd, strip_env));
    for (name, value) in extra_env {
        config = config.env(name.clone(), value.clone());
    }
    let agent = AcpAgent::new(config);

    let (ready_tx, ready_rx) = oneshot::channel();
    let (stop_tx, stop_rx) = oneshot::channel::<()>();
    let (error_tx, error_rx) = oneshot::channel::<String>();

    let alive = Arc::new(AtomicBool::new(true));
    let stopping = Arc::new(AtomicBool::new(false));

    let Hooks {
        on_notification,
        on_permission,
        on_exit,
    } = hooks;
    let on_notification = Arc::new(on_notification);
    let on_permission = Arc::new(on_permission);
    let on_exit = Arc::new(on_exit);

    let notifications = on_notification.clone();
    let permissions = on_permission.clone();
    let alive_task = alive.clone();
    let stopping_task = stopping.clone();
    let exit_task = on_exit.clone();

    let connection = Client
        .v1()
        .name("zero-code-rust")
        .on_receive_notification(
            async move |notification: UntypedMessage, _cx| {
                let hook = notifications.clone();
                hook(
                    notification.method().to_string(),
                    notification.params().clone(),
                );
                Ok::<(), AcpError>(())
            },
            on_receive_notification!(),
        )
        .on_receive_request(
            async move |request: UntypedMessage, responder: Responder<Value>, _cx| {
                let hook = permissions.clone();
                if request.method() == "session/request_permission" {
                    hook(request.params().clone(), responder);
                } else {
                    // Anything we do not implement must still be answered, or
                    // the adapter waits on it forever.
                    let _ = responder.respond_with_error(AcpError::method_not_found().data(
                        format!("Method not supported by client: {}", request.method()),
                    ));
                }
                Ok::<(), AcpError>(())
            },
            on_receive_request!(),
        )
        .connect_with(
            agent,
            move |cx: agent_client_protocol::v1::ConnectionTo<Agent>| async move {
                let _ = ready_tx.send(cx.clone());
                let _ = stop_rx.await;
                Ok(())
            },
        );

    let task = tokio::spawn(async move {
        let outcome = connection.await;
        alive_task.store(false, Ordering::SeqCst);
        let message = match &outcome {
            Ok(()) => "ACP agent closed the connection".to_string(),
            Err(err) => format!("ACP agent exited: {err}"),
        };
        let _ = error_tx.send(message.clone());
        if !stopping_task.load(Ordering::SeqCst) {
            exit_task(message);
        }
    });

    let connection = tokio::select! {
        ready = ready_rx => match ready {
            Ok(connection) => connection,
            Err(_) => {
                let _ = tokio::time::timeout(SHUTDOWN_WAIT, task).await;
                return Err("the ACP agent did not start".to_string());
            }
        },
        message = error_rx => {
            return Err(message.unwrap_or_else(|_| "the ACP agent did not start".to_string()));
        }
    };

    let client = SdkClient {
        connection,
        alive,
        stopping,
        stop: Arc::new(Mutex::new(Some(stop_tx))),
        task: Arc::new(Mutex::new(None)),
    };
    *client.task.lock().unwrap() = Some(task);
    Ok(client)
}

/// `sh -c 'cd <cwd> && exec env -u … <command> …'`.
///
/// The SDK launches the process without a working directory, and an agent must
/// run inside the workspace. `exec` keeps the process group intact, so the
/// SDK's SIGTERM/SIGKILL still reaches the real agent instead of a wrapper.
///
/// `env -u` drops variables the host shell exported. The SDK can only add
/// environment variables, and an adapter that owns its own configuration must
/// not inherit an operator's leftovers.
fn launch_script(
    command: &str,
    args: &[String],
    cwd: &str,
    strip_env: &[String],
) -> String {
    let mut line = format!("cd {} && exec ", shell_quote(cwd));
    if !strip_env.is_empty() {
        line.push_str("env");
        for name in strip_env {
            line.push_str(" -u ");
            line.push_str(&shell_quote(name));
        }
        line.push(' ');
    }
    line.push_str(&shell_quote(command));
    for arg in args {
        line.push(' ');
        line.push_str(&shell_quote(arg));
    }
    line
}

fn shell_quote(raw: &str) -> String {
    let plain = !raw.is_empty()
        && raw
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_./:=@%+,".contains(c));
    if plain {
        raw.to_string()
    } else {
        format!("'{}'", raw.replace('\'', r"'\''"))
    }
}

#[cfg(test)]
mod tests {
    use super::{launch_script, shell_quote};

    #[test]
    fn leaves_plain_arguments_alone() {
        assert_eq!(
            shell_quote("/usr/local/bin/codex-acp"),
            "/usr/local/bin/codex-acp"
        );
        assert_eq!(shell_quote("agent-full-access"), "agent-full-access");
    }

    #[test]
    fn quotes_arguments_a_shell_would_split() {
        assert_eq!(shell_quote("/tmp/my workspace"), "'/tmp/my workspace'");
        assert_eq!(shell_quote("it's"), r"'it'\''s'");
        // An empty argument must survive as an empty argument.
        assert_eq!(shell_quote(""), "''");
    }

    #[test]
    fn the_child_runs_inside_the_workspace() {
        let script = launch_script(
            "npx",
            &[
                "-y".to_string(),
                "@agentclientprotocol/codex-acp@2.5.0".to_string(),
            ],
            "/home/kunio/work space",
            &[],
        );
        assert_eq!(
            script,
            "cd '/home/kunio/work space' && exec npx -y @agentclientprotocol/codex-acp@2.5.0"
        );
    }

    #[test]
    fn stripped_variables_never_reach_the_child() {
        let script = launch_script(
            "agy",
            &["acp".to_string()],
            "/tmp/ws",
            &[
                "AGY_LLM_GATEWAY_URL".to_string(),
                "ANTIGRAVITY_ADMIN_SETTINGS_PATH".to_string(),
            ],
        );
        assert_eq!(
            script,
            "cd /tmp/ws && exec env -u AGY_LLM_GATEWAY_URL \
             -u ANTIGRAVITY_ADMIN_SETTINGS_PATH agy acp"
        );
    }
}
