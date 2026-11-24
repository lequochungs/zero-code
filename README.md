# Zero Code

Zero Code is a self-hosted workflow automation platform and agent workspace.
You design workflows on an interactive React Flow canvas that compiles to a
declarative TOML document, run them with a lightweight engine, and delegate coding or
desktop tasks to AI agents over the [Agent Client Protocol](https://agentclientprotocol.com)
(ACP) — including Codex and AGY — with integrated Computer Use inside an isolated
desktop virtual container.

The server is written in Rust (`zero-code-backend`) with Axum, Tokio, and SQLite,
providing a high-performance, single-binary backend for all REST APIs, WebSockets,
and static single-page application serving. During frontend development, Vite
proxies API and WebSocket requests to the running Rust service.

[MIT licensed](LICENSE).

## Features

- **Visual workflow canvas** — drag-and-drop editor supporting 15 node types:
  triggers, conditions, actions, LLM invocations, ACP coding agents, human approval
  gates, delays, loops, parallel branches, subflows, inline JavaScript/Bash, constants,
  and workflow outputs.
- **TOML as source of truth** — every workflow serializes to a clean
  `zero-code/workflow@1` document that you can inspect, edit, diff, and version in git.
- **SQLite versioning & rollback** — every canvas save records an immutable version
  in SQLite; inspect history and roll back instantly from the UI or CLI.
- **Local runner** — supports manual execution, cron scheduling, and webhooks
  with item-level concurrency keys (`skip`, `queue`, `cancel_previous`), loop caps,
  and execution time limits.
- **Extensible connectors** — built-in actions and triggers for HTTP requests,
  local shell commands, GitHub, Linear, Telegram, and TryCua desktop automation.
- **ACP agent integration** — spawns ACP adapters (Codex, AGY) over stdio with
  bidirectional streaming, catalog inspection (models, reasoning effort, permission
  presets), prompt templating with JSONata expressions, and deterministic offline simulation.
- **TryCua Desktop VM & Computer Use** — orchestrates an isolated Linux XFCE desktop
  container (`docker.io/trycua/xfce-cua` + `cua-driver`). Agent nodes with
  `computer_use = "container"` automatically attach the `trycua-desktop` MCP server
  to interact with GUI applications, browsers, mouse, and keyboard.
- **Interactive noVNC RFB canvas** — native `@novnc/novnc` RFB viewer with clipboard
  synchronization, remote scaling, Ctrl+Alt+Del, and live PNG snapshot streaming in
  both the chat workspace and the workflow canvas drawer.
- **Developer chat workspace** — `/chat` combines multi-workspace agent chat with an
  integrated file tree, Monaco code editor, side-by-side git diff viewer, PTY terminal,
  and inline image rendering with lightbox preview.
- **High-performance Rust backend** — powered by Axum, Tokio, and SQLite, compiling to
  a single binary that uses minimal memory (~10 MB RAM) and manages PTY terminals natively.

## Architecture

```text
┌─────────────────────────────── Browser (React Router SPA) ───────────────────────────────┐
│              Workflow Canvas  ·  Agent Console  ·  Chat Workspace  ·  noVNC RFB          │
└───────────────┬──────────────────────────────────────────────┬───────────────────────────┘
                │ REST /api/*, /hooks/*                        │ WebSockets (/ws/*)
                ▼                                              ▼
┌────────────────────────────────── Rust Backend Service ───────────────────────────────────┐
│  zero-code-backend (backend/ - Axum + Tokio + SQLite)                                     │
│  ├─ WorkflowStore           SQLite (workflows, versions, runs, gates)                    │
│  ├─ WorkflowExecutor        TOML graph runner with JSONata evaluator & connectors        │
│  ├─ WorkspaceRegistry       Filesystem tree, Monaco file preview, git diff, /raw assets  │
│  ├─ CUA Orchestrator        Docker/Podman lifecycle for desktop VM container             │
│  ├─ /ws/agent               Bidirectional ACP WebSocket bridge                           │
│  ├─ /ws/terminal            Bidirectional native PTY terminal socket                     │
│  └─ SPA Static Server       Serves build/client/ assets and index.html fallback          │
└───────┬───────────────────────────────────────┬──────────────────────────────────┬───────┘
        │ stdio (NDJSON JSON-RPC)               │ docker/podman API & MCP          │ noVNC RFB (6081)
        ▼                                       ▼                                  ▼
┌───────────────────────┐             ┌────────────────────────────────┐ ┌─────────────────┐
│  ACP Agent Adapters   │             │   TryCua Desktop VM Container  │ │ websockify VNC  │
│  codex-acp / agy acp  │             │   (zero-code-computer, XFCE)   │ │  Xtigervnc RFB  │
└───────────────────────┘             └────────────────────────────────┘ └─────────────────┘
```

The frontend client is built as a Single Page Application (`react-router` in SPA mode).
In development, the Vite server serves frontend components and proxies `/api`, `/hooks`,
and `/ws` to the Rust backend. In production, the Rust binary serves both the backend
endpoints and the prebuilt client SPA.

### Project layout

| Path                                   | Contents                                                   |
| -------------------------------------- | ---------------------------------------------------------- |
| `src/routes/`                          | Routes: workflow canvas, list, chat, login                 |
| `src/components/features/workflow/`    | React Flow canvas, node inspectors, drawer, Agent Console  |
| `src/components/features/agent-chat/`  | Agent chat workspace, settings, session history, bubbles   |
| `src/components/features/cua/`         | Native noVNC RFB viewer (`@novnc/novnc`) and snapshot pane |
| `src/components/features/terminal/`    | Xterm.js terminal pane communicating over `/ws/terminal`   |
| `src/components/features/files-tab/`   | Workspace file explorer and lazy Monaco code editor        |
| `src/components/features/diff-viewer/` | Git branch and worktree diff viewer                        |
| `src/workflow/core/`                   | TOML schemas (Zod), parser, validator, connector registry  |
| `backend/`                             | Rust backend implementation (Axum, Tokio, rusqlite)        |
| `bin/`                                 | CLI utilities: `wf.mjs` (engine CLI), `set-password.mjs`   |
| `scripts/`                             | Deployment automation script (`deploy.sh`)                 |

## Requirements

- **Rust & Cargo 1.80+** — required to build and run the backend (`backend/`).
- **Node.js 24+ & npm 11+** — required for frontend tooling and building client assets.
- **Docker or Podman** — required for the TryCua Desktop VM and Computer Use.
- **ACP Agent Provider** — `@agentclientprotocol/codex-acp` (downloaded on demand via `npx`)
  or `agy` on your `PATH`. Workflows can also run offline with `provider = "simulate"`.

## Quick start

### 1. Install dependencies

```bash
npm ci
cp .env.sample .env
```

### 2. Start the development server

```bash
# In terminal 1: start Rust backend
npm run dev:backend

# In terminal 2: start frontend Vite dev server (proxies API and WebSockets)
npm run dev
```

Open <http://127.0.0.1:3001> in your browser.

### 3. Production build and run

```bash
npm run build
npm start
```

On first launch, if no admin account exists, an initial `admin` account is created
using credentials configured via `ZC_ADMIN_USER` and `ZC_ADMIN_PASSWORD` (defaults
to `admin` / `admin` in development). Credentials are saved as scrypt hashes in
`.zero-code/users.json`.

## Workflow format

Workflows are declared as TOML documents adhering to `zero-code/workflow@1`.
Below is a compact workflow that exercises the data, loop, parallel, and Agent
runtime. Replace the provider and model IDs with the values shown in
**Settings → Providers**:

```toml
schema = "zero-code/workflow@1"
id = "runtime-example"
name = "Loop, Fan Out, and Review"
enabled = true

[limits]
max_run_minutes = 15
max_loops = 100

[[nodes]]
id = "trigger"
type = "trigger"
connector = "manual"
event = "run.manual"

[[nodes]]
id = "seed"
type = "const"
  [nodes.values]
  items = [1, 2, 3]

[[nodes]]
id = "loop"
type = "loop"
over = "nodes.seed.output.items"
as = "item"
max_iterations = 25
body = ["double"]

[[nodes]]
id = "double"
type = "code"
language = "javascript"
code = "return { doubled: item * 2 };"

[[nodes]]
id = "review"
type = "agent"
provider = "codex"
llm_provider = "boltpixel"
model = "replace-with-a-catalog-model"
prompt = "Review these computed values: {{ nodes.loop.output.results_only }}"

[[nodes]]
id = "fan_out"
type = "parallel"
branches = [["wait_short"], ["summarize"]]
join = "all"

[[nodes]]
id = "wait_short"
type = "wait"
duration = "500ms"

[[nodes]]
id = "summarize"
type = "code"
language = "javascript"
code = "return { count: nodes.double.output ? 1 : 0 };"

[[nodes]]
id = "finish"
type = "end"
  [nodes.output]
  reviewed = "{{ nodes.review.output.text }}"
  branches = "{{ nodes.fan_out.output.completed }}"

[[edges]]
from = "trigger"
to = "seed"

[[edges]]
from = "seed"
to = "loop"

[[edges]]
from = "loop"
to = "review"

[[edges]]
from = "review"
to = "fan_out"

[[edges]]
from = "fan_out"
to = "finish"
```

`loop.body` and every `parallel.branches` entry are explicit ordered arrays of
node IDs. Their execution paths are part of the graph for reachability and cycle
validation. A loop exposes the current item as `{{ item }}` (or the selected `as`
name) and `{{ loop.index }}`; a parallel branch receives an independent snapshot
of the input context.

### Supported Node Types

| Node Type   | Parameters and Key Fields                          | Purpose                                                                                 |
| ----------- | -------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `trigger`   | `connector`, `event`, `with`                       | Workflow trigger (`github`, `linear`, `telegram`, `cron`, `manual`)                     |
| `workspace` | `workspace_id`, `repository`, `base_branch` | Resolve and verify a registered GitHub repository |
| `worktree` | `workspace_from` | Create a fresh isolated branch and working directory |
| `condition` | `expr`                                             | Evaluates boolean condition using JSONata expressions                                   |
| `action`    | `connector`, `action`, `with`                      | Executes action in a connector (`http`, `shell`, `github`, `linear`, `telegram`, `cua`) |
| `llm`       | `provider`, `model`, `prompt`, `system_prompt`, `temperature`, `output_schema` | Calls an app-managed Chat Completions provider with optional structured output |
| `agent`     | `provider`, `llm_provider`, `model`, `workspace_from`, `computer_use` | Runs an ACP engine with an app-managed provider/model and optional worktree/desktop VM |
| `gate`      | `channel`, `prompt`, `timeout`, `on_timeout`       | Pauses execution for human approval in Inbox or via Telegram                            |
| `wait`      | `duration` or `until`                              | Waits for a relative duration or an ISO-8601 timestamp                                  |
| `loop`      | `over`, `as`, `max_iterations`, `body`             | Iterates over an array output from upstream nodes                                       |
| `parallel`  | `branches`, `join`                                 | Executes ordered node paths concurrently with `all` or `any` joins                      |
| `subflow`   | `workflow_id`, `version`, `with`                   | Invokes another workflow as a modular sub-step                                          |
| `code`      | `language`, `code`, `timeout_ms`                   | Runs inline JavaScript or Bash on the backend host with a timeout                       |
| `const`     | `values`                                           | Exposes constant values to downstream nodes                                             |
| `end`       | `status`, `output`                                 | Marks workflow execution termination                                                    |

### GitHub Issue → PR on the canvas (Rust backend)

Choose **Templates → GitHub Issue → Pull Request**. In the Workspace node, select
an existing registered repository; set its base branch and adjust the Check node's
command for that project. The Label Gate defaults to the `agent` label; edit its
JSONata expression to require another label or a more complex label rule. Select
an app-managed model on the Agent node if needed.
Save before using **Test Run**, which executes real actions and is not a dry run.
For manual testing use a payload such as:

```json
{"repository":{"full_name":"owner/repo"},"issue":{"number":123}}
```

The new `workspace` node checks the registered repository root and GitHub origin
against the event repository. It returns `workspace_id`, `cwd`, `repository`, and
`base_branch`. The `worktree` node takes `workspace_from = "workspace"`, fetches
the configured base branch, and creates a fresh `zero-code/…` branch in the app's
data directory. It returns `cwd`, `branch`, `base_commit`, and `base_branch`.
Set `workspace_from = "worktree"` on Agent and Shell nodes to use that directory.
When `workspace_from` is omitted, Agent and Shell nodes use the backend workspace.
A `worktree` node always requires a preceding Workspace reference. Worktrees are
retained for inspection after both successful and failed runs.

The Issue → PR template installs npm dependencies in the fresh worktree before
starting the agent. It includes devDependencies even when the backend runs with
`NODE_ENV=production`, so TypeScript, test runners, and build tools are available.
An installation failure stops the run before spending an agent attempt. Adapt
the preparation and check commands to the selected repository's package manager.

After publishing, a reviewer agent checks the PR diff against the issue and fixes
concrete defects in the implementer's worktree and local branch. It runs only
regression tests that cover the reported behavior or a defect introduced by the
PR. For UI issues, it runs the relevant test case headless. The `fix_check` node
runs the configured project checks before the runner pushes fixes to the PR.
Failed checks return to the reviewer; unresolved findings trigger another
review, with at most three attempts per node. Malformed review output fails the
run.
An existing open issue PR enters this review/fix path directly; closed or merged
PRs are skipped. Fork PRs are rejected for automatic fixes.

Agent `budget.max_minutes` limits each attempt. `budget.max_retries` (0–3,
default 0) allows bounded continuations after a timeout: the previous agent
stops before a new session continues in the same worktree and branch, preserving
partial edits. Cancellation and provider errors are not retried, and the total
workflow time limit still applies. The Issue → PR template allows 45 minutes
per implementation attempt, 35 per review attempt, and one timeout retry each.

`POST /api/runs/:id/retry` resumes a failed run at its failed step, preserving
completed steps, partial edits, and the original worktree and branch. Send `{}`
to keep its model, or both `llm_provider` and `agent_model` to use an available
model for the resumed agent step. Retries acquire the item and PR claims
atomically, use the workflow agent queue, and receive a fresh bounded run budget.
The original error and any model override are recorded in `run_retry_attempts`.
Composite steps require a new run to avoid repeating completed branches.
An auxiliary backend can set `ZC_WORKFLOW_WORKER=1` and a separate `PORT` while
sharing the data directory and database. It does not poll triggers or reset
chat statuses owned by the main backend.

Workflow agent nodes share a FIFO queue with **2 active agents** by default,
across all workflows and backend workers using the same database. Set
`WORKFLOW_MAX_CONCURRENT_AGENTS` to a positive integer and restart the backend
to change the shared limit; the value is persisted in SQLite. Waiting nodes
show their queue position, support cancellation, and begin their agent time
budget only after admission. Tickets are released after agent shutdown or
reclaimed after a crashed worker. Chat agents do not enter this queue.
During an upgrade, runs already owned by an older worker finish before new
agents are admitted, so installing the limit does not interrupt their edits.

Each run creates its own local branch, worktree, fetch refs, and agent provider
configuration. Before and after agent/shell steps, the backend verifies the
worktree root, owning run, exact local branch, Git directory, origin, and starting
commit ancestry. A database claim excludes other active runs of the same PR,
including across workflow definitions and backend processes; different PRs can
run concurrently. Updates require the expected PR head and a fast-forward
ancestor check plus an atomic SHA lease. A changed remote head, wrong checkout,
or retargeted/closed PR stops the update instead of overwriting another change.
The runner verifies the remote head again before reporting success. These
checks tolerate a temporarily stale GitHub PR API after a push: confirmation
waits up to 30 seconds for the API head to catch up, provided the actual remote
branch still matches the local commit. Real remote or checkout changes fail
immediately, and the confirmed output contains the refreshed SHA. These
checks protect workflow routing; full-access agents still share the host OS.
Workflow steps using the shared CUA desktop take turns, while other PR work
continues concurrently, so two workflow agents cannot drive the same browser
and pointer at once.

The Rust GitHub actions implemented for this flow are `issue.get` (reads the full
issue and checks existing PR markers), `pull_request.get` (pins and verifies the
current PR head), `git/publish` (commits and pushes the managed worktree branch),
and `pull_request.create` (creates a draft PR in the template).
GitHub polling and actions use the backend user's saved GitHub CLI
login (`gh auth login`); `gh` must be on the backend's PATH. No additional token
entry is needed. Set `GITHUB_TOKEN` or `GH_TOKEN` to override that login.
The account needs access to the target repository. Configure Git push
authentication and author identity separately.
`GITHUB_API_URL` defaults to `https://api.github.com` and can point to a
local fixture for testing. Git credentials and API credentials are separate.
The `git/publish` action commits changes in the referenced managed worktree and
pushes without rewriting history. No changes, Git errors, and API failures fail
the initial publish; a review fix may explicitly allow an unchanged checkout.

The template uses a repository/issue item key with `concurrency = "skip"` to
reject overlapping runs, including paused runs. PR bodies contain an issue marker
so repeat runs review existing open PRs and skip closed or merged PRs. Failed
checks return to the agent with their output, with at most three attempts per
node. Test progress and step
outputs can be reopened after a page reload. Template imports receive unique IDs.

The backend polls configured GitHub issue triggers every 60 seconds by default
(`ZC_POLL_INTERVAL_SECS`). Set Trigger repository to `owner/repo`. The first poll
records a starting cursor; only subsequent events start runs. To process an
already labeled issue, use a manual run/API call or remove and reapply the label
after the first poll. A live GitHub webhook receiver is a separate integration.
The Rust backend implements Code, Loop, Parallel, and Subflow execution. It fails
unsupported connector actions instead of returning a fake success.

### Run Monitor

`/monitor` is the operational view of the engine: one live table of runs plus a
per-run debug pane. It exists because a run is a sequence of nodes, and "did it
fail" is rarely enough — the monitor answers *which* node, with *what* input, for
*how long*.

- **Live feed**: `GET /api/monitor/stream` pushes a full snapshot every second
  (`ZC_MONITOR_TICK_MS`, default 1000). The page falls back to polling
  `GET /api/monitor` if the stream cannot be opened, so a proxy that buffers SSE
  degrades rather than breaks.
- **Table**: status, workflow + version, run id, item key, live duration, a step
  strip showing the traversal (green done, pulsing amber running, rose failed),
  and one-line progress such as `Running Long step · 2.0s` or
  `Waiting for approval at Duyệt deploy`.
- **Detail pane**: metrics, pending approval cards with working Approve/Reject,
  trigger payload, and a step timeline where every step opens its `input`
  context and `output` JSON. Runs are fetched at the definition they executed
  (`workflow_version`), so renaming or editing a node later does not rewrite
  history.
- **On the canvas**: a Run rail beside the graph highlights the node execution is
  sitting on (amber halo while running, violet on a gate, rose on failure, `×N`
  when a loop revisits a node) and centres the canvas on a clicked step.

Each snapshot costs three queries regardless of row count (runs, all step points
in one `IN (...)`, status counts), so a 100-run table is still one round-trip.

### Built-in Connectors

- **HTTP** (`http`): `request` (URL, HTTP method, headers, request body).
- **Shell** (`shell`): `exec` (command, working directory, environment, timeout).
- **GitHub** (`github`): `create_issue`, `create_pr`, `add_comment`.
- **Linear** (`linear`): `create_issue`, `update_issue`.
- **Telegram** (`telegram`): `send_message`, interactive gate approval callback queries.
- **TryCua Desktop** (`cua`): `desktop.screenshot`, `desktop.click`, `desktop.type_text`, `desktop.exec`.

## TryCua Desktop VM & Computer Use

Zero Code integrates TryCua to give agents isolated Linux desktop
environments (`zero-code-computer` and `zero-code-computer-2`) running XFCE and
`cua-driver` in separate Docker or Podman containers.

1. **Container Lifecycle**: Controlled directly via `/api/cua/*` endpoints or the
   Desktop UI panel (Pull, Start, Stop, Restart, Remove). Select **Desktop 2**
   in that panel to start or view the second container. The APIs default to
   Desktop 1; use `?desktop=secondary` for status/frame or `"desktop": "secondary"`
   in action/exec request bodies.
2. **Agent Computer Use**: When an agent node defines `computer_use = "container"`,
   the engine launches the `zero-code-cua-mcp` wrapper and attaches it to the ACP session
   as the `trycua-desktop` MCP server. The agent gains tools to inspect the desktop,
   move the mouse, type text, and take screenshots in the container. Zero Code
   assigns the first ready, unreserved desktop and keeps it for that workflow
   step or live Codex chat session. Workflows wait if all running desktops are
   reserved. Chat can still open without CUA when both are reserved; close a live
   session and reconnect to request a free desktop.
3. **Interactive noVNC Viewer**: The `/chat` workspace and canvas drawer embed a
   native `@novnc/novnc` RFB canvas component (`CuaVncViewer`) connecting to websockify
   on port `6081` (`ZC_CUA_VIEWER_PORT`) for Desktop 1. Desktop 2 uses
   `ZC_CUA_SECONDARY_VIEWER_PORT` (normally `6082`) through the authenticated
   `/ws/cua/secondary` route. The viewer supports remote clipboard synchronization,
   canvas scaling, Ctrl+Alt+Del signaling, and automatic reconnection.
4. **Rich Bubble Images**: Markdown image references emitted by agents (e.g.
   `[screenshot.png](path/to/screenshot.png)`) are resolved by `/api/workspaces/:id/raw`
   and rendered as inline thumbnails with interactive lightbox expansion.

## Chat Workspace & Developer Tools

- **Workspace Registry**: Each workspace is a local directory tracked in
  `.zero-code/workspaces.json`. The chat header allows switching, adding, or removing
  workspaces on the fly.
- **Isolated Sessions**: Chat sessions are stored per workspace in `chat-store.ts`.
  Switching between workspaces preserves ongoing conversations and background turns.
- **Integrated Monaco Editor**: Browse files with the lazy-loaded Monaco editor; all
  file reads are constrained strictly within the registered workspace boundary.
- **Git Diff View**: Review staged and unstaged file modifications with side-by-side
  diff rendering.
- **PTY Terminal**: Connect to a real interactive shell session powered by `/ws/terminal`.
  The backend assigns the workspace path as the shell's working directory.

## Configuration Reference

All configuration is handled through environment variables:

| Variable                      | Default                                       | Purpose                                                       |
| ----------------------------- | --------------------------------------------- | ------------------------------------------------------------- |
| `PORT`                        | `3030`                                        | HTTP and WebSocket server port for Rust backend               |
| `HOST`                        | `127.0.0.1`                                   | Server listen address                                         |
| `BACKEND_PORT`                | `3030`                                        | Port targeted by Vite proxy in development mode               |
| `WORKFLOW_DB_PATH`            | `./workflows.db`                              | SQLite database path for workflows and runs                   |
| `WORKFLOW_DIR`                | `process.cwd()`                               | Working directory for CLI SQLite database lookups             |
| `WORKSPACES_FILE`             | `./.zero-code/workspaces.json`                | Workspace registry JSON file path                             |
| `ZC_WORKSPACE_ROOT`           | unset                                         | Default root directory for creating or resolving workspaces   |
| `WORKFLOW_ACP_CODEX_CMD`      | `npx -y @agentclientprotocol/codex-acp@2.5.0` | Command to launch the Codex ACP adapter                       |
| `WORKFLOW_ACP_AGY_CMD`        | `agy acp`                                     | Command to launch the AGY ACP adapter (replaces the command line) |
| `AGY_ACP_ARGS`                | unset                                         | Extra `agy acp` flags, e.g. `--sandbox` or `--disable-telemetry` |
| `AGY_ACP_SKIP_PERMISSIONS`    | `1`                                           | `0` stops passing `--dangerously-skip-permissions` (AGY asks again) |
| `ZC_MAX_AGENT_SESSIONS`       | unset (unlimited)                             | Optional per-server cap on concurrent live agent conversations |
| `AGY_*`, `ANTIGRAVITY_*`      | unset                                         | Owned by `agy`; zero-code sets none and strips them from the adapter |
| `INITIAL_AGENT_MODE`          | `agent-full-access`                           | Default permission preset for ACP agent sessions              |
| `WORKFLOW_AGENT_AUTO_APPROVE` | `1`                                           | Headless workflow steps answer permission requests with Allow; `0` denies them |
| `WORKFLOW_AGENT_SIMULATE`     | unset                                         | Set to `1` to mock agent responses deterministically offline  |
| `WORKFLOW_MAX_CONCURRENT_AGENTS` | `2` (persisted)                            | Shared workflow agent limit; excess nodes queue; chat excluded |
| `ZC_CUA_VIEWER_PORT`          | `6081`                                        | Host port mapped to the TryCua websockify noVNC server        |
| `ZC_CUA_VIEWER_BASE_URL`      | unset                                         | External URL for noVNC viewer when deployed behind proxy      |
| `ZC_CUA_VIEWER_WS_PATH`       | `cua-vnc/websockify`                          | WebSocket path for noVNC websockify traffic                   |
| `OPENAI_API_KEY`              | unset                                         | Optional credential reference configured in Providers  |
| `GITHUB_TOKEN`                | saved `gh auth login`                         | Optional GitHub token override (`GH_TOKEN` also supported)    |
| `LINEAR_API_KEY`              | unset                                         | Linear API key for issue management                           |
| `TELEGRAM_BOT_TOKEN`          | unset                                         | Telegram bot token for notifications and gate callbacks       |
| `TELEGRAM_CHAT_ID`            | unset                                         | Default chat ID for Telegram notifications                    |
| `ZC_ADMIN_USER`               | `admin`                                       | Username for default admin account on first start             |
| `ZC_ADMIN_PASSWORD`           | `admin` (dev mode only)                       | Initial password for seeded admin account                     |
| `ZC_AUTH_SECRET`              | generated `.zero-code/auth-secret`            | HMAC key for signing session authentication cookies           |
| `ZC_COOKIE_SECURE`            | `1`                                           | Set to `0` when serving plain HTTP on loopback                |
| `ZC_DATA_DIR`                 | `./.zero-code`                                | Directory storing secrets, users, and session artifacts       |
| `ZC_USERS_FILE`               | `$ZC_DATA_DIR/users.json`                     | JSON file storing user credentials and scrypt password hashes |

### Shared LLM providers

Open **Providers** (`/settings/providers`) to add an OpenAI-compatible endpoint,
set its API key (or an environment variable reference), and sync its model list.
Choose one default provider. New chats can select a provider independently of
Codex or AGY; each conversation retains that provider when reopened.

For an existing custom Codex setup, **Import from local Codex** reads the backend
host's `$CODEX_HOME/config.toml` (default `~/.codex/config.toml`), reuses its
`env_key`, and syncs its catalog. The referenced variable must be available to
the backend. Personal Codex and AGY configuration files are never modified.
For BoltPixel, use `https://llm.boltpixel.com/v1`; catalog discovery tries
`/v1/model-catalog`, then `/v1/models` on 404. An explicit catalog URL overrides
this discovery. Both rich `models` catalogs and standard OpenAI `data` lists
are accepted.

The registry lives in `$ZC_DATA_DIR/providers.json` (default `.zero-code/`),
with owner-only file permissions on Unix. API responses omit stored keys;
blank keys preserve the existing secret, and **Clear saved API key** removes it.
Keys are passed to child processes through environment variables. Engine files
live under `$ZC_DATA_DIR/provider-runtime/<provider-id>/`:

- Codex gets an app-owned `CODEX_HOME`, a local model catalog, and Responses API
  configuration. Web search is disabled because compatible providers need not
  implement OpenAI-hosted tools. App-owned Codex sessions stay separate from
  personal Codex sessions. Older conversations continue using their native engine configuration.
- AGY is deliberately left alone: zero-code writes no `admin_settings.json`,
  sets no `AGY_LLM_GATEWAY_*` variables, strips `AGY_*`/`ANTIGRAVITY_*` from the
  adapter's environment, and never rewrites the model ids it reports. The chat picker lists exactly what `agy` answers in `session/new`,
  and the app only carries your selection back through
  `session/set_config_option`. Configure AGY's credentials, gateway and model
  metadata the same way you would for the `agy` CLI (see
  [Antigravity (AGY)](#antigravity-agy-provider)).
- Workflow LLM nodes call `/chat/completions` directly with the same credentials.
  Failures and truncated/invalid JSON output fail the step instead of generating
  a placeholder response. The default completion budget is capped at 8,192 tokens.

LLM nodes use `provider = "default"` (or a registry provider ID) and may omit
`model` to use the provider default. Agent nodes keep `provider = "codex"` or
`"agy"` for the engine, and accept `llm_provider` and `model` for LLM selection.
The workflow properties panel exposes these choices. Existing LLM nodes with
legacy provider names such as `openai` must select a configured registry entry
or **App default**. The CLI reads the same registry; point it at the same
`ZC_DATA_DIR` when running outside the app checkout.

When no app provider is configured, ACP engines keep their existing native
configuration. Direct LLM steps require an app provider. Provider changes apply
to newly launched engine processes; running sessions keep their connection.
The environment-only AGY setup below remains available for deployments that
prefer native engine configuration.

The Rust backend shares one ACP engine process across chats using the same
engine, launch command and provider configuration. Each chat has its own ACP
session, model, permissions, transcript and cancel requests. New sessions reuse
the initialized engine; closing one chat releases only that session. A provider
or catalog change selects a new engine for new chats while existing chats finish
on their current engine. A process failure affects its sessions; reopening a
saved chat launches a replacement and reloads its history.

There is no default conversation limit. Operators of constrained hosts can set
`ZC_MAX_AGENT_SESSIONS` to a positive integer to reject additional starts after
that many live agent conversations; leave it unset or set it to `0` for
unlimited sessions.

Detached sessions are released after `ZC_IDLE_GRACE_SECS` (default 180 seconds;
running turns get ten times that grace). Once its last session is released, an
engine stays warm for another grace period, then the idle sweep stops it.
Server shutdown stops all owned engines. Chat sessions share initialized engines;
workflow agent steps use a short-lived SDK connection for each step. All ACP
traffic uses the same `agent-client-protocol` transport.

### ACP Agent Permissions

ACP agent sessions default to `agent-full-access` mode to ensure uninterrupted
execution during automated tasks. You can adjust permissions in the chat settings
or via `INITIAL_AGENT_MODE`:

- `read-only`: Disallows file writes and network modifications without explicit approval.
- `workspace-write`: Allows modifications inside the active workspace directory only.
- `agent`: Delegates tool execution validation to the model guardian reviewer.
- `agent-full-access`: Fully autonomous execution without confirmation prompts.

### Antigravity (AGY) Provider

Zero Code supports Antigravity (`agy`) as an ACP provider alongside Codex. When
an agent node defines `provider = "agy"` (or `agy` is selected in `/chat`), the
server launches exactly the registration Antigravity documents for ACP clients —
`agy` with the single argument `acp`, in the workspace directory — and talks ACP
over stdio. Codex defaults to `agent-full-access`; AGY keeps its own preset,
because its permission rules and preset live in Antigravity's settings.
`WORKFLOW_ACP_AGY_CMD` replaces the command line entirely, and `AGY_ACP_ARGS`
appends extra flags (for example `--sandbox`).

AGY runs in **full-permission mode** by default: the adapter is started with
`--dangerously-skip-permissions`, Antigravity's documented way to skip prompts
entirely, so tool calls and edits never pause for approval (the chat settings
pill shows "Full permission"). Antigravity's docs ask for a sandbox or a
disposable environment when that flag is used; on your own machine that is the
same trade-off you make with the CLI's Turbo preset, and AGY's own
`toolPermission: "always-proceed"` in `settings.json` has the same effect.

Set `AGY_ACP_SKIP_PERMISSIONS=0` to opt out: AGY then follows its own permission
preset, requests reach the UI, and a turn pauses until you answer — exactly like
the CLI. Headless workflow steps have no UI to answer with, so they approve every
permission request themselves (`WORKFLOW_AGENT_AUTO_APPROVE=0` restores
deny-by-default, and a step that needs approval then fails with the agent's own
error).

`initialize` identifies the client honestly (`zero-code-rust`) and sends an
empty capability set to AGY. The JetBrains Air session-index capability is a
`codex-acp` extension and is only declared to Codex. Antigravity scopes some
model availability to specific editor clients, and claiming to be one of them
would be impersonation — the picker simply lists what AGY offers this client.

For AGY, zero-code is only the UI: it starts the adapter, renders the models
and settings `agy` reports, forwards your picks, shows the transcript, and
stores the conversation. It does not inject prompts, system instructions,
admin-settings files or gateway overrides, and it removes every `AGY_*` /
`ANTIGRAVITY_*` variable from the adapter's environment, so a backend started
from a shell that exported them still runs the same AGY the CLI would. Everything AGY needs (login,
gateway, model metadata) must therefore be configured for the `agy` CLI
itself, exactly as described below.

#### Model ids per engine

Every engine owns its own catalogue, and the picker shows exactly that list.
AGY answers `session/new` with its available models (for example
`gemini-3.8-flash`) plus a `thought_level` option, and both values are sent back
verbatim through `session/set_config_option`. Codex receives the app
catalogue's ids verbatim as well when an app-owned provider is configured.
Nothing folds one engine's id into another's.

#### 1. Environment Variables (AGY's own)

Set these in the environment that runs `agy` (for example in the backend
service's `.env`). zero-code never sets or overrides them:

```bash
# Command to run AGY ACP adapter (must be on PATH)
WORKFLOW_ACP_AGY_CMD="agy acp"

# Custom LLM Gateway configuration
AGY_LLM_GATEWAY_URL="http://127.0.0.1:18877"
AGY_LLM_GATEWAY_WIRE_PROTOCOL="openai"
AGY_LLM_GATEWAY_API_KEY="sk-..."
AGY_LLM_GATEWAY_MODELS="deepseek-v4.1-flash,gpt-6.1-sol,gpt-6-astra,gpt-6.1-terra,gpt-6-luna,claude-sonnet-5-5-medium,claude-sonnet-5-5-high,claude-opus-5-5-medium,claude-opus-5-5-high,gemini-3.8-flash-medium,gemini-3.8-flash-high,gemini-3.1-flash-image,step-5-preview-free,minimax-m3.1-flash-free"
AGY_LLM_GATEWAY_TIER_PRO="deepseek-v4.1-flash"
AGY_LLM_GATEWAY_TIER_FLASH="deepseek-v4.1-flash"
AGY_LLM_GATEWAY_TIER_FLASH_LITE="deepseek-v4.1-flash"
```

#### 2. Model Metadata Configuration (`admin_settings.json`)

`agy` resolves models through a tiered priority system:
- **Tier 1 (Admin Settings)**: Defined in `admin_settings.json` under `models.list[]`.
- **Tier 3 (Gateway / Environment)**: Derived from `AGY_LLM_GATEWAY_MODELS`.

> [!IMPORTANT]
> If custom models are only provided via `AGY_LLM_GATEWAY_MODELS` (Tier 3), `agy` lacks context window and output token metadata. For unrecognized model families, it falls back to **32,768 tokens** max context and **4,096 tokens** max output. When workspace files, system instructions, and chat history exceed 32k tokens, the remaining message capacity drops below zero, causing:
> `⚠ agent executor error: generating and executing: serializing trajectory: maxMessageTokens must be positive, got 0`.
>
> To avoid this, declare your custom models in `admin_settings.json` (Tier 1) with their exact context window (`maxTokens`) and safe output limits (`maxOutputTokens`).

**Configuration File Location:**
- **Linux**: `/etc/antigravity/admin_settings.json`
- **macOS**: `~/Library/Application Support/Antigravity/admin_settings.json`
- **Windows**: `%PROGRAMDATA%\Antigravity\admin_settings.json`

`agy` reads that fixed path; `ANTIGRAVITY_ADMIN_SETTINGS_PATH` is not
consulted by 1.5.x. Declare every model your provider serves here with explicit
limits, otherwise AGY falls back to its 32k context / 4k output defaults. The
model picker only ever shows the models AGY reports, so a model missing from
this file simply never appears there.

**Example `admin_settings.json`:**

```json
{
  "models": {
    "list": [
      {
        "modelId": "deepseek-v4.1-flash",
        "displayName": "DeepSeek V4.1 Flash 1017",
        "maxTokens": 1000000,
        "maxOutputTokens": 128000,
        "supportsThinking": true,
        "supportsImages": true
      },
      {
        "modelId": "gpt-6.1-sol",
        "displayName": "GPT-6.1-Sol",
        "maxTokens": 500000,
        "maxOutputTokens": 128000,
        "supportsThinking": true,
        "supportsImages": true
      },
      {
        "modelId": "gpt-6-astra",
        "displayName": "GPT-6-Astra",
        "maxTokens": 272000,
        "maxOutputTokens": 128000,
        "supportsThinking": true,
        "supportsImages": true
      },
      {
        "modelId": "gpt-6.1-terra",
        "displayName": "GPT-6.1 Terra",
        "maxTokens": 500000,
        "maxOutputTokens": 128000,
        "supportsThinking": true,
        "supportsImages": true
      },
      {
        "modelId": "gpt-6-luna",
        "displayName": "GPT-6-Luna",
        "maxTokens": 272000,
        "maxOutputTokens": 128000,
        "supportsThinking": true,
        "supportsImages": true
      },
      {
        "modelId": "claude-sonnet-5-5-medium",
        "displayName": "Claude Sonnet 5.5 (Medium)",
        "maxTokens": 1048576,
        "maxOutputTokens": 128000,
        "supportsThinking": false,
        "supportsImages": true
      },
      {
        "modelId": "gemini-3.8-flash-high",
        "displayName": "Gemini 3.8 Flash (High)",
        "maxTokens": 1048576,
        "maxOutputTokens": 65536,
        "supportsThinking": false,
        "supportsImages": true
      },
      {
        "modelId": "gemini-3.1-flash-image",
        "displayName": "Gemini 3.1 Flash Image",
        "maxTokens": 32768,
        "maxOutputTokens": 8192,
        "supportsThinking": false,
        "supportsImages": true
      },
      {
        "modelId": "step-5-preview-free",
        "displayName": "Step 5 Preview Free",
        "maxTokens": 1000000,
        "maxOutputTokens": 65536,
        "supportsThinking": true,
        "supportsImages": true
      },
      {
        "modelId": "minimax-m3.1-flash-free",
        "displayName": "MiniMax M3.1 Flash Free",
        "maxTokens": 1000000,
        "maxOutputTokens": 128000,
        "supportsThinking": true,
        "supportsImages": true
      }
    ],
    "defaultModelId": "deepseek-v4.1-flash",
    "tiers": {
      "pro": ["deepseek-v4.1-flash"],
      "flash": ["deepseek-v4.1-flash"],
      "flashLite": ["deepseek-v4.1-flash"]
    }
  }
}
```

#### Field Specifications

| Field | Type | Description |
| :--- | :--- | :--- |
| `modelId` | string | Exact model identifier sent in ACP requests (matching gateway model ID). |
| `displayName` | string | Label displayed in the model selection dropdown in the UI. |
| `maxTokens` | integer | Total context window capacity (e.g. `1000000`, `1048576`, `500000`). |
| `maxOutputTokens` | integer | Maximum completion tokens. Ensure `maxTokens - maxOutputTokens > 0` leaves sufficient room for messages and tools. |
| `supportsThinking` | boolean | Enables the reasoning/thinking effort slider in the chat controls. |
| `supportsImages` | boolean | Enables multimodal image and screenshot attachment support. |
| `tiers` | object | Model tier assignments. Each tier (`pro`, `flash`, `flashLite`) accepts a list of model IDs: `["<model-id>"]`. |

### Access Control & Authentication

Access to the web interface, REST endpoints, and WebSocket bridges is protected
by session authentication cookies (`HttpOnly`, `SameSite=Lax`, signed with HMAC-SHA256).
Passwords are securely hashed using scrypt. IP-based rate limiting is applied to
login attempts.

Manage users via the CLI:

```bash
npm run auth -- <username> <password>
```

## API Reference

### HTTP workflows

To call a workflow from another app, choose **HTTP Request** on the Trigger,
then enable **HTTP Response** on the End node of each response branch. The
JSON request body is available as `trigger.data`. For a chat workflow, use
`{{ trigger.data.message }}` in the LLM prompt, set the LLM node ID to
`answer`, and set the End response body to
`{"reply":"{{ nodes.answer.output.text }}"}`.

The [plan advisor example](examples/http-plan-advisor.toml) accepts
`{"message":"We are two people on a $12 budget.","seats":2,"budget_usd":12}`
at `/hooks/http/plan-advisor`. It uses the catalog to return the plan, price,
and seat limit separately from the LLM's text. Set your OpenAI-compatible
provider as the default and sync its model catalog. The example uses
`gpt-6-luna`; if your provider publishes a different model, update the LLM node
before saving.

Save and enable the workflow, then select the Trigger and click **Create token**.
Copy the token to the calling backend's secret store. It is shown once; Zero
Code stores its hash. **Rotate token** and **Revoke token** immediately disable
the old token, including access to runs started with it.

```sh
curl -sS -X POST 'https://zero-code.example/hooks/http/tu-van?wait=20' \
  -H "Authorization: Bearer $WORKFLOW_TOKEN" \
  -H 'Content-Type: application/json' \
  --data '{"message":"Which plan should I choose?"}'
```

- `wait` is 0–30 seconds (default 30). `wait=0` starts a run and returns `202`
  immediately. A run that is still running when the wait expires, or is
  waiting for approval, also returns `202` with `run_id`, `status`, and a
  `result_url`. Poll that URL with `GET` and the same bearer token, honoring
  `Retry-After`. Polling never starts another run.
- A finished run returns the End node's JSON, HTTP status, and configured
  headers on either request. End defaults to `200` for workflow success and
  `500` for workflow failure. The supported custom statuses are `200–299`
  (except `202`) and `400–599`; `204` and `205` have no body. Custom headers
  are limited to `Content-Language`, `Retry-After`, and `X-Workflow-*`
  (except the server's `X-Workflow-Run-Id`). Header values can use templates.
- The bearer token grants access only to this workflow's HTTP trigger and to
  results for runs created with this token. The editor and existing `/api`
  routes continue to require the Zero Code login session. Keep the token off
  the browser, use HTTPS, and treat request payloads as untrusted input.

### REST Endpoints

| Method   | Path                                | Description                                             |
| -------- | ----------------------------------- | ------------------------------------------------------- |
| `GET`    | `/api/workflows`                    | List all workflows and metadata                         |
| `POST`   | `/api/workflows`                    | Create or import a new workflow document                |
| `GET`    | `/api/workflows/:id`                | Fetch workflow TOML and execution history               |
| `PUT`    | `/api/workflows/:id`                | Update workflow document (creates a new version)        |
| `DELETE` | `/api/workflows/:id`                | Delete a workflow and associated records                |
| `POST`   | `/api/workflows/:id/run`            | Trigger an immediate execution run                      |
| `GET`    | `/api/workflows/:id/versions`       | List historical versions of a workflow                  |
| `POST`   | `/api/workflows/:id/rollback`       | Roll back to a previous version number                  |
| `GET`    | `/api/runs`                         | List recent workflow runs with status and timings       |
| `GET`    | `/api/runs/:id`                     | Fetch detailed step execution results for a run         |
| `POST`   | `/api/runs/:id/cancel`              | Cancel an active workflow run                           |
| `GET`    | `/api/monitor`                      | Run-monitor snapshot: runs, step points, KPI totals     |
| `GET`    | `/api/monitor/stream`               | Same snapshot pushed as SSE (`snapshot` event per tick) |
| `GET`    | `/api/monitor/runs/:id`             | Run detail: steps, gates, edges, executed definition    |
| `GET`    | `/api/gates`                        | List pending human-in-the-loop approval gates           |
| `POST`   | `/api/gates/:id/resolve`            | Resolve a pending gate (`approved: true/false`)         |
| `GET`    | `/api/workspaces`                   | List registered chat workspaces                         |
| `POST`   | `/api/workspaces`                   | Register a new workspace path                           |
| `PATCH`  | `/api/workspaces/:id`               | Update workspace label                                  |
| `DELETE` | `/api/workspaces/:id`               | Unregister a workspace from the registry                |
| `GET`    | `/api/workspaces/:id/tree`          | Fetch directory tree within workspace                   |
| `GET`    | `/api/workspaces/:id/file?path=...` | Read text file content for Monaco preview               |
| `GET`    | `/api/workspaces/:id/raw?path=...`  | Stream raw binary/image file for chat bubble preview    |
| `GET`    | `/api/workspaces/:id/git`           | Get git branch and status information                   |
| `GET`    | `/api/workspaces/:id/diff`          | Fetch git diff representation                           |
| `GET`    | `/api/fs/dirs`                      | Browse local directories for workspace selection        |
| `GET`    | `/api/agent/config`                 | Introspect available ACP models and settings            |
| `GET`    | `/api/agent/sessions`               | List stored conversations for a workspace (SQLite)      |
| `GET`    | `/api/chat/conversations/:id`       | Conversation row: model, thinking level, status         |
| `GET`    | `/api/chat/conversations/:id/messages` | Stored transcript for one conversation               |
| `GET`    | `/api/cua/status`                   | Get TryCua Desktop VM status and viewer connection info |
| `POST`   | `/api/cua/action`                   | Container actions: `pull`, `start`, `stop`, `restart`   |
| `GET`    | `/api/cua/frame`                    | Fetch single JPEG screenshot frame                      |
| `POST`   | `/api/cua/exec`                     | Execute command inside TryCua Desktop VM                |
| `POST`   | `/hooks/:connector[/:workflowId]`   | Inbound webhook trigger endpoint                        |

### WebSockets

- `/ws/agent` — Bidirectional JSON-RPC stream for ACP agent sessions, providing prompt
  dispatch, token streaming, cancellation, and tool approval handling.
- `/ws/terminal` — Bidirectional raw PTY terminal stream for interactive command-line access.

## Scripts Reference

| Script                  | Description                                              |
| ----------------------- | -------------------------------------------------------- |
| `npm run dev`           | Start Vite frontend dev server (proxies to Rust backend) |
| `npm run dev:backend`   | Start Rust backend in development mode                   |
| `npm run build`         | Build production SPA client and Rust release binary      |
| `npm run build:client`  | Build production client SPA assets into `build/`         |
| `npm run build:backend` | Compile optimized Rust backend binary (`backend/`)       |
| `npm start`             | Launch compiled Rust backend server in release mode      |
| `npm run auth`          | Manage user passwords in `.zero-code/users.json`         |
| `npm run typecheck`     | Typecheck with React Router typegen and TypeScript       |
| `npm run lint`          | Run ESLint, Prettier, and TypeScript verifications       |
| `npm run lint:fix`      | Automatically format and fix lint issues                 |
| `npm run wf -- <cmd>`   | Execute CLI workflow engine commands                     |

## CLI Usage

The workflow engine includes a standalone CLI (`bin/wf.mjs`):

```bash
# List all workflows in the store
npm run wf -- list

# Validate a TOML workflow document
npm run wf -- validate ./path/to/workflow.toml

# Import or export workflows
npm run wf -- import ./path/to/workflow.toml
npm run wf -- export <workflow-id> ./backup.toml

# Trigger a run with JSON input
npm run wf -- run <workflow-id> '{"issue": {"number": 101}}'

# Inspect version history and roll back
npm run wf -- versions <workflow-id>
npm run wf -- rollback <workflow-id> <version-number>
```

## Deployment

### Production Server

```bash
npm run build
npm start
```

The compiled binary serves static assets from `build/client/`, registers REST endpoints,
and attaches `/ws/agent` and `/ws/terminal` WebSockets.

### Automated Deployment

The included `scripts/deploy.sh` script automates zero-downtime updates on a target host:

```bash
./scripts/deploy.sh
```

The script pulls latest changes from `origin/main`, reinstalls npm packages, rebuilds
the client and Rust backend, and restarts the systemd service unit.

### Reverse Proxy Configuration (Nginx)

When deploying behind Nginx or another reverse proxy, ensure WebSocket upgrade headers
and extended read timeouts are configured:

```nginx
server {
    listen 80;
    server_name zero-code.example.com;

    location / {
        proxy_pass http://127.0.0.1:3030;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_read_timeout 86400s;
        proxy_send_timeout 86400s;
    }
}
```

When using TryCua noVNC desktop streaming behind a domain proxy, set `ZC_CUA_VIEWER_BASE_URL`
to your public URL (e.g. `https://zero-code.example.com`) and route the websockify port
`6081` accordingly.

## Contributing

Contributions are welcome. Before submitting pull requests, please ensure:

1. Code passes formatting and static checks: `npm run lint`.
2. Client builds cleanly without errors: `npm run build`.
3. Verify backend compilation with `cargo check --manifest-path backend/Cargo.toml`.
4. Write clear, concise commit messages following conventional commit standards (`feat:`, `fix:`, `docs:`, `refactor:`).

## License

[MIT](LICENSE)
