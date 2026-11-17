import { StandardNode } from "./StandardNode";

export { NodeIcon } from "./NodeIcon";
export { StandardNode } from "./StandardNode";

export const workflowNodeTypes = {
  workspace: StandardNode,
  worktree: StandardNode,
  wait: StandardNode,
  const: StandardNode,
  code: StandardNode,
  trigger: StandardNode,
  condition: StandardNode,
  agent: StandardNode,
  llm: StandardNode,
  action: StandardNode,
  gate: StandardNode,
  loop: StandardNode,
  subflow: StandardNode,
  parallel: StandardNode,
  end: StandardNode,
};
