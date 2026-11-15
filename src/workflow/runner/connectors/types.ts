export interface ActionContext {
  runId: string;
  nodeId: string;
  workflowId: string;
  itemKey?: string;
  env?: Record<string, string>;
}

export type ActionHandler = (
  params: Record<string, unknown>,
  context: ActionContext,
) => Promise<unknown>;

export interface ConnectorHandler {
  actions: Record<string, ActionHandler>;
}
