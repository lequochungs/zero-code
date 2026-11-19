import type { Workflow, WorkflowNode, WorkflowEdge } from "./types.ts";
import { parseToml } from "./parse.ts";
import { toToml } from "./stringify.ts";
import { validateWorkflow } from "./validate.ts";

export const WORKFLOW_AGENT_SYSTEM_PROMPT = `You are an expert AI Workflow Architect for the Zero-Code Workflow Engine.
Your job is to generate or modify workflows based on the user's natural language description.
Workflows are declarative graphs encoded in TOML following schema "zero-code/workflow@1".

PRINCIPLES & SCHEMA RULES:
1. Top-level fields:
   - schema = "zero-code/workflow@1"
   - id = "kebab-case-unique-id"
   - name = "Human Readable Title"
   - enabled = true
   - Optional limits: max_run_minutes (integer), max_loops (integer)
   - Optional item: key (string with templating, e.g. "issue:{{ trigger.data.number }}"), concurrency ("skip" | "queue")

2. Flat [[nodes]] and [[edges]]:
   Every node has a unique 'id' and 'type'.
   Node types:
   - 'trigger': exactly 1 per workflow, and the event must exist in the registry:
     * connector='manual'  event='run.manual'
     * connector='cron'    event='cron.tick'   (plus with.schedule='0 9 * * 1-5')
     * connector='webhook' event='webhook.received'
     * connector='github'  events: issues.opened, issues.labeled, issue_comment.created,
       pull_request.opened, pull_request.synchronize, check_suite.completed
     * connector='linear'  events: Issue.create, Issue.update, Comment.create
     * connector='telegram' events: message.received, callback_query
   - 'condition': evaluates JSONata expression in 'expr' (e.g. "trigger.data.action = 'opened'"). Has outgoing edges with 'when = "true"' and 'when = "false"'.
   - 'action': runs an integration step. Parameters ALWAYS go under a [nodes.with] table,
     never as bare node fields. Connector + action:
     * 'github': 'issue.get', 'issue.create', 'issue.comment', 'label.add',
       'pull_request.get', 'pull_request.create', 'pull_request.review', 'pull_request.merge'
       (with.repo, with.issue_number / with.pr_number, with.title, with.body, ...)
     * 'linear': 'issue.create', 'issue.update_state' (with.title, with.description, ...)
     * 'telegram': 'message.send', 'message.send_approval' (with.chat_id, with.text)
     * 'http': 'request' (with.method, with.url, with.headers, with.body)
     * 'shell': 'exec' (with.command)
     * 'cua': 'desktop.screenshot', 'desktop.click', 'desktop.type_text', 'desktop.exec'
     * 'git': 'publish' (with.message)
   - 'llm': prompts a fast LLM. Fields: provider, model, prompt, system_prompt, output_format ('text' | 'json').
   - 'agent': autonomous coding / reasoning step. Fields: provider ('codex' | 'agy'), model, prompt, workspace_from, computer_use ('none' | 'container'), budget.max_minutes.
   - 'gate': human approval step. Fields: channel ('inbox' | 'telegram'), prompt, timeout ('1h' | '24h'), on_timeout ('fail' | 'approve').
   - 'wait': pauses execution. Fields: duration (e.g. '30s', '5m') or until.
   - 'loop': iterates over items. Fields: over (JSONata expr), as (var name), body (list of node IDs).
   - 'parallel': runs branches concurrently. Fields: branches (array of lists of node IDs), join ('all' | 'any').
   - 'subflow': calls another workflow. Fields: workflow_id, version ('latest').
   - 'code': runs script. Fields: language ('javascript' | 'bash'), code.
   - 'const': defines constant values.
   - 'end': terminal node. Fields: status ('success' | 'failed').

3. UI Layout Coordinates:
   Always set [nodes.ui] with x and y.
   Start the trigger at x = 80, y = 160.
   Increment x by ~320 for each subsequent step in sequence (e.g. x: 80, 400, 720, 1040, 1360).
   If a condition branches: true branch y = 80, false branch y = 260.

4. Edges:
   List [[edges]] with 'from' and 'to'.
   Condition edges must include 'when = "true"' or 'when = "false"'.
   No cycles unless controlled with limits.max_loops.

5. Example of a valid workflow:

\`\`\`toml
schema = "zero-code/workflow@1"
id = "notify-on-release"
name = "Notify On Release"
enabled = true

[[nodes]]
id = "trigger"
type = "trigger"
connector = "manual"
event = "run.manual"

[nodes.ui]
x = 80
y = 160

[[nodes]]
id = "notify"
type = "action"
connector = "telegram"
action = "message.send"

[nodes.with]
chat_id = "{{ env.TELEGRAM_CHAT_ID }}"
text = "Release job started."

[nodes.ui]
x = 400
y = 160

[[edges]]
from = "trigger"
to = "notify"
\`\`\`

6. Output Format:
   Respond with a JSON object containing:
   {
     "explanation": "Short summary of the workflow design, the nodes you added, and how data flows between them.",
     "changes_summary": ["Added trigger ...", "Configured agent ...", "Added telegram alert ..."],
     "workflow_toml": "TOML_STRING_HERE"
   }
   Ensure the TOML string is 100% valid, properly escaped, and ready to parse.
`;

/**
 * Automatically layout workflow nodes in a readable DAG horizontal progression.
 */
export function autoArrangeWorkflowNodes(workflow: Workflow): Workflow {
  const nodes = [...workflow.nodes];
  const edges = workflow.edges || [];

  const inDegree: Record<string, number> = {};
  const adj: Record<string, string[]> = {};
  for (const n of nodes) {
    inDegree[n.id] = 0;
    adj[n.id] = [];
  }
  for (const e of edges) {
    if (adj[e.from]) adj[e.from].push(e.to);
    if (inDegree[e.to] !== undefined) {
      inDegree[e.to] = (inDegree[e.to] || 0) + 1;
    }
  }

  const levels: Record<string, number> = {};
  const queue: string[] = [];

  for (const n of nodes) {
    if (inDegree[n.id] === 0) {
      levels[n.id] = 0;
      queue.push(n.id);
    }
  }

  while (queue.length > 0) {
    const curr = queue.shift()!;
    const currLevel = levels[curr] || 0;
    for (const neighbor of adj[curr] || []) {
      if (levels[neighbor] === undefined || levels[neighbor] < currLevel + 1) {
        levels[neighbor] = currLevel + 1;
        queue.push(neighbor);
      }
    }
  }

  const byLevel: Record<number, string[]> = {};
  for (const n of nodes) {
    const lvl = levels[n.id] ?? 0;
    if (!byLevel[lvl]) byLevel[lvl] = [];
    byLevel[lvl].push(n.id);
  }

  const updatedNodes = nodes.map((n) => {
    const lvl = levels[n.id] ?? 0;
    const sameLevelNodes = byLevel[lvl] || [n.id];
    const indexInLevel = sameLevelNodes.indexOf(n.id);
    const countInLevel = sameLevelNodes.length;

    const x = 80 + lvl * 320;
    const yOffset = (indexInLevel - (countInLevel - 1) / 2) * 140;
    const y = Math.round(180 + yOffset);

    return {
      ...n,
      ui: { x, y: Math.max(40, y) },
    };
  });

  return {
    ...workflow,
    nodes: updatedNodes,
  };
}

export interface AgentWorkflowResult {
  explanation: string;
  changes_summary?: string[];
  workflow: Workflow;
  toml: string;
  /** Where the graph came from: the model, or the offline synthesiser. */
  source?: "model" | "offline";
}

/**
 * Parses the response from LLM / agent, extracting explanation and TOML.
 */
export function parseAgentWorkflowResponse(
  responseText: string,
  baseWorkflow?: Workflow,
): AgentWorkflowResult {
  let explanation = "Workflow generated successfully.";
  let changes_summary: string[] = [];
  let tomlStr = "";

  const trimmed = responseText.trim();

  try {
    const jsonMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)\s*```/);
    const rawJson = jsonMatch ? jsonMatch[1] : trimmed;
    const parsed = JSON.parse(rawJson);
    if (parsed.workflow_toml) {
      tomlStr = parsed.workflow_toml;
      if (parsed.explanation) explanation = parsed.explanation;
      if (Array.isArray(parsed.changes_summary))
        changes_summary = parsed.changes_summary;
    } else if (parsed.toml) {
      tomlStr = parsed.toml;
      if (parsed.explanation) explanation = parsed.explanation;
      if (Array.isArray(parsed.changes_summary))
        changes_summary = parsed.changes_summary;
    }
  } catch {
    // Not JSON, continue to extract toml
  }

  if (!tomlStr) {
    const tomlMatch = trimmed.match(/```(?:toml)?\s*([\s\S]*?)\s*```/);
    if (tomlMatch && tomlMatch[1].includes("schema =")) {
      tomlStr = tomlMatch[1];
      explanation = trimmed.replace(tomlMatch[0], "").trim() || explanation;
    } else if (trimmed.includes('schema = "zero-code/workflow@1"')) {
      tomlStr = trimmed;
    }
  }

  if (!tomlStr) {
    throw new Error("Could not find valid workflow TOML in the AI response.");
  }

  tomlStr = tomlStr.trim();
  const parsedWf = parseToml(tomlStr);

  if (baseWorkflow) {
    if (!parsedWf.id || parsedWf.id === "my-new-workflow") {
      parsedWf.id = baseWorkflow.id;
    }
  }

  const needsLayout = parsedWf.nodes.some(
    (n) => !n.ui || typeof n.ui.x !== "number" || typeof n.ui.y !== "number",
  );
  const finalWf = needsLayout ? autoArrangeWorkflowNodes(parsedWf) : parsedWf;
  const validation = validateWorkflow(finalWf);
  if (!validation.valid) {
    const errorDetails = validation.errors.map((e) => e.message).join("; ");
    throw new Error(
      `Generated workflow has validation errors: ${errorDetails}`,
    );
  }

  return {
    explanation,
    changes_summary: changes_summary.length > 0 ? changes_summary : undefined,
    workflow: finalWf,
    toml: toToml(finalWf),
  };
}

/**
 * Intelligent Fallback / Offline Generator:
 * Generates or modifies workflows based on intent detection and standard templates.
 */
export function synthesizeWorkflowFallback(
  userPrompt: string,
  currentWorkflow?: Workflow,
): AgentWorkflowResult {
  const p = userPrompt.toLowerCase();
  const wfId = currentWorkflow?.id || `wf-${Date.now().toString(36).slice(-5)}`;
  const baseName = currentWorkflow?.name || "Automated AI Workflow";

  // Check if user wants to add a specific node to the current workflow
  if (
    currentWorkflow &&
    (p.includes("thêm") || p.includes("add") || p.includes("chèn"))
  ) {
    const lastNode = currentWorkflow.nodes[currentWorkflow.nodes.length - 1];
    const newX = (lastNode?.ui?.x ?? 80) + 320;
    const newY = lastNode?.ui?.y ?? 160;

    let newNode: WorkflowNode;
    let desc = "";

    if (p.includes("telegram") || p.includes("thông báo")) {
      newNode = {
        id: `notify_telegram_${Date.now().toString(36).slice(-3)}`,
        type: "action",
        connector: "telegram",
        action: "message.send",
        with: {
          chat_id: "{{ env.TELEGRAM_CHAT_ID }}",
          text: "📢 Workflow step completed successfully.",
        },
        ui: { x: newX, y: newY },
      };
      desc = "Added a Telegram action node to post the result.";
    } else if (p.includes("agent") || p.includes("ai") || p.includes("codex")) {
      newNode = {
        id: `agent_task_${Date.now().toString(36).slice(-3)}`,
        type: "agent",
        provider: "codex",
        prompt: userPrompt,
        budget: { max_minutes: 30 },
        ui: { x: newX, y: newY },
      };
      desc = "Added an autonomous agent node to perform the task.";
    } else if (
      p.includes("gate") ||
      p.includes("duyệt") ||
      p.includes("approve") ||
      p.includes("approval")
    ) {
      newNode = {
        id: `approval_gate_${Date.now().toString(36).slice(-3)}`,
        type: "gate",
        channel: "inbox",
        prompt: "Approve the next step?",
        timeout: "24h",
        on_timeout: "fail",
        ui: { x: newX, y: newY },
      };
      desc = "Added an approval gate for human confirmation.";
    } else if (
      p.includes("condition") ||
      p.includes("điều kiện") ||
      p.includes("kiểm tra")
    ) {
      newNode = {
        id: `check_status_${Date.now().toString(36).slice(-3)}`,
        type: "condition",
        expr: 'step.status = "success"',
        ui: { x: newX, y: newY },
      };
      desc = "Added a condition node to branch on a check.";
    } else if (
      p.includes("llm") ||
      p.includes("tóm tắt") ||
      p.includes("summary")
    ) {
      newNode = {
        id: `llm_summary_${Date.now().toString(36).slice(-3)}`,
        type: "llm",
        prompt: "Summarize the previous output in 3 bullet points.",
        output_format: "text",
        ui: { x: newX, y: newY },
      };
      desc = "Added an LLM node to summarise the output.";
    } else {
      newNode = {
        id: `action_step_${Date.now().toString(36).slice(-3)}`,
        type: "action",
        connector: "shell",
        action: "exec",
        with: { command: 'echo "Step completed"' },
        ui: { x: newX, y: newY },
      };
      desc = "Added an action node to the workflow.";
    }

    const newEdges: WorkflowEdge[] = [...(currentWorkflow.edges || [])];
    if (lastNode) {
      newEdges.push({ from: lastNode.id, to: newNode.id });
    }

    const updatedWf: Workflow = {
      ...currentWorkflow,
      nodes: [...currentWorkflow.nodes, newNode],
      edges: newEdges,
    };

    return {
      explanation: desc,
      changes_summary: [
        desc,
        `Connected ${lastNode?.id || "the trigger"} to ${newNode.id}`,
      ],
      workflow: updatedWf,
      toml: toToml(updatedWf),
    };
  }

  // Check if user requested auto-arrange
  if (
    p.includes("sắp xếp") ||
    p.includes("arrange") ||
    p.includes("layout") ||
    p.includes("tối ưu")
  ) {
    if (currentWorkflow) {
      const arranged = autoArrangeWorkflowNodes(currentWorkflow);
      return {
        explanation:
          "Recomputed every node position and re-laid the graph along its DAG order.",
        changes_summary: ["Sorted the UI coordinates by pipeline depth."],
        workflow: arranged,
        toml: toToml(arranged),
      };
    }
  }

  // Full Workflow Synthesis based on keywords
  if (p.includes("pr") || p.includes("pull request") || p.includes("review")) {
    const wf: Workflow = {
      schema: "zero-code/workflow@1",
      id: wfId,
      name: "GitHub PR Auto Reviewer",
      enabled: true,
      nodes: [
        {
          id: "trigger",
          type: "trigger",
          connector: "github",
          event: "pull_request.opened",
          ui: { x: 80, y: 160 },
        },
        {
          id: "agent_review",
          type: "agent",
          provider: "codex",
          prompt:
            "Review the pull request diff for bugs, performance issues, and security vulnerabilities. Provide actionable suggestions.",
          budget: { max_minutes: 30 },
          ui: { x: 400, y: 160 },
        },
        {
          id: "post_comment",
          type: "action",
          connector: "github",
          action: "issue.comment",
          with: {
            owner: "{{ trigger.data.repository.owner.login }}",
            repo: "{{ trigger.data.repository.name }}",
            issue_number: "{{ trigger.data.pull_request.number }}",
            body: "### AI Agent Review Summary\n\n{{ agent_review.result }}",
          },
          ui: { x: 720, y: 160 },
        },
        {
          id: "notify_telegram",
          type: "action",
          connector: "telegram",
          action: "message.send",
          with: {
            chat_id: "{{ env.TELEGRAM_CHAT_ID }}",
            text: "PR #{{ trigger.data.pull_request.number }} reviewed by AI Agent.",
          },
          ui: { x: 1040, y: 160 },
        },
      ],
      edges: [
        { from: "trigger", to: "agent_review" },
        { from: "agent_review", to: "post_comment" },
        { from: "post_comment", to: "notify_telegram" },
      ],
    };
    return {
      explanation:
        "Built a pull request review flow: a PR-opened webhook reaches a Codex agent, which reviews the diff, comments on the PR, and posts a Telegram notification.",
      changes_summary: [
        "Trigger GitHub (pull_request.opened)",
        "Node Agent (Codex) review diff",
        "GitHub action comments the review on the PR",
        "Telegram action posts the notification",
      ],
      workflow: wf,
      toml: toToml(wf),
    };
  }

  if (
    p.includes("cron") ||
    p.includes("lịch") ||
    p.includes("daily") ||
    p.includes("hàng ngày") ||
    p.includes("report")
  ) {
    const wf: Workflow = {
      schema: "zero-code/workflow@1",
      id: wfId,
      name: "Daily Automated Health Report",
      enabled: true,
      nodes: [
        {
          id: "trigger",
          type: "trigger",
          connector: "cron",
          event: "cron.tick",
          with: { schedule: "0 9 * * 1-5" },
          ui: { x: 80, y: 160 },
        },
        {
          id: "fetch_metrics",
          type: "action",
          connector: "http",
          action: "request",
          with: { method: "GET", url: "https://api.example.com/health" },
          ui: { x: 400, y: 160 },
        },
        {
          id: "llm_analysis",
          type: "llm",
          prompt:
            "Analyze these service metrics and highlight any anomalies or degradation: {{ fetch_metrics.data }}",
          output_format: "text",
          ui: { x: 720, y: 160 },
        },
        {
          id: "send_telegram",
          type: "action",
          connector: "telegram",
          action: "message.send",
          with: {
            chat_id: "{{ env.TELEGRAM_CHAT_ID }}",
            text: "📊 Daily Health Report:\n{{ llm_analysis.text }}",
          },
          ui: { x: 1040, y: 160 },
        },
      ],
      edges: [
        { from: "trigger", to: "fetch_metrics" },
        { from: "fetch_metrics", to: "llm_analysis" },
        { from: "llm_analysis", to: "send_telegram" },
      ],
    };
    return {
      explanation:
        "Built a scheduled report flow: a 9:00 AM cron trigger fetches metrics over HTTP, an LLM summarises anomalies, and Telegram delivers the report.",
      changes_summary: [
        "Cron trigger at 9:00 AM on weekdays",
        "HTTP action fetches the health metrics",
        "LLM node summarises anomalies",
        "Telegram action sends the report",
      ],
      workflow: wf,
      toml: toToml(wf),
    };
  }

  if (
    p.includes("gate") ||
    p.includes("deploy") ||
    p.includes("phê duyệt") ||
    p.includes("approval")
  ) {
    const wf: Workflow = {
      schema: "zero-code/workflow@1",
      id: wfId,
      name: "Deployment with Human Approval Gate",
      enabled: true,
      nodes: [
        {
          id: "trigger",
          type: "trigger",
          connector: "manual",
          event: "run.manual",
          ui: { x: 80, y: 160 },
        },
        {
          id: "build_and_test",
          type: "action",
          connector: "shell",
          action: "exec",
          with: { command: "npm run build && npm test" },
          ui: { x: 400, y: 160 },
        },
        {
          id: "approval_gate",
          type: "gate",
          channel: "inbox",
          prompt: "Build and tests succeeded. Approve production release?",
          timeout: "1h",
          on_timeout: "fail",
          ui: { x: 720, y: 160 },
        },
        {
          id: "deploy_prod",
          type: "action",
          connector: "shell",
          action: "exec",
          with: { command: "./scripts/deploy.sh production" },
          ui: { x: 1040, y: 160 },
        },
        {
          id: "end",
          type: "end",
          status: "success",
          ui: { x: 1360, y: 160 },
        },
      ],
      edges: [
        { from: "trigger", to: "build_and_test" },
        { from: "build_and_test", to: "approval_gate" },
        { from: "approval_gate", to: "deploy_prod" },
        { from: "deploy_prod", to: "end" },
      ],
    };
    return {
      explanation:
        "Built a deployment pipeline with a human checkpoint: build and test, wait for approval at the gate, then deploy to production.",
      changes_summary: [
        "Trigger Manual",
        "Action Shell build & test",
        "Approval gate with a one hour timeout",
        "Action Shell triển khai production",
        "Terminal End node",
      ],
      workflow: wf,
      toml: toToml(wf),
    };
  }

  const agentPrompt = userPrompt || "Execute required task and produce output.";
  const defaultWf: Workflow = {
    schema: "zero-code/workflow@1",
    id: wfId,
    name:
      baseName !== "New Untitled Workflow" ? baseName : "Automated Workflow",
    enabled: true,
    nodes: [
      {
        id: "trigger",
        type: "trigger",
        connector: "manual",
        event: "run.manual",
        ui: { x: 80, y: 160 },
      },
      {
        id: "agent_step",
        type: "agent",
        provider: "codex",
        prompt: agentPrompt,
        budget: { max_minutes: 30 },
        ui: { x: 400, y: 160 },
      },
      {
        id: "notify",
        type: "action",
        connector: "telegram",
        action: "message.send",
        with: {
          chat_id: "{{ env.TELEGRAM_CHAT_ID }}",
          text: "✅ Task completed: {{ agent_step.result }}",
        },
        ui: { x: 720, y: 160 },
      },
      {
        id: "end",
        type: "end",
        status: "success",
        ui: { x: 1040, y: 160 },
      },
    ],
    edges: [
      { from: "trigger", to: "agent_step" },
      { from: "agent_step", to: "notify" },
      { from: "notify", to: "end" },
    ],
  };

  return {
    explanation: `Built a workflow for "${userPrompt}": the trigger starts an agent, the agent produces the result, then Telegram reports it and the run ends.`,
    changes_summary: [
      "Manual trigger",
      "Codex agent runs the described task",
      "Telegram action reports the result",
      "End node",
    ],
    workflow: defaultWf,
    toml: toToml(defaultWf),
  };
}
