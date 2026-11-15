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
| `llm`       | `prompt`, `model`, `system_prompt`, `json_schema`, `extract`                            | Direct LLM call with optional JSON schema extraction                                                                                    |
| `agent`     | `provider`, `prompt`, `model`, `reasoning_effort`, `worktree`, `computer_use`, `budget` | Invokes ACP agent (`codex`, `agy`, `simulate`) with optional worktree isolation and desktop VM computer use (`"none"` or `"container"`) |
| `gate`      | `prompt`, `timeout_hours`, `approvers`, `telegram_chat_id`                              | Pauses run for human-in-the-loop approval (inbox and Telegram buttons)                                                                  |
| `wait`      | `seconds`                                                                               | Pauses execution for a configured number of seconds                                                                                     |
| `loop`      | `over`, `as`, `max_iterations`                                                          | Iterates over an array expression                                                                                                       |
| `parallel`  | `branches`                                                                              | Executes multiple parallel branches concurrently                                                                                        |
| `subflow`   | `workflow_id`, `version`, `inputs`                                                      | Triggers a reusable sub-workflow                                                                                                        |
| `code`      | `language`, `script`, `timeout_ms`                                                      | Runs inline JavaScript within the execution sandbox                                                                                     |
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
7. Connectors, events, and actions match registered connectors:
   - `http`: `request` (url, method, headers, body)
   - `shell`: `exec` (command, cwd, env, timeout_ms)
   - `github`: `create_issue`, `create_pr`, `add_comment`
   - `linear`: `create_issue`, `update_issue`
   - `telegram`: `send_message`
   - `cua`: `desktop.screenshot`, `desktop.click`, `desktop.type_text`, `desktop.exec`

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
id = "is_bug"
type = "condition"
expr = "'bug' in trigger.data.issue.labels.name"
  [nodes.ui]
  x = 100
  y = 150

[[nodes]]
id = "agent_fix"
type = "agent"
provider = "codex"
workspace = "worktree"
prompt = """
Fix the bug described in issue #{{ trigger.data.issue.number }}: {{ trigger.data.issue.title }}
Description:
{{ trigger.data.issue.body }}
"""
  [nodes.budget]
  max_minutes = 20
  [nodes.ui]
  x = 100
  y = 280

[[nodes]]
id = "open_pr"
type = "action"
connector = "github"
action = "pull_request.create"
  [nodes.with]
  repo = "{{ trigger.data.repository.full_name }}"
  head = "{{ nodes.agent_fix.output.branch }}"
  base = "main"
  title = "Fix: {{ trigger.data.issue.title }}"
  body = "Closes #{{ trigger.data.issue.number }}\n\nAuto-generated by ACP Codex Agent"
  [nodes.ui]
  x = 100
  y = 420

[[edges]]
from = "trigger"
to = "is_bug"

[[edges]]
from = "is_bug"
to = "agent_fix"
when = "true"

[[edges]]
from = "agent_fix"
to = "open_pr"
when = "nodes.agent_fix.output.status = 'done'"
```

## 5. CLI Verification

You can validate and test workflows using the CLI:

- `wf validate <path/to/workflow.toml>`
- `wf import <path/to/workflow.toml>`
- `wf run <id> '{"issue":{"number":42,"title":"Fix crash"}}'`
