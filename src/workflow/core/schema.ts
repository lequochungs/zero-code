import { z } from "zod";

export const ConcurrencyPolicySchema = z.enum([
  "skip",
  "queue",
  "cancel_previous",
]);

export const ItemConfigSchema = z.object({
  key: z.string().min(1, "Item key is required"),
  concurrency: ConcurrencyPolicySchema.default("skip"),
});

export const LimitsConfigSchema = z.object({
  max_run_minutes: z.number().positive().optional(),
  max_loops: z.number().int().nonnegative().optional(),
});

export const NodeUISchema = z.object({
  x: z.number(),
  y: z.number(),
});

export const BaseNodeSchema = z.object({
  id: z.string().min(1, "Node id cannot be empty"),
  name: z.string().optional(),
  ui: NodeUISchema.optional(),
});

export const TriggerNodeSchema = BaseNodeSchema.extend({
  type: z.literal("trigger"),
  connector: z.string().min(1, "Trigger connector is required"),
  event: z.string().min(1, "Trigger event is required"),
  with: z.record(z.string(), z.unknown()).optional(),
});

export const ConditionNodeSchema = BaseNodeSchema.extend({
  type: z.literal("condition"),
  expr: z.string().min(1, "Condition expr is required"),
});

export const LLMNodeSchema = BaseNodeSchema.extend({
  type: z.literal("llm"),
  provider: z.string().default("default"),
  model: z.string().optional(),
  prompt: z.string().min(1, "LLM prompt is required"),
  system_prompt: z.string().optional(),
  temperature: z.number().min(0).max(2).default(0.7),
  output_format: z.enum(["text", "json"]).default("text"),
  output_schema: z.record(z.string(), z.unknown()).optional(),
});

export const WorkspaceNodeSchema = BaseNodeSchema.extend({
  type: z.literal("workspace"),
  workspace_id: z.string(),
  repository: z.string().min(1, "Expected repository is required"),
  base_branch: z.string().default("main"),
});

export const WorktreeNodeSchema = BaseNodeSchema.extend({
  type: z.literal("worktree"),
  workspace_from: z.string().min(1, "Select a Workspace node"),
  pull_number: z.string().optional(),
});

export const AgentNodeSchema = BaseNodeSchema.extend({
  type: z.literal("agent"),
  workspace_from: z.string().optional(),
  read_only: z.boolean().optional(),
  llm_provider: z.string().optional(),
  model: z.string().optional(),
  provider: z.string().default("codex"),
  computer_use: z.enum(["none", "container"]).optional(),
  prompt: z.string().min(1, "Agent prompt is required"),
  system_prompt: z.string().optional(),
  tools: z.array(z.string()).optional(),
  output_schema: z.record(z.string(), z.unknown()).optional(),
  budget: z
    .object({
      max_minutes: z.number().positive().optional(),
      max_retries: z.number().int().min(0).max(3).optional(),
    })
    .optional(),
});

export const SubflowNodeSchema = BaseNodeSchema.extend({
  type: z.literal("subflow"),
  workflow_id: z.string().min(1, "Subflow workflow_id is required"),
  version: z
    .union([z.number().int().positive(), z.literal("latest")])
    .default("latest"),
  with: z.record(z.string(), z.unknown()).optional(),
});

export const ActionNodeSchema = BaseNodeSchema.extend({
  type: z.literal("action"),
  workspace_from: z.string().optional(),
  connector: z.string().min(1, "Action connector is required"),
  action: z.string().min(1, "Action name is required"),
  with: z.record(z.string(), z.unknown()).optional(),
});

export const WaitNodeSchema = BaseNodeSchema.extend({
  type: z.literal("wait"),
  duration: z.string().optional(),
  until: z.string().optional(),
});

export const ConstNodeSchema = BaseNodeSchema.extend({
  type: z.literal("const"),
  values: z.record(z.string(), z.unknown()).default({}),
});

export const CodeNodeSchema = BaseNodeSchema.extend({
  type: z.literal("code"),
  language: z.string().default("javascript"),
  code: z.string().min(1, "Code script cannot be empty"),
  timeout_ms: z.number().int().positive().default(5000),
});

export const GateNodeSchema = BaseNodeSchema.extend({
  type: z.literal("gate"),
  channel: z.string().default("inbox"),
  prompt: z.string().optional(),
  timeout: z.string().default("24h"),
  on_timeout: z.enum(["fail", "continue", "approve", "reject"]).default("fail"),
});

export const LoopNodeSchema = BaseNodeSchema.extend({
  type: z.literal("loop"),
  over: z.string().min(1, "Loop target array (over) is required"),
  as: z.string().min(1, "Loop item variable (as) is required"),
  max_iterations: z.number().int().positive().optional(),
  body: z.array(z.string().min(1)).min(1, "Loop body must contain a node"),
});

export const HttpResponseSchema = z.object({
  status: z
    .number()
    .int()
    .refine(
      (status) =>
        (status >= 200 && status <= 299 && status !== 202) ||
        (status >= 400 && status <= 599),
      "Use HTTP status 200–299 (except 202) or 400–599",
    )
    .optional(),
  headers: z
    .record(
      z
        .string()
        .regex(
          /^(?:content-language|retry-after|x-workflow-(?!run-id$)[!#$%&'*+.^_`|~0-9a-z-]+)$/i,
          "Use Content-Language, Retry-After, or X-Workflow-*",
        ),
      z.string(),
    )
    .optional(),
});

export const EndNodeSchema = BaseNodeSchema.extend({
  type: z.literal("end"),
  status: z.enum(["success", "failed", "cancelled"]).default("success"),
  output: z.record(z.string(), z.unknown()).optional(),
  http_response: HttpResponseSchema.optional(),
});

export const ParallelNodeSchema = BaseNodeSchema.extend({
  type: z.literal("parallel"),
  branches: z
    .array(z.array(z.string().min(1)).min(1, "Parallel branch cannot be empty"))
    .min(2, "Parallel requires at least two branches"),
  join: z.enum(["all", "any"]).default("all"),
});

export const WorkflowNodeSchema = z.discriminatedUnion("type", [
  TriggerNodeSchema,
  WorkspaceNodeSchema,
  WorktreeNodeSchema,
  ConditionNodeSchema,
  AgentNodeSchema,
  LLMNodeSchema,
  SubflowNodeSchema,
  ActionNodeSchema,
  WaitNodeSchema,
  GateNodeSchema,
  CodeNodeSchema,
  ConstNodeSchema,
  LoopNodeSchema,
  EndNodeSchema,
  ParallelNodeSchema,
]);

export const WorkflowEdgeSchema = z.object({
  from: z.string().min(1, "Edge from is required"),
  to: z.string().min(1, "Edge to is required"),
  when: z.string().optional(),
  sourceHandle: z.string().optional(),
  targetHandle: z.string().optional(),
});

export const WorkflowSchema = z.object({
  schema: z.string().default("zero-code/workflow@1"),
  id: z
    .string()
    .min(1, "Workflow id is required")
    .regex(
      /^[a-zA-Z0-9_-]+$/,
      "Workflow id must contain only letters, numbers, hyphens, and underscores",
    ),
  name: z.string().min(1, "Workflow name is required"),
  enabled: z.boolean().default(true),
  item: ItemConfigSchema.optional(),
  limits: LimitsConfigSchema.optional(),
  nodes: z.array(WorkflowNodeSchema).default([]),
  edges: z.array(WorkflowEdgeSchema).default([]),
});
