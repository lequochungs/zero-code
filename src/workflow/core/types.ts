export type ConcurrencyPolicy = "skip" | "queue" | "cancel_previous";

export interface ItemConfig {
  key: string;
  concurrency?: ConcurrencyPolicy;
}

export interface LimitsConfig {
  max_run_minutes?: number;
  max_loops?: number;
}

export interface NodeUI {
  x: number;
  y: number;
}

export interface BaseNode {
  id: string;
  name?: string;
  ui?: NodeUI;
}

export interface TriggerNode extends BaseNode {
  type: "trigger";
  connector: string;
  event: string;
  with?: Record<string, unknown>;
}

export interface ConditionNode extends BaseNode {
  type: "condition";
  expr: string;
}

export interface LLMNode extends BaseNode {
  type: "llm";
  /** Registry provider ID, or "default" for the app default. */
  provider?: string;
  model?: string;
  prompt: string;
  system_prompt?: string;
  temperature?: number;
  output_format?: "text" | "json";
  output_schema?: Record<string, unknown>;
}

export interface WorkspaceNode extends BaseNode {
  type: "workspace";
  workspace_id: string;
  repository: string;
  base_branch?: string;
}

export interface WorktreeNode extends BaseNode {
  type: "worktree";
  workspace_from: string;
  pull_number?: string;
}

export interface AgentNode extends BaseNode {
  read_only?: boolean;
  workspace_from?: string;
  llm_provider?: string;
  model?: string;
  type: "agent";
  provider?: "codex" | "agy" | "claude-code" | "gemini" | "opencode" | string;
  computer_use?: "none" | "container" | string;
  prompt: string;
  system_prompt?: string;
  tools?: string[];
  output_schema?: Record<string, unknown>;
  budget?: {
    max_minutes?: number;
    max_retries?: number;
  };
}

export interface SubflowNode extends BaseNode {
  type: "subflow";
  workflow_id: string;
  version?: number | "latest";
  with?: Record<string, unknown>;
}

export interface ActionNode extends BaseNode {
  workspace_from?: string;
  type: "action";
  connector: string;
  action: string;
  with?: Record<string, unknown>;
}

export interface WaitNode extends BaseNode {
  type: "wait";
  duration?: string;
  until?: string;
}

export interface ConstNode extends BaseNode {
  type: "const";
  values: Record<string, unknown>;
}

export interface CodeNode extends BaseNode {
  type: "code";
  language?: "javascript" | "bash" | "python" | string;
  code: string;
  timeout_ms?: number;
}

export interface GateNode extends BaseNode {
  type: "gate";
  channel?: "inbox" | "telegram" | string;
  prompt?: string;
  timeout?: string;
  on_timeout?: "fail" | "continue" | "approve" | "reject";
}

export interface LoopNode extends BaseNode {
  type: "loop";
  over: string;
  as: string;
  max_iterations?: number;
  /** Ordered node IDs executed once per item. */
  body: string[];
}

export interface EndNode extends BaseNode {
  type: "end";
  status?: "success" | "failed" | "cancelled";
  output?: Record<string, unknown>;
  http_response?: {
    status?: number;
    headers?: Record<string, string>;
  };
}

export interface ParallelNode extends BaseNode {
  type: "parallel";
  /** Each branch is an ordered list of node IDs executed concurrently. */
  branches: string[][];
  join?: "all" | "any";
}

export type WorkflowNode =
  | WorkspaceNode
  | WorktreeNode
  | TriggerNode
  | ConditionNode
  | AgentNode
  | LLMNode
  | SubflowNode
  | ActionNode
  | WaitNode
  | GateNode
  | CodeNode
  | ConstNode
  | LoopNode
  | EndNode
  | ParallelNode;

export type NodeType = WorkflowNode["type"];

export interface WorkflowEdge {
  from: string;
  to: string;
  when?: string;
  sourceHandle?: string;
  targetHandle?: string;
}

export interface Workflow {
  schema: string;
  id: string;
  name: string;
  enabled: boolean;
  item?: ItemConfig;
  limits?: LimitsConfig;
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface ValidationError {
  rule: string;
  message: string;
  path?: string;
  nodeId?: string;
  edge?: { from: string; to: string };
}

export interface ValidationResult {
  valid: boolean;
  errors: ValidationError[];
}
