# Repository Notes

## General

- This repository is the Zero Code workflow builder (React/TypeScript).
- Frontend sources live in `src/`; the canvas UI is in `src/components/features/workflow/`.
- The backend is written in Rust in `backend/` (Axum + Tokio + `rusqlite`), providing
  the full API surface, WebSocket bridges (`/ws/agent`, `/ws/terminal`), SQLite persistence,
  and static SPA serving.

## Verification commands

- `npm run lint` (React Router typegen + `tsc` + ESLint + Prettier)
- `npm run build`
- `cargo check --manifest-path backend/Cargo.toml`

There is no test suite in this repository, so those two commands are the gate
before committing.

## Backend architecture

- The backend runtime is pure Rust in `backend/`.
- During development, Vite (`npm run dev`) proxies `/api`, `/hooks`, and `/ws`
  to the Rust backend listening on port `3030` (`BACKEND_PORT`).
- In production, the compiled binary (`./backend/target/release/zero-code-backend`)
  serves both the REST/WebSocket endpoints and the built frontend SPA from
  `build/client/index.html`.

## Workflow engine notes

- Workflows are stored as TOML (`zero-code/workflow@1`) with version history in
  SQLite (`node:sqlite`, Node 24+).
- The dev server mounts the runner API via the `workflow-engine-api` Vite
  plugin; keep `createWorkflowHandler` as the single route surface.
- Agent nodes run through ACP: the runner spawns the provider adapter over stdio
  (`@agentclientprotocol/codex-acp@2.5.0` by default) and streams
  `session/update` events. The Agent Console in the canvas opens a WebSocket at
  `/ws/agent` (start, follow-up prompt, cancel, permission replies).
- The client side of ACP is the community `agent-client-protocol` crate
  (`backend/src/acp_sdk.rs`): the crate owns the connection, request/response
  pairing, replies to agent-initiated requests, and the child's process group.
  Chat sessions and short-lived workflow agent steps use this transport.
  Payloads stay untyped on purpose —
  `codex-acp` adds `models` to `session/new` and exposes `_session/steering`,
  which the published schema would drop. The adapter is launched as
  `sh -c 'cd <workspace> && exec <adapter>'` because the SDK has no working
  directory option; `exec` keeps the process group intact for shutdown.
- Agents are killed on SIGTERM/SIGINT (`shutdown_all_sessions`) and on idle
  after `ZC_IDLE_GRACE_SECS` (default 180s, `ZC_IDLE_SWEEP_SECS` default 60s
  for the sweep). `ZC_KEEPALIVE_SILENCE_SECS` (default 90s) drops a socket that
  pings but stopped answering; the UI then shows Reconnect.
- ACP sessions start in Codex's `agent-full-access` mode
  (`INITIAL_AGENT_MODE`): the adapter's default "Auto review" resolves every
  escalation with the guardian reviewer, which needs structured output that
  third-party Responses bridges reject, so approvals (including writes outside
  the workspace and MCP tool calls) failed without ever reaching the UI. The
  permissions pill in the chat settings switches a session to read-only,
  workspace-write, auto review, or full access.
- `initialize` declares `_meta.jetbrains.air` with `sessionIndex`
  (`client_capabilities`). `codex-acp` gates every `_session/*` method on that
  capability, and `_session/rename` is how the backend tells the adapter the
  thread's title before the first turn ends; without it the adapter answers
  "method not found" and then asks a model it pins (`gpt-5.6-luna`) to name the
  thread itself. For the same reason the adapter runs with
  `CODEX_ACP_PROMPT_SUGGESTIONS=false`: the follow-up suggestions it would
  generate after every turn are not rendered anywhere and also use that pinned
  model.
- AGY as ACP provider runs as the engine and zero-code is only its UI. The
  adapter is launched exactly as Antigravity documents for ACP clients: `agy`
  with the single argument `acp`, plus `--dangerously-skip-permissions` because
  the app runs AGY in full-permission mode by default
  (`AGY_ACP_SKIP_PERMISSIONS=0` opts out, `WORKFLOW_ACP_AGY_CMD` replaces the
  command line, `AGY_ACP_ARGS` appends extra flags). With approvals enabled the
  requests reach the UI and pause the turn. Headless workflow steps have no UI,
  so they approve every permission request themselves
  (`WORKFLOW_AGENT_AUTO_APPROVE=0` restores deny-by-default). `initialize` sends an honest `clientInfo` and an empty capability set to
  AGY (the JetBrains Air `sessionIndex` capability is `codex-acp`-only), since
  Antigravity scopes some models to specific editor clients and impersonating
  one is out of bounds. The backend also sets no `AGY_LLM_GATEWAY_*` variables,
  writes no `admin_settings.json`, folds no model ids and injects no prompt. It also strips every `AGY_*`/`ANTIGRAVITY_*` variable from the
  adapter's environment (`acp_sdk::spawn(strip_env)`, `env -u`), so a backend
  started from a shell that exported a gateway still runs the same AGY the CLI
  would; the engine pool key includes that strip list. `/api/agent/config?provider=agy` probes `session/new`, so the picker
  lists exactly the models and options AGY reports, and a choice goes back
  verbatim through `session/set_config_option`. App-registry providers,
  `CODEX_CONFIG`, model instructions and `initialize`-time renames stay
  Codex-only. Configure AGY's gateway/models in AGY's own
  `admin_settings.json` with explicit `maxTokens` (context window) and
  `maxOutputTokens` (completion budget), otherwise AGY defaults to 32k/4k and
  crashes with `maxMessageTokens must be positive, got 0` on large contexts.
- `WORKFLOW_AGENT_SIMULATE=1` (or `provider = "simulate"` on an agent node)
  keeps a workflow run deterministic and offline.
- Supported node types: `trigger`, `condition`, `action`, `llm`, `agent`,
  `gate`, `wait`, `loop`, `parallel`, `subflow`, `code`, `const`, and `end`.
- Connectors: `http`, `shell`, `github`, `linear`, `telegram`, and `cua`.

## TryCua Desktop VM & Computer Use

- Manages an isolated container (`zero-code-computer`) based on
  `docker.io/trycua/xfce-cua` with `cua-driver` over Docker or Podman
  (`src/workflow/runner/cua/container.ts` and `backend/src/cua.rs`).
- Exposed via REST endpoints under `/api/cua/*`:
  - `GET /api/cua/status`: Reports runtime engine (docker/podman), container
    state, ports, problem hints, and VNC viewer connection info.
  - `POST /api/cua/action`: Triggers `pull`, `start`, `stop`, `restart`, `remove`.
  - `GET /api/cua/frame`: Returns direct JPEG screenshot frame for fallback viewing.
  - `POST /api/cua/exec`: Runs commands inside the container via `docker exec`.
- Agent nodes with `computer_use = "container"` automatically inject the
  `trycua-desktop` MCP server into ACP sessions using the `zero-code-cua-mcp`
  shim. The shim maps guest paths, forces foreground delivery for TigerVNC/X11,
  and surfaces screenshot paths.
- The desktop UI in `/chat` and `AgentConsoleDrawer` features an interactive
  noVNC RFB canvas (`CuaVncViewer`) connecting to websockify on
  `ZC_CUA_VIEWER_PORT` (default 6081) with clipboard sync, scaling, and
  fallback to `CuaScreenPane`.

## Chat workspace notes

- A workspace is one folder on disk, registered in `.zero-code/workspaces.json`
  (override with `WORKSPACES_FILE`). The server's own checkout is added on
  first run; users add/remove folders from the chat header and can keep several
  open at once.
- `/chat` is the agent chat plus a workspace panel: file tree with a Monaco
  preview, expandable git diffs, and a terminal tab. Chat sessions are keyed by
  workspace id in `src/stores/chat-store.ts`, so switching workspaces keeps the
  other conversation (including a running turn) alive.
- The panel is backed by read-only REST endpoints under `/api/workspaces/:id/*`
  (`info`, `tree`, `files`, `file`, `raw`, `git`, `diff`) in
  `src/workflow/runner/workspace.ts`, plus `GET/POST/PATCH/DELETE
/api/workspaces`. Every relative path is resolved against that workspace;
  escapes are rejected and only text files are returned.
- Raw files and images are served via `/api/workspaces/:id/raw` with proper
  MIME types. Chat bubbles automatically render inline image thumbnails and
  lightboxes for markdown file links pointing to images.
- The terminal tab talks to `/ws/terminal`
  (`src/workflow/runner/terminal/socket.ts`), which hosts a real pty through a
  small Python `pty.fork` shim (no native addon). Resizes travel as control
  frames on stdin. The socket resolves the shell's cwd from the same registry,
  so a terminal always belongs to a workspace.
- Monaco is bundled locally (no CDN) and loaded lazily by
  `src/components/features/monaco/*`; keep new editor usage behind
  `React.lazy` so the initial chat bundle stays small.

## Commit messages

- Use `git commit -F <file>` for non-trivial multi-line messages.
