# Repository Notes

## General

- This repository is the Zero Code workflow builder (React/TypeScript).
- Sources live in `src/`; the workflow engine is `src/workflow/` (core TOML
  model, SQLite store, runner) and the canvas UI is
  `src/components/features/workflow/`.

## Verification commands

- `npm run lint` (React Router typegen + `tsc` + ESLint + Prettier)
- `npm run build`

There is no test suite in this repository, so those two commands are the gate
before committing.

## Workflow engine notes

- Workflows are stored as TOML (`zero-code/workflow@1`) with version history in
  SQLite (`node:sqlite`, Node 24+).
- The dev server mounts the runner API via the `workflow-engine-api` Vite
  plugin; keep `createWorkflowHandler` as the single route surface.
- Agent nodes run through ACP: the runner spawns the provider adapter over stdio
  (`@agentclientprotocol/codex-acp@2.5.0` by default) and streams
  `session/update` events. The Agent Console in the canvas opens a WebSocket at
  `/ws/agent` (start, follow-up prompt, cancel, permission replies).
- ACP sessions start in Codex's `agent-full-access` mode
  (`INITIAL_AGENT_MODE`): the adapter's default "Auto review" resolves every
  escalation with the guardian reviewer, which needs structured output that
  third-party Responses bridges reject, so approvals (including writes outside
  the workspace and MCP tool calls) failed without ever reaching the UI. The
  permissions pill in the chat settings switches a session to read-only,
  workspace-write, auto review, or full access.
- `WORKFLOW_AGENT_SIMULATE=1` (or `provider = "simulate"` on an agent node)
  keeps a workflow run deterministic and offline.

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
  (`info`, `tree`, `files`, `file`, `git`, `diff`) in
  `src/workflow/runner/workspace.ts`, plus `GET/POST/PATCH/DELETE
/api/workspaces`. Every relative path is resolved against that workspace;
  escapes are rejected and only text files are returned.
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
