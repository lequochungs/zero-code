import type { ActionContext, ConnectorHandler } from "./types.ts";
import { httpRequestAction } from "./http.ts";
import { shellExecAction } from "./shell.ts";
import { githubConnector } from "./github.ts";
import { linearConnector } from "./linear.ts";
import { telegramConnector } from "./telegram.ts";
import { cuaConnector } from "./cua.ts";

const CONNECTORS: Record<string, ConnectorHandler> = {
  http: {
    actions: {
      request: httpRequestAction,
    },
  },
  shell: {
    actions: {
      exec: shellExecAction,
    },
  },
  github: githubConnector,
  linear: linearConnector,
  telegram: telegramConnector,
  cua: cuaConnector,
};

export async function dispatchAction(
  connector: string,
  action: string,
  params: Record<string, unknown>,
  context: ActionContext,
): Promise<unknown> {
  const conn = CONNECTORS[connector];
  if (!conn) {
    throw new Error(`Connector "${connector}" is not implemented in runner`);
  }

  const handler = conn.actions[action];
  if (!handler) {
    throw new Error(
      `Action "${action}" is not implemented for connector "${connector}"`,
    );
  }

  return await handler(params, context);
}
