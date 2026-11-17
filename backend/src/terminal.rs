use axum::{
    extract::{
        ws::{Message, WebSocket},
        State, WebSocketUpgrade,
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use futures_util::{SinkExt, StreamExt};
use serde::Deserialize;
use std::{process::Stdio, sync::Arc};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    process::{Child, Command},
    sync::mpsc,
};

use crate::AppState;

const PTY_HOST_SCRIPT: &str = r#"
import fcntl, os, pty, select, signal, struct, sys, termios

rows, cols, cwd = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]
command = sys.argv[4:]
NUL = bytes([0])
LF = bytes([10])
CONTROL = NUL + b"R"

pid, fd = pty.fork()
if pid == 0:
    try:
        os.chdir(cwd)
    except OSError:
        pass
    env = os.environ.copy()
    env["TERM"] = "xterm-256color"
    env["COLORTERM"] = "truecolor"
    try:
        os.execvpe(command[0], command, env)
    except OSError as error:
        os.write(2, str(error).encode())
        os._exit(127)

def apply_size(row_count, col_count):
    try:
        fcntl.ioctl(
            fd,
            termios.TIOCSWINSZ,
            struct.pack("HHHH", row_count, col_count, 0, 0),
        )
        os.kill(pid, signal.SIGWINCH)
    except OSError:
        pass

apply_size(rows, cols)
stdin_fd = sys.stdin.fileno()
pending = b""

while True:
    try:
        ready, _, _ = select.select([fd, stdin_fd], [], [])
    except OSError:
        break
    if fd in ready:
        try:
            data = os.read(fd, 65536)
        except OSError:
            break
        if not data:
            break
        try:
            os.write(1, data)
        except OSError:
            break
    if stdin_fd in ready:
        try:
            chunk = os.read(stdin_fd, 65536)
        except OSError:
            break
        if not chunk:
            break
        pending += chunk
        forwarded = b""
        while True:
            index = pending.find(CONTROL)
            if index < 0:
                forwarded += pending
                pending = b""
                break
            forwarded += pending[:index]
            end = pending.find(LF, index)
            if end < 0:
                pending = pending[index:]
                break
            frame = pending[index + 2:end].decode("ascii", "ignore")
            pending = pending[end + 1:]
            try:
                new_cols, new_rows = (int(part) for part in frame.split(","))
                apply_size(new_rows, new_cols)
            except ValueError:
                pass
        if forwarded:
            try:
                os.write(fd, forwarded)
            except OSError:
                break

status = 0
try:
    _, wait_status = os.waitpid(pid, 0)
    status = os.WEXITSTATUS(wait_status) if os.WIFEXITED(wait_status) else 1
except OSError:
    pass
sys.exit(status)
"#;

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum TerminalClientMessage {
    Start {
        #[serde(rename = "workspaceId")]
        workspace_id: Option<String>,
        cols: Option<u16>,
        rows: Option<u16>,
    },
    Input {
        data: String,
    },
    Resize {
        cols: u16,
        rows: u16,
    },
    Kill,
}

pub async fn ws_terminal_handler(
    ws: WebSocketUpgrade,
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Response {
    if state.auth.read_session(&headers).is_none() {
        return StatusCode::UNAUTHORIZED.into_response();
    }
    ws.on_upgrade(move |socket| handle_terminal_socket(socket, state))
}

async fn handle_terminal_socket(socket: WebSocket, state: Arc<AppState>) {
    let (mut ws_sender, mut ws_receiver) = socket.split();
    let (tx, mut rx) = mpsc::unbounded_channel::<String>();

    let writer_task = tokio::spawn(async move {
        while let Some(msg) = rx.recv().await {
            if ws_sender.send(Message::Text(msg.into())).await.is_err() {
                break;
            }
        }
    });

    let mut child: Option<Child> = None;
    let mut stdin_tx: Option<mpsc::UnboundedSender<Vec<u8>>> = None;

    while let Some(Ok(Message::Text(text))) = ws_receiver.next().await {
        let Ok(parsed) = serde_json::from_str::<TerminalClientMessage>(&text) else {
            let _ = tx.send(
                serde_json::json!({ "type": "error", "message": "Invalid JSON message" })
                    .to_string(),
            );
            continue;
        };

        match parsed {
            TerminalClientMessage::Start {
                workspace_id,
                cols,
                rows,
            } => {
                if child.is_some() {
                    let _ = tx.send(
                        serde_json::json!({ "type": "error", "message": "Terminal already running" })
                            .to_string(),
                    );
                    continue;
                }
                let Some(ws_id) = workspace_id else {
                    let _ = tx.send(
                        serde_json::json!({ "type": "error", "message": "Pick a workspace before opening a shell." })
                            .to_string(),
                    );
                    continue;
                };
                let Some(ws) = state.workspaces.get(&ws_id) else {
                    let _ = tx.send(
                        serde_json::json!({ "type": "error", "message": "Pick a workspace before opening a shell." })
                            .to_string(),
                    );
                    continue;
                };

                let c = cols.unwrap_or(80).clamp(2, 500);
                let r = rows.unwrap_or(24).clamp(2, 500);
                let shell = std::env::var("SHELL").unwrap_or_else(|_| "/bin/zsh".to_string());

                let mut cmd = Command::new("python3");
                cmd.args([
                    "-c",
                    PTY_HOST_SCRIPT,
                    &r.to_string(),
                    &c.to_string(),
                    &ws.path,
                    &shell,
                    "-il",
                ])
                .current_dir(&ws.path)
                .env("TERM", "xterm-256color")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped());

                match cmd.spawn() {
                    Ok(mut spawned) => {
                        let pid = spawned.id();
                        let mut c_stdin = spawned.stdin.take().unwrap();
                        let mut c_stdout = spawned.stdout.take().unwrap();

                        let (in_tx, mut in_rx) = mpsc::unbounded_channel::<Vec<u8>>();
                        stdin_tx = Some(in_tx);

                        tokio::spawn(async move {
                            while let Some(bytes) = in_rx.recv().await {
                                if c_stdin.write_all(&bytes).await.is_err() {
                                    break;
                                }
                            }
                        });

                        let tx_out = tx.clone();
                        tokio::spawn(async move {
                            let mut buf = [0u8; 8192];
                            while let Ok(n) = c_stdout.read(&mut buf).await {
                                if n == 0 {
                                    break;
                                }
                                let data = String::from_utf8_lossy(&buf[..n]).to_string();
                                let _ = tx_out.send(
                                    serde_json::json!({ "type": "output", "data": data })
                                        .to_string(),
                                );
                            }
                            let _ = tx_out
                                .send(serde_json::json!({ "type": "exit", "code": 0 }).to_string());
                        });

                        let _ = tx.send(
                            serde_json::json!({
                                "type": "ready",
                                "shell": shell,
                                "cwd": ws.path,
                                "pid": pid,
                            })
                            .to_string(),
                        );
                        child = Some(spawned);
                    }
                    Err(err) => {
                        let _ = tx.send(
                            serde_json::json!({ "type": "error", "message": err.to_string() })
                                .to_string(),
                        );
                    }
                }
            }
            TerminalClientMessage::Input { data } => {
                if let Some(ref in_tx) = stdin_tx {
                    let _ = in_tx.send(data.into_bytes());
                }
            }
            TerminalClientMessage::Resize { cols, rows } => {
                let c = cols.clamp(2, 500);
                let r = rows.clamp(2, 500);
                if let Some(ref in_tx) = stdin_tx {
                    let _ = in_tx.send(format!("\0R{c},{r}\n").into_bytes());
                }
            }
            TerminalClientMessage::Kill => {
                break;
            }
        }
    }

    if let Some(mut c) = child {
        let _ = c.kill().await;
    }
    writer_task.abort();
}
