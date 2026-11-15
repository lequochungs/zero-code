# Zero Code

Zero Code is a self-hosted workflow builder for developer work. You design the
automation on a React Flow canvas, the canvas edits a readable TOML document, a
local Node.js runner executes it, and agent nodes can hand work to a real
coding agent over the [Agent Client Protocol](https://agentclientprotocol.com)
(ACP) — Codex or AGY — without leaving the app.

[MIT licensed](LICENSE).

## Features

- **Visual editor** — drag-and-drop canvas for triggers, conditions, actions,
  LLM calls, agent steps, human gates, loops, subflows, code and end nodes.
- **TOML is the source of truth** — every workflow serialises to a readable
  `zero-code/workflow@1` document that can be edited, diffed and versioned
  outside the UI.
- **Version history** — every save is a version in SQLite; roll back from the
  editor or the CLI.
- **Local runner** — manual, cron and webhook triggers; per-workflow
  concurrency keys, run limits and gates.
- **Connectors** — HTTP, shell, GitHub, Linear and Telegram, plus an in-app
  inbox for approvals.
- **Agent nodes over ACP** — the runner spawns an adapter over stdio, streams
  `session/update` events, and can run an agent per workflow step or
  interactively from the Agent Console.
- **Chat workspace** — `/chat` pairs an agent conversation with a file tree,
  Monaco preview, git diff viewer and a real terminal, for several folders at
  once.
- **Browser tab** — renders the snapshots an agent captured while browsing.

## Architecture

```text
┌──────────────── Browser (React Router SPA) ────────────────┐
│  canvas editor · chat workspace · inbox · browser tab       │
└───────┬──────────────────────────────┬─────────────────────┘
        │ REST /api/*, /hooks/*        │ WebSockets
        ▼                              ▼
┌──────────────────── Node.js server (dev) ──────────────────┐
│  workflow-engine-api Vite plugin                            │
│  ├─ WorkflowStore      SQLite (node:sqlite)                 │
│  ├─ WorkflowExecutor   TOML → steps → connectors            │
│  ├─ WorkspaceRegistry  folders exposed to /chat             │
│  ├─ /ws/agent          ACP session ⇄ Agent Console          │
│  └─ /ws/terminal       pty per workspace                    │
└───────────────┬────────────────────────────────────────────┘
                │ stdio (NDJSON JSON-RPC)
                ▼
   @agentclientprotocol/codex-acp  ·  agy acp
```

The runner surface is a single handler (`createWorkflowHandler`) plus the
workspace handler, mounted by `vite.config.ts` while the dev server runs. The
browser build is a static SPA (`ssr: false`).

### Project layout

| Path                                  | Contents                                                     |
| ------------------------------------- | ------------------------------------------------------------ |
| `src/routes/`                         | App routes: canvas, workflows list, inbox, chat, browser tab |
| `src/components/features/workflow/`   | Canvas, node inspector, Agent Console                        |
| `src/components/features/agent-chat/` | Chat UI, session settings, sidebar                           |
| `src/workflow/core/`                  | TOML schema (zod), parser, stringifier, node registry        |
| `src/workflow/runner/`                | HTTP surface, executor, SQLite store, connectors             |
| `src/workflow/runner/acp/`            | ACP client, provider presets, WebSocket bridge               |
| `src/workflow/runner/terminal/`       | pty transport used by the terminal tab                       |
| `src/stores/`                         | Zustand stores (chat sessions, workspace panel)              |
| `bin/wf.mjs`                          | CLI entry point for the workflow engine                      |

## Requirements

- **Node.js 24+** — the store uses the built-in `node:sqlite` module.
- **npm 11+** — the repository pins `npm@11.17.0` in `package.json`.
- **Python 3** — only for the terminal tab, which hosts a pty through a small
  `pty.fork` shim instead of a native addon.
- **An ACP provider** — agent nodes and the Agent Console need either
  `codex-acp` (installed on demand with `npx`) or `agy` on `PATH`. Both are
  optional: everything else works without them.

## Quick start

```bash
npm ci
cp .env.sample .env   # optional
npm run dev
```

Open <http://127.0.0.1:3001>. The dev server mounts the app, the workflow API
(`/api/workflows`, `/api/runs`, `/api/gates`, `/hooks/*`), the workspace API
(`/api/workspaces`), and the WebSockets (`/ws/agent`, `/ws/terminal`).

The first request lands on `/login`. Without `ZC_ADMIN_USER` and
`ZC_ADMIN_PASSWORD`, the dev server creates `admin` / `admin` and stores only
the scrypt hash in `.zero-code/users.json`.

State lives in two places by default:

| What                             | Where                          | Override           |
| -------------------------------- | ------------------------------ | ------------------ |
| Workflows, versions, runs, gates | `./workflows.db`               | `WORKFLOW_DB_PATH` |
| Folders listed in `/chat`        | `./.zero-code/workspaces.json` | `WORKSPACES_FILE`  |

The server's own checkout is registered as a workspace on first run.

## Using the app

### Workflows

Create a workflow from a template or from scratch, drag nodes onto the canvas,
and connect them. The inspector edits the selected node; the TOML panel shows
the document that will be stored. Saving writes a new version, and older
versions can be restored from the history menu.

Triggers are `manual`, `cron` and `webhook`
(`/hooks/<connector>[/<workflow-id>]`). The runner executes runs on demand, so
a cron schedule stored on a trigger needs an external scheduler to fire it.
Workflows can pin a concurrency policy per item key (`skip`, `queue`,
`cancel_previous`) and set `max_run_minutes` / `max_loops`.

### Agents

Agent nodes run through ACP. Pick a provider (`codex` or `agy`) and a workspace
mode (`worktree` or `current`), then describe the task. The prompt is rendered
with the usual `{{ ... }}` templates, so a node can reference the trigger
payload or another node's output.

The **Agent Console** in the canvas drives an interactive session over
`/ws/agent`: start, follow-up prompts, cancel, and permission replies. The
settings pill next to the chat header picks the model, reasoning effort and
permission preset (`read-only`, `workspace-write`, `auto review`, `full
access`).

### Chat workspace

`/chat` is an agent conversation plus a panel for the selected folder: file
tree with a Monaco preview, expandable git diffs, and a terminal tab. Each
workspace keeps its own conversation, including a running turn, when you switch
away. File access is read-only and every path is resolved inside the workspace;
escapes are rejected.

### Inbox

Gate nodes pause a run until someone approves or rejects it. The Inbox lists
pending gates, and Telegram gates can be answered from the chat with buttons.

## Workflow format

Workflows are TOML documents with a `schema`, a stable `id`, and lists of
`nodes` and `edges`. This one triages a GitHub issue with an agent and pauses
for approval before anything is published:

```toml
schema = "zero-code/workflow@1"
id = "triage-issue"
name = "Triage a new GitHub issue"
enabled = true

[[nodes]]
id = "trigger"
type = "trigger"
connector = "github"
event = "issues.opened"
  [nodes.ui]
  x = 80
  y = 160

[[nodes]]
id = "triage"
type = "agent"
provider = "codex"
workspace = "worktree"
prompt = """Triage issue #{{ trigger.data.issue.number }}: {{ trigger.data.issue.title }}
Read the repository, try to reproduce the report, and write a short diagnosis."""
  [nodes.ui]
  x = 380
  y = 160

[[nodes]]
id = "approve"
type = "gate"
channel = "inbox"
prompt = "Post this diagnosis to the issue?"
timeout = "24h"
on_timeout = "reject"
  [nodes.ui]
  x = 680
  y = 160

[[nodes]]
id = "done"
type = "end"
status = "success"
  [nodes.ui]
  x = 980
  y = 160

[[edges]]
from = "trigger"
to = "triage"

[[edges]]
from = "triage"
to = "approve"

[[edges]]
from = "approve"
to = "done"
```

Validate a file before importing it:

```bash
npm run wf -- validate path/to/workflow.toml
```

### Node types

| Type        | Purpose                                                          |
| ----------- | ---------------------------------------------------------------- |
| `trigger`   | Entry point bound to a connector event                           |
| `condition` | Branch on an expression                                          |
| `action`    | Call a connector action (HTTP, shell, GitHub, Linear, Telegram)  |
| `llm`       | Prompt an OpenAI-compatible chat model                           |
| `agent`     | Run a coding agent over ACP, in a worktree or the current folder |
| `gate`      | Pause for human approval in the inbox or Telegram                |
| `wait`      | Delay or wait until a timestamp                                  |
| `loop`      | Iterate an array from another node                               |
| `parallel`  | Fan out branches and join with `all` or `any`                    |
| `subflow`   | Run another workflow version                                     |
| `code`      | Inline JavaScript with a timeout                                 |
| `const`     | Literal values for the rest of the graph                         |
| `end`       | Finish with a status and optional output                         |

## Configuration

All configuration is environment based. The sample file documents the common
ones; everything is optional.

| Variable                      | Default                                       | Purpose                                                 |
| ----------------------------- | --------------------------------------------- | ------------------------------------------------------- |
| `PORT`                        | `3001`                                        | Dev server port                                         |
| `WORKFLOW_DB_PATH`            | `./workflows.db`                              | SQLite store                                            |
| `WORKFLOW_DIR`                | `process.cwd()`                               | Directory the CLI looks in for `workflows.db`           |
| `WORKSPACES_FILE`             | `./.zero-code/workspaces.json`                | Chat workspace registry                                 |
| `WORKFLOW_ACP_CODEX_CMD`      | `npx -y @agentclientprotocol/codex-acp@2.5.0` | Adapter command                                         |
| `WORKFLOW_ACP_AGY_CMD`        | `agy acp`                                     | Adapter command                                         |
| `INITIAL_AGENT_MODE`          | `agent-full-access`                           | Preset for new ACP sessions                             |
| `WORKFLOW_AGENT_AUTO_APPROVE` | unset                                         | `1` lets headless workflow runs accept tool permissions |
| `WORKFLOW_AGENT_SIMULATE`     | unset                                         | `1` makes agent nodes deterministic and offline         |
| `OPENAI_API_KEY`              | unset                                         | Credential for `llm` nodes (also `PAWS_API_KEY`)        |
| `GITHUB_TOKEN`                | unset                                         | GitHub connector (`GH_TOKEN` also works)                |
| `LINEAR_API_KEY`              | unset                                         | Linear connector                                        |
| `TELEGRAM_BOT_TOKEN`          | unset                                         | Telegram connector                                      |
| `TELEGRAM_CHAT_ID`            | unset                                         | Default Telegram chat                                   |
| `ZC_ADMIN_USER`               | `admin`                                       | Account seeded on the first boot                        |
| `ZC_ADMIN_PASSWORD`           | `admin` in dev only                           | Password for that first account                         |
| `ZC_AUTH_SECRET`              | generated `.zero-code/auth-secret`            | HMAC key for session cookies                            |
| `ZC_COOKIE_SECURE`            | `1`                                           | Set `0` only when serving plain HTTP                    |
| `ZC_DATA_DIR`                 | `./.zero-code`                                | Directory holding users, secret and workspaces          |
| `ZC_USERS_FILE`               | `$ZC_DATA_DIR/users.json`                     | Password hash file                                      |

### Permissions

Agent sessions start in Codex's `agent-full-access` preset so approvals never
depend on a remote reviewer. That means an agent can read and write outside the
workspace until you change it. Use the permissions pill in the chat settings (or
set `INITIAL_AGENT_MODE`) to switch to:

- `read-only` — ask before edits or network access;
- `workspace-write` — edit the workspace, ask for anything outside it;
- `agent` — ask the model to auto-review potentially unsafe actions;
- `agent-full-access` — unrestricted, no prompts.

### Access control

The UI, the REST API and both WebSockets require a signed-in user. Passwords
are stored as scrypt hashes in `.zero-code/users.json` (mode `600`) and the
session is a signed, `HttpOnly`, `SameSite=Lax` cookie valid for seven days.
Login attempts are rate limited per IP.

Rotate or add accounts on the host:

```bash
npm run auth -- admin 'new-password'
```

Delete `.zero-code/users.json` and restart to re-seed from
`ZC_ADMIN_USER` / `ZC_ADMIN_PASSWORD`. Webhook paths (`/hooks/*`) are behind the
same guard, so an external caller has to send the session cookie too.

## Scripts

| Script                | Description                                             |
| --------------------- | ------------------------------------------------------- |
| `npm run dev`         | App, workflow API and WebSockets with hot reload        |
| `npm run build`       | Production SPA build into `build/`                      |
| `npm start`           | Serve `build/` plus API, WebSockets and the login guard |
| `npm run auth`        | Set a password in `.zero-code/users.json`               |
| `npm run typecheck`   | React Router typegen + `tsc`                            |
| `npm run lint`        | Typegen, `tsc`, ESLint and Prettier check               |
| `npm run lint:fix`    | Autofix lint and formatting                             |
| `npm run wf -- <cmd>` | Workflow CLI                                            |

## CLI

`bin/wf.mjs` exposes the engine without the app:

```bash
npm run wf -- list
npm run wf -- get <id>
npm run wf -- validate my-workflow.toml
npm run wf -- import my-workflow.toml
npm run wf -- export <id> my-workflow.toml
npm run wf -- run <id> '{"key":"value"}'
npm run wf -- versions <id>
npm run wf -- rollback <id> <version>
```

The CLI reads `WORKFLOW_DIR` (default: the current directory) for `workflows.db`.
Running `./bin/wf.mjs` directly requires Node's type-transform flag, because the
runner sources use TypeScript parameter properties:

```bash
node --experimental-transform-types ./bin/wf.mjs list
```

## Deployment

`npm run build && npm start` is the production shape: `server/index.ts` serves
`build/`, mounts the workflow and workspace handlers, attaches both
WebSockets and enforces the session cookie. Put nginx in front and keep the
service on `127.0.0.1`; `proxy_set_header Upgrade`/`Connection` are required for
the agent console and terminal tabs, and long `proxy_read_timeout` values keep
an idle session alive.

`scripts/deploy.sh` pulls `main`, reinstalls, rebuilds and restarts the
`zero-code` systemd unit on the host that owns the checkout.

## Known limitations

- ACP providers are external: install/authenticate Codex or AGY before using
  agent nodes. The production host has to authenticate as the service user.
- There is no automated test suite yet. Verify engine changes with
  `npm run wf -- validate` and a `provider = "simulate"` run.

## Contributing

Issues and pull requests are welcome.

1. Fork the repository and create a branch (`codex/<topic>` is the convention
   used here).
2. Keep changes focused and match the surrounding style.
3. Run `npm run lint` and `npm run build` before opening a pull request.
4. Write commit messages in the imperative mood, with a short prefix
   (`feat:`, `fix:`, `docs:`, `refactor:`); use `git commit -F <file>` for
   multi-line messages.

The dev server binds `127.0.0.1` on purpose. Do not publish it, the webhook
routes or the agent WebSocket to an untrusted network.

## License

[MIT](LICENSE)
