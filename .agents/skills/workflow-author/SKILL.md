---
name: workflow-author
description: Use when authoring, modifying, reviewing or validating zero-code workflows in TOML format for ACP agents (Codex, AGY, Claude Code).
---

# Workflow Authoring Skill for Zero-Code Engine

This skill guides agents in authoring, editing, and validating declarative workflows formatted as TOML for the zero-code workflow engine.

## 1. Principles

- **Agent Sparsity:** Only use `type = "agent"` nodes when reasoning, coding, writing or analyzing is required. For data manipulation, routing, or conditions, always use lightweight `condition`, `action`, or `gate` nodes.
- **Flat Graph Structure:** Every workflow TOML must define `[[nodes]]` and `[[edges]]` with clear IDs and coordinates `[nodes.ui] x, y`.
- **Expressions:** All `expr` and `when` conditions use standard JSONata syntax. Interpolation in strings uses `{{ jsonata_expression }}`.

## 2. Supported Node Types

| Node Type   | Key Fields                                                                              | Description                                                                                                                             |
| ----------- | --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `trigger`   | `connector`, `event`, `with`                                                            | Workflow entry point (`github`, `linear`, `telegram`, `webhook`, `cron`, `manual`)                                                      |
| `condition` | `expr`                                                                                  | Evaluates a boolean JSONata expression                                                                                                  |
| `action`    | `connector`, `action`, `with`                                                           | Performs an external action via connector (`http`, `shell`, `github`, `linear`, `telegram`, `cua`)                                      |
| `llm`       | `provider`, `model`, `prompt`, `system_prompt`, `temperature`, `output_schema`          | Direct Chat Completions call through an app-managed provider                                                                            |
| `agent`     | `provider`, `llm_provider`, `model`, `workspace_from`, `prompt`, `computer_use`, `budget` | Invokes ACP engine `codex` or `agy` with an app-managed model connection                                                               |
| `gate`      | `channel`, `prompt`, `timeout`, `on_timeout`                                            | Pauses run for human-in-the-loop approval (inbox and Telegram buttons)                                                                  |
| `wait`      | `duration` or `until`                                                                   | Waits for a relative duration (`500ms`, `10s`, `5m`, `1h`, `2d`) or an ISO-8601 timestamp                                               |
| `loop`      | `over`, `as`, `max_iterations`, `body`                                                  | Iterates over an array expression and executes an ordered node path                                                                     |
| `parallel`  | `branches`, `join`                                                                      | Executes ordered node paths concurrently and joins with `all` or `any`                                                                  |
| `subflow`   | `workflow_id`, `version`, `with`                                                        | Starts a child run using rendered payload fields                                                                                        |
| `code`      | `language`, `code`, `timeout_ms`                                                        | Runs inline JavaScript or Bash on the backend host with a timeout; this is not an OS sandbox                                             |
| `const`     | `values`                                                                                | Defines constant key-value pairs accessible to downstream nodes                                                                         |
| `end`       | `output`, `message`                                                                     | Workflow completion node                                                                                                                |

## 3. Validation Rules

Before saving or importing a workflow, ensure:

1. Exactly one `trigger` node.
2. Unique node IDs across all `nodes`.
3. Valid edges: `from` and `to` nodes must exist. No self-loops.
4. If loops/cycles exist, `[limits.max_loops]` must be explicitly defined.
5. All nodes must be reachable from the trigger.
6. All JSONata expressions and `{{ ... }}` tags have valid syntax.
7. `loop.body` is a non-empty array of node IDs. `parallel.branches` contains at
   least two non-empty arrays of node IDs. Path nodes count toward reachability.
8. `wait` defines exactly one useful time source: `duration` or `until`.
9. `subflow.with` is the child trigger payload. Use `version = "latest"` or a
   positive immutable version number.
10. Connectors, events, and actions match registered connectors:
   - `http`: `request` (url, method, headers, body)
   - `shell`: `exec` (command, cwd, env, timeout_ms)
   - `git`: `publish` (message)
   - `github`: `issue.get`, `issue.create`, `issue.comment`, `label.add`,
     `pull_request.create`, `pull_request.review`, `pull_request.merge`
   - `linear`: `issue.create`, `issue.update_state`, `issue.comment`
   - `telegram`: `message.send`, `message.send_approval`
   - `cua`: `desktop.screenshot`, `desktop.click`, `desktop.type_text`, `desktop.exec`

### Agent Engine, Provider, and Model

An Agent node has two independent choices:

```toml
provider = "codex"          # ACP engine: codex or agy
llm_provider = "boltpixel"  # app registry provider ID
model = "gpt-6.1-sol"       # model ID from that provider's catalog
```

Omit `llm_provider` and `model` to use the app default provider/model. Use the
real IDs shown in Settings; the values above illustrate the shape. `provider =
"simulate"` remains available for deterministic offline runs.

### Computer Use in Agent Nodes

Setting `computer_use = "container"` on an agent node automatically attaches the `trycua-desktop` MCP server inside the TryCua Desktop VM container. The agent can take screenshots, click coordinates, enter keystrokes, and run commands on the isolated desktop.

## 4. Example Specification

```toml
schema = "zero-code/workflow@1"
id = "issue-to-pr"
name = "GitHub Issue -> ACP Codex PR"
enabled = true

[item]
key = "github:{{ trigger.data.issue.number }}"
concurrency = "skip"

[limits]
max_run_minutes = 60
max_loops = 3

[[nodes]]
id = "trigger"
type = "trigger"
connector = "github"
event = "issues.opened"
  [nodes.ui]
  x = 100
  y = 50

[[nodes]]
id = "workspace"
type = "workspace"
workspace_id = "replace-with-registered-workspace-id"
repository = "{{ trigger.data.repository.full_name }}"
base_branch = "main"
  [nodes.ui]
  x = 380
  y = 50

[[nodes]]
id = "worktree"
type = "worktree"
workspace_from = "workspace"
  [nodes.ui]
  x = 660
  y = 50

[[nodes]]
id = "read_issue"
type = "action"
connector = "github"
action = "issue.get"
  [nodes.with]
  repo = "{{ nodes.workspace.output.repository }}"
  issue_number = "{{ trigger.data.issue.number }}"
  [nodes.ui]
  x = 940
  y = 50

[[nodes]]
id = "is_bug"
type = "condition"
expr = "'bug' in trigger.data.issue.labels.name"
  [nodes.ui]
  x = 1220
  y = 50

[[nodes]]
id = "agent_fix"
type = "agent"
provider = "codex"
llm_provider = "boltpixel"
model = "gpt-6.1-sol"
workspace_from = "worktree"
prompt = """
Fix the bug described in issue #{{ trigger.data.issue.number }}: {{ trigger.data.issue.title }}
Description:
{{ trigger.data.issue.body }}
"""
  [nodes.budget]
  max_minutes = 20
  [nodes.ui]
  x = 1500
  y = 50

[[nodes]]
id = "publish"
type = "action"
connector = "git"
action = "publish"
workspace_from = "worktree"
  [nodes.with]
  message = "Fix issue #{{ trigger.data.issue.number }}"
  [nodes.ui]
  x = 1780
  y = 50

[[nodes]]
id = "open_pr"
type = "action"
connector = "github"
action = "pull_request.create"
  [nodes.with]
  repo = "{{ nodes.workspace.output.repository }}"
  head = "{{ nodes.worktree.output.branch }}"
  base = "{{ nodes.workspace.output.base_branch }}"
  title = "Fix: {{ trigger.data.issue.title }}"
  body = "Closes #{{ trigger.data.issue.number }}\n\nAuto-generated by ACP Codex Agent"
  marker = "{{ nodes.read_issue.output.marker }}"
  [nodes.ui]
  x = 2060
  y = 50

[[edges]]
from = "trigger"
to = "workspace"

[[edges]]
from = "workspace"
to = "worktree"

[[edges]]
from = "worktree"
to = "read_issue"

[[edges]]
from = "read_issue"
to = "is_bug"

[[edges]]
from = "is_bug"
to = "agent_fix"
when = "true"

[[edges]]
from = "agent_fix"
to = "publish"

[[edges]]
from = "publish"
to = "open_pr"
```

## 5. CLI Verification

You can validate and test workflows using the CLI:

- `wf validate <path/to/workflow.toml>`
- `wf import <path/to/workflow.toml>`
- `wf run <id> '{"issue":{"number":42,"title":"Fix crash"}}'`
