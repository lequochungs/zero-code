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

- **Visual workflow canvas** — drag-and-drop editor supporting 13 node types:
  triggers, conditions, actions, LLM invocations, ACP coding agents, human approval
  gates, delays, loops, parallel branches, subflows, sandboxed JavaScript, constants,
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
Below is an example workflow that triages a GitHub issue using an ACP agent,
captures verification on the desktop VM, and waits for human approval before
opening a pull request:

```toml
schema = "zero-code/workflow@1"
id = "issue-triage-and-fix"
name = "Triage, Fix, and Verify with Agent"
enabled = true

[item]
key = "github:{{ trigger.data.issue.number }}"
concurrency = "skip"

[limits]
max_run_minutes = 45
max_loops = 3

[[nodes]]
id = "trigger"
type = "trigger"
connector = "github"
event = "issues.opened"
  [nodes.ui]
  x = 100
  y = 160

[[nodes]]
id = "fix_issue"
type = "agent"
provider = "codex"
worktree = true
computer_use = "container"
prompt = """
Investigate and fix issue #{{ trigger.data.issue.number }}: {{ trigger.data.issue.title }}
Description:
{{ trigger.data.issue.body }}
Verify the fix by running tests and checking UI output in the desktop environment.
"""
  [nodes.ui]
  x = 400
  y = 160

[[nodes]]
id = "approve"
type = "gate"
prompt = "Approve pull request for issue #{{ trigger.data.issue.number }}?"
timeout_hours = 24
  [nodes.ui]
  x = 700
  y = 160

[[nodes]]
id = "create_pr"
type = "action"
connector = "github"
action = "create_pr"
  [nodes.with]
  title = "Fix: {{ trigger.data.issue.title }}"
  head = "{{ nodes.fix_issue.output.branch }}"
  base = "main"
  body = "Closes #{{ trigger.data.issue.number }}\n\nImplemented and verified by ACP agent."
  [nodes.ui]
  x = 1000
  y = 160

[[nodes]]
id = "finish"
type = "end"
message = "Workflow completed successfully."
  [nodes.ui]
  x = 1300
  y = 160

[[edges]]
from = "trigger"
to = "fix_issue"

[[edges]]
from = "fix_issue"
to = "approve"

[[edges]]
from = "approve"
to = "create_pr"
when = "nodes.approve.output.approved = true"

[[edges]]
from = "create_pr"
to = "finish"
```

### Supported Node Types

| Node Type   | Parameters and Key Fields                          | Purpose                                                                                 |
| ----------- | -------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `trigger`   | `connector`, `event`, `with`                       | Workflow trigger (`github`, `linear`, `telegram`, `cron`, `manual`)                     |
| `condition` | `expr`                                             | Evaluates boolean condition using JSONata expressions                                   |
| `action`    | `connector`, `action`, `with`                      | Executes action in a connector (`http`, `shell`, `github`, `linear`, `telegram`, `cua`) |
| `llm`       | `prompt`, `model`, `system_prompt`, `json_schema`  | Queries an LLM with optional structured JSON schema extraction                          |
| `agent`     | `provider`, `prompt`, `worktree`, `computer_use`   | Runs an ACP coding agent with optional git worktree and desktop VM                      |
| `gate`      | `prompt`, `timeout_hours`, `approvers`, `telegram` | Pauses execution for human approval in Inbox or via Telegram                            |
| `wait`      | `seconds`                                          | Pauses execution for a specified duration                                               |
| `loop`      | `over`, `as`, `max_iterations`, `body`             | Iterates over an array output from upstream nodes                                       |
| `parallel`  | `branches`                                         | Executes multiple branches concurrently                                                 |
| `subflow`   | `workflow_id`, `version`, `inputs`                 | Invokes another workflow as a modular sub-step                                          |
| `code`      | `language`, `script`, `timeout_ms`                 | Executes sandboxed JavaScript with timeouts                                             |
| `const`     | `values`                                           | Exposes constant values to downstream nodes                                             |
| `end`       | `output`, `message`                                | Marks workflow execution termination                                                    |

### Built-in Connectors

- **HTTP** (`http`): `request` (URL, HTTP method, headers, request body).
- **Shell** (`shell`): `exec` (command, working directory, environment, timeout).
- **GitHub** (`github`): `create_issue`, `create_pr`, `add_comment`.
- **Linear** (`linear`): `create_issue`, `update_issue`.
- **Telegram** (`telegram`): `send_message`, interactive gate approval callback queries.
- **TryCua Desktop** (`cua`): `desktop.screenshot`, `desktop.click`, `desktop.type_text`, `desktop.exec`.

## TryCua Desktop VM & Computer Use

Zero Code integrates TryCua to give agents a complete, isolated Linux desktop
environment (`zero-code-computer`) running XFCE and `cua-driver` inside a Docker or
Podman container:

1. **Container Lifecycle**: Controlled directly via `/api/cua/*` endpoints or the
   Desktop UI panel (Pull, Start, Stop, Restart, Remove).
2. **Agent Computer Use**: When an agent node defines `computer_use = "container"`,
   the engine launches the `zero-code-cua-mcp` wrapper and attaches it to the ACP session
   as the `trycua-desktop` MCP server. The agent gains tools to inspect the desktop,
   move the mouse, type text, take screenshots, and run shell commands in the container.
3. **Interactive noVNC Viewer**: The `/chat` workspace and canvas drawer embed a
   native `@novnc/novnc` RFB canvas component (`CuaVncViewer`) connecting to websockify
   on port `6081` (`ZC_CUA_VIEWER_PORT`). It supports remote clipboard synchronization,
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
| `WORKFLOW_ACP_AGY_CMD`        | `agy acp`                                     | Command to launch the AGY ACP adapter                         |
| `AGY_LLM_GATEWAY_URL`         | unset                                         | Custom LLM Gateway URL for AGY (e.g. `http://127.0.0.1:18877`) |
| `AGY_LLM_GATEWAY_WIRE_PROTOCOL` | unset                                       | Wire protocol for AGY gateway (e.g. `openai`)                 |
| `AGY_LLM_GATEWAY_API_KEY`     | unset                                         | API key for AGY gateway authorization                         |
| `AGY_LLM_GATEWAY_MODELS`      | unset                                         | Comma-separated model IDs advertised by AGY gateway           |
| `AGY_LLM_GATEWAY_TIER_PRO`    | unset                                         | Pro tier model ID fallback for AGY                            |
| `AGY_LLM_GATEWAY_TIER_FLASH`  | unset                                         | Flash tier model ID fallback for AGY                          |
| `AGY_LLM_GATEWAY_TIER_FLASH_LITE` | unset                                     | Flash-Lite tier model ID fallback for AGY                     |
| `INITIAL_AGENT_MODE`          | `agent-full-access`                           | Default permission preset for ACP agent sessions              |
| `WORKFLOW_AGENT_AUTO_APPROVE` | unset                                         | Set to `1` to auto-approve tool permissions in headless runs  |
| `WORKFLOW_AGENT_SIMULATE`     | unset                                         | Set to `1` to mock agent responses deterministically offline  |
| `ZC_CUA_VIEWER_PORT`          | `6081`                                        | Host port mapped to the TryCua websockify noVNC server        |
| `ZC_CUA_VIEWER_BASE_URL`      | unset                                         | External URL for noVNC viewer when deployed behind proxy      |
| `ZC_CUA_VIEWER_WS_PATH`       | `cua-vnc/websockify`                          | WebSocket path for noVNC websockify traffic                   |
| `OPENAI_API_KEY`              | unset                                         | API key for OpenAI LLM nodes (`PAWS_API_KEY` also supported)  |
| `GITHUB_TOKEN`                | unset                                         | GitHub personal access token (`GH_TOKEN` also supported)      |
| `LINEAR_API_KEY`              | unset                                         | Linear API key for issue management                           |
| `TELEGRAM_BOT_TOKEN`          | unset                                         | Telegram bot token for notifications and gate callbacks       |
| `TELEGRAM_CHAT_ID`            | unset                                         | Default chat ID for Telegram notifications                    |
| `ZC_ADMIN_USER`               | `admin`                                       | Username for default admin account on first start             |
| `ZC_ADMIN_PASSWORD`           | `admin` (dev mode only)                       | Initial password for seeded admin account                     |
| `ZC_AUTH_SECRET`              | generated `.zero-code/auth-secret`            | HMAC key for signing session authentication cookies           |
| `ZC_COOKIE_SECURE`            | `1`                                           | Set to `0` when serving plain HTTP on loopback                |
| `ZC_DATA_DIR`                 | `./.zero-code`                                | Directory storing secrets, users, and session artifacts       |
| `ZC_USERS_FILE`               | `$ZC_DATA_DIR/users.json`                     | JSON file storing user credentials and scrypt password hashes |

### ACP Agent Permissions

ACP agent sessions default to `agent-full-access` mode to ensure uninterrupted
execution during automated tasks. You can adjust permissions in the chat settings
or via `INITIAL_AGENT_MODE`:

- `read-only`: Disallows file writes and network modifications without explicit approval.
- `workspace-write`: Allows modifications inside the active workspace directory only.
- `agent`: Delegates tool execution validation to the model guardian reviewer.
- `agent-full-access`: Fully autonomous execution without confirmation prompts.

### Antigravity (AGY) Provider & Custom Model Gateway

Zero Code supports Antigravity (`agy`) as an ACP provider alongside Codex. When an agent node defines `provider = "agy"` (or `agy` is selected in `/chat`), the server launches `agy acp` over stdio (`WORKFLOW_ACP_AGY_CMD`).

#### 1. Environment Variables (`.env`)

Configure the connection to your custom LLM gateway:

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
- **macOS**: `/Library/Application Support/Antigravity/admin_settings.json`
- **Windows**: `%PROGRAMDATA%\Antigravity\admin_settings.json`
- *(Or override the path via `ANTIGRAVITY_ADMIN_SETTINGS_PATH`)*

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
