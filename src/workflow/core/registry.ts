export interface ConnectorParam {
  name: string;
  label: string;
  type: "string" | "number" | "boolean" | "json" | "select";
  required?: boolean;
  default?: unknown;
  description?: string;
  options?: { label: string; value: string }[];
}

export interface ConnectorEvent {
  id: string;
  name: string;
  description: string;
  samplePayload?: Record<string, unknown>;
}

export interface ConnectorAction {
  id: string;
  name: string;
  description: string;
  params: ConnectorParam[];
}

export interface ConnectorDefinition {
  id: string;
  name: string;
  description: string;
  icon?: string;
  events: ConnectorEvent[];
  actions: ConnectorAction[];
}

export const CONNECTOR_REGISTRY: Record<string, ConnectorDefinition> = {
  git: {
    id: "git",
    name: "Git",
    description: "Publish changes from a managed worktree",
    events: [],
    actions: [
      {
        id: "publish",
        name: "Commit and push",
        description:
          "Commit and push the exact bound branch; reject stale heads and history rewrites",
        params: [
          {
            name: "expected_head",
            label: "Expected remote commit (required for updates)",
            type: "string",
          },
          {
            name: "pull_number",
            label: "Pull request number (for updates)",
            type: "string",
          },
          {
            name: "allow_empty",
            label: "Allow no changes",
            type: "boolean",
            default: false,
          },
          {
            name: "message",
            label: "Commit message",
            type: "string",
            required: true,
          },
        ],
      },
    ],
  },
  manual: {
    id: "manual",
    name: "Manual Run",
    description: "Trigger a run manually via UI or REST API",
    events: [
      {
        id: "run.manual",
        name: "Manual Trigger",
        description: "Fires when user clicks Run or sends manual trigger API",
      },
    ],
    actions: [],
  },

  cron: {
    id: "cron",
    name: "Schedule (Cron)",
    description: "Trigger periodically based on a cron schedule or interval",
    events: [
      {
        id: "cron.tick",
        name: "Schedule Tick",
        description: "Fires at configured schedule intervals",
      },
    ],
    actions: [],
  },

  webhook: {
    id: "webhook",
    name: "Generic Webhook",
    description: "Accept generic HTTP webhooks from external services",
    events: [
      {
        id: "webhook.received",
        name: "Webhook Received",
        description:
          "Fires when a POST webhook is received at /hooks/webhook/:id",
      },
    ],
    actions: [],
  },

  github: {
    id: "github",
    name: "GitHub",
    description: "Interact with GitHub issues, PRs, comments and workflows",
    events: [
      {
        id: "issues.opened",
        name: "Issue Opened",
        description: "When a new issue is created",
      },
      {
        id: "issues.labeled",
        name: "Issue Labeled",
        description: "When a label is added to an issue",
      },
      {
        id: "issue_comment.created",
        name: "Issue Comment Created",
        description: "When a comment is added to an issue or PR",
      },
      {
        id: "pull_request.opened",
        name: "Pull Request Opened",
        description: "When a new pull request is opened",
      },
      {
        id: "pull_request.synchronize",
        name: "Pull Request Synced",
        description: "When new commits are pushed to a PR",
      },
      {
        id: "check_suite.completed",
        name: "Check Suite Completed",
        description: "When CI check suite finishes",
      },
    ],
    actions: [
      {
        id: "issue.get",
        name: "Read issue and check duplicate PR",
        description:
          "Read the issue and search all PRs for its zero-code marker",
        params: [
          {
            name: "repo",
            label: "Repository (owner/repo)",
            type: "string",
            required: true,
          },
          {
            name: "issue_number",
            label: "Issue number",
            type: "string",
            required: true,
          },
        ],
      },
      {
        id: "issue.create",
        name: "Create Issue",
        description: "Create an issue in a repository",
        params: [
          {
            name: "repo",
            label: "Repository (owner/repo)",
            type: "string",
            required: true,
          },
          { name: "title", label: "Title", type: "string", required: true },
          { name: "body", label: "Description", type: "string" },
          { name: "labels", label: "Labels (comma-separated)", type: "string" },
        ],
      },
      {
        id: "issue.comment",
        name: "Comment on Issue",
        description: "Post a comment to an issue or pull request",
        params: [
          {
            name: "repo",
            label: "Repository (owner/repo)",
            type: "string",
            required: true,
          },
          {
            name: "issue_number",
            label: "Issue or PR Number",
            type: "number",
            required: true,
          },
          {
            name: "body",
            label: "Comment Body",
            type: "string",
            required: true,
          },
        ],
      },
      {
        id: "label.add",
        name: "Add Label",
        description: "Add a label to an issue or PR",
        params: [
          { name: "repo", label: "Repository", type: "string", required: true },
          {
            name: "issue_number",
            label: "Issue or PR Number",
            type: "number",
            required: true,
          },
          {
            name: "label",
            label: "Label Name",
            type: "string",
            required: true,
          },
        ],
      },
      {
        id: "pull_request.get",
        name: "Read Pull Request",
        description: "Read and pin an open same-repository PR head for review",
        params: [
          {
            name: "repo",
            label: "Repository (owner/repo)",
            type: "string",
            required: true,
          },
          {
            name: "pull_number",
            label: "Pull request number",
            type: "string",
            required: true,
          },
        ],
      },
      {
        id: "pull_request.create",
        name: "Create Pull Request",
        description: "Create a new pull request from a branch",
        params: [
          {
            name: "repo",
            label: "Repository (owner/repo)",
            type: "string",
            required: true,
          },
          {
            name: "head",
            label: "Head Branch",
            type: "string",
            required: true,
          },
          {
            name: "base",
            label: "Base Branch",
            type: "string",
            required: true,
            default: "main",
          },
          { name: "title", label: "PR Title", type: "string", required: true },
          { name: "body", label: "PR Body", type: "string" },
          { name: "draft", label: "Draft PR", type: "boolean", default: false },
          {
            name: "marker",
            label: "Issue marker (from Read issue)",
            type: "string",
            required: true,
          },
        ],
      },
      {
        id: "pull_request.review",
        name: "Submit PR Review",
        description: "Approve or comment on a pull request",
        params: [
          { name: "repo", label: "Repository", type: "string", required: true },
          {
            name: "pull_number",
            label: "PR Number",
            type: "number",
            required: true,
          },
          {
            name: "event",
            label: "Review Action",
            type: "select",
            required: true,
            options: [
              { label: "Approve", value: "APPROVE" },
              { label: "Request Changes", value: "REQUEST_CHANGES" },
              { label: "Comment", value: "COMMENT" },
            ],
          },
          { name: "body", label: "Review Feedback", type: "string" },
        ],
      },
      {
        id: "pull_request.merge",
        name: "Merge Pull Request",
        description: "Merge an open pull request",
        params: [
          { name: "repo", label: "Repository", type: "string", required: true },
          {
            name: "pull_number",
            label: "PR Number",
            type: "number",
            required: true,
          },
          {
            name: "merge_method",
            label: "Merge Method",
            type: "select",
            options: [
              { label: "Squash", value: "squash" },
              { label: "Merge commit", value: "merge" },
              { label: "Rebase", value: "rebase" },
            ],
            default: "squash",
          },
        ],
      },
    ],
  },

  linear: {
    id: "linear",
    name: "Linear",
    description: "Manage Linear tickets, workflow states, and comments",
    events: [
      {
        id: "Issue.create",
        name: "Issue Created",
        description: "When a new Linear issue is opened",
      },
      {
        id: "Issue.update",
        name: "Issue Updated",
        description: "When issue state, labels or assignees change",
      },
      {
        id: "Comment.create",
        name: "Comment Created",
        description: "When a comment is added to an issue",
      },
    ],
    actions: [
      {
        id: "issue.create",
        name: "Create Issue",
        description: "Create an issue in a team",
        params: [
          {
            name: "team_id",
            label: "Team ID or Key",
            type: "string",
            required: true,
          },
          { name: "title", label: "Title", type: "string", required: true },
          { name: "description", label: "Description", type: "string" },
          { name: "state_id", label: "State ID or Name", type: "string" },
        ],
      },
      {
        id: "issue.update_state",
        name: "Update Issue State",
        description:
          "Move issue to another status (e.g. In Progress, In Review, Done)",
        params: [
          {
            name: "issue_id",
            label: "Issue ID or Identifier (e.g. ENG-123)",
            type: "string",
            required: true,
          },
          {
            name: "state",
            label: "Target State Name or ID",
            type: "string",
            required: true,
          },
        ],
      },
      {
        id: "issue.comment",
        name: "Add Comment",
        description: "Post a comment on an issue",
        params: [
          {
            name: "issue_id",
            label: "Issue ID or Identifier",
            type: "string",
            required: true,
          },
          {
            name: "body",
            label: "Comment markdown",
            type: "string",
            required: true,
          },
        ],
      },
    ],
  },

  telegram: {
    id: "telegram",
    name: "Telegram",
    description: "Send notifications and approval buttons directly to Telegram",
    events: [
      {
        id: "message.received",
        name: "Message Received",
        description: "When a bot receives a direct chat message",
      },
      {
        id: "callback_query",
        name: "Button Clicked",
        description: "When user clicks inline Approve or Reject button",
      },
    ],
    actions: [
      {
        id: "message.send",
        name: "Send Message",
        description: "Send a Markdown message to a chat ID",
        params: [
          { name: "chat_id", label: "Chat ID", type: "string" },
          {
            name: "text",
            label: "Message text (Markdown)",
            type: "string",
            required: true,
          },
        ],
      },
      {
        id: "message.send_approval",
        name: "Send Approval Request",
        description:
          "Send a message with inline Approve / Reject buttons for a Gate node",
        params: [
          { name: "chat_id", label: "Chat ID", type: "string" },
          {
            name: "prompt",
            label: "Approval Prompt Question",
            type: "string",
            required: true,
          },
          {
            name: "gate_id",
            label: "Gate Node ID",
            type: "string",
            required: true,
          },
          { name: "run_id", label: "Run ID", type: "string", required: true },
        ],
      },
    ],
  },

  http: {
    id: "http",
    name: "HTTP Request",
    description: "Receive or send HTTP requests",
    events: [
      {
        id: "http.request",
        name: "HTTP Request",
        description:
          "Accepts POST /hooks/http/:id with a workflow bearer token",
        samplePayload: { message: "Which plan should I choose?" },
      },
    ],
    actions: [
      {
        id: "request",
        name: "Send HTTP Request",
        description: "Make an outbound HTTP request",
        params: [
          {
            name: "method",
            label: "Method",
            type: "select",
            required: true,
            default: "GET",
            options: [
              { label: "GET", value: "GET" },
              { label: "POST", value: "POST" },
              { label: "PUT", value: "PUT" },
              { label: "PATCH", value: "PATCH" },
              { label: "DELETE", value: "DELETE" },
            ],
          },
          { name: "url", label: "URL", type: "string", required: true },
          { name: "headers", label: "Headers", type: "json" },
          { name: "body", label: "Body", type: "json" },
        ],
      },
    ],
  },

  shell: {
    id: "shell",
    name: "Shell Command",
    description: "Run local bash or command-line scripts",
    events: [],
    actions: [
      {
        id: "exec",
        name: "Execute Command",
        description: "Run shell command on the host",
        params: [
          { name: "command", label: "Command", type: "string", required: true },
          { name: "cwd", label: "Working Directory", type: "string" },
          { name: "env", label: "Environment Variables", type: "json" },
          {
            name: "timeout_ms",
            label: "Timeout (milliseconds)",
            type: "number",
            default: 120000,
          },
        ],
      },
    ],
  },

  cua: {
    id: "cua",
    name: "TryCua Desktop VM",
    description:
      "Control the isolated Linux XFCE desktop container via TryCua (cua-driver)",
    events: [],
    actions: [
      {
        id: "desktop.screenshot",
        name: "Capture Desktop Screenshot",
        description:
          "Capture the current XFCE desktop state and PNG frame from cua-driver",
        params: [],
      },
      {
        id: "desktop.click",
        name: "Click Coordinates",
        description: "Click the mouse at (x, y) on the virtual desktop",
        params: [
          {
            name: "x",
            label: "X Coordinate",
            type: "number",
            required: true,
          },
          {
            name: "y",
            label: "Y Coordinate",
            type: "number",
            required: true,
          },
          {
            name: "button",
            label: "Mouse Button",
            type: "select",
            default: "left",
            options: [
              { label: "Left", value: "left" },
              { label: "Right", value: "right" },
              { label: "Middle", value: "middle" },
            ],
          },
        ],
      },
      {
        id: "desktop.type_text",
        name: "Type Text",
        description: "Type text into the focused window on the virtual desktop",
        params: [
          {
            name: "text",
            label: "Text to Type",
            type: "string",
            required: true,
          },
        ],
      },
      {
        id: "desktop.exec",
        name: "Execute Command in Desktop VM",
        description:
          "Run a shell command inside /home/cua/workspace in the TryCua container",
        params: [
          {
            name: "command",
            label: "Shell Command",
            type: "string",
            required: true,
          },
          {
            name: "timeout_seconds",
            label: "Timeout (seconds)",
            type: "number",
            default: 60,
          },
        ],
      },
    ],
  },
};

export const EXECUTABLE_ACTIONS = [
  "http/request",
  "shell/exec",
  "git/publish",
  "github/issue.get",
  "github/issue.create",
  "github/issue.comment",
  "github/label.add",
  "github/pull_request.create",
  "github/pull_request.get",
  "github/pull_request.review",
  "github/pull_request.merge",
  "linear/issue.create",
  "linear/issue.update_state",
  "linear/issue.comment",
  "telegram/message.send",
  "telegram/message.send_approval",
  "cua/desktop.screenshot",
  "cua/desktop.click",
  "cua/desktop.type_text",
  "cua/desktop.exec",
] as const;

export function isActionExecutable(
  connectorId: string,
  actionId: string,
): boolean {
  return EXECUTABLE_ACTIONS.includes(
    `${connectorId}/${actionId}` as (typeof EXECUTABLE_ACTIONS)[number],
  );
}

export function getConnector(
  connectorId: string,
): ConnectorDefinition | undefined {
  return CONNECTOR_REGISTRY[connectorId];
}

export function getAllConnectors(): ConnectorDefinition[] {
  return Object.values(CONNECTOR_REGISTRY);
}

export function isActionSupported(
  connectorId: string,
  actionId: string,
): boolean {
  const c = getConnector(connectorId);
  return !!c && c.actions.some((a) => a.id === actionId);
}

export function isEventSupported(
  connectorId: string,
  eventId: string,
): boolean {
  const c = getConnector(connectorId);
  return !!c && c.events.some((e) => e.id === eventId);
}
