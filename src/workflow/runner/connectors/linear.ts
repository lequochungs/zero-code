import type { ActionHandler, ConnectorHandler } from "./types.ts";

function getLinearApiKey(params: Record<string, unknown>): string {
  return (params.api_key as string) || process.env.LINEAR_API_KEY || "";
}

async function linearGraphQL(
  query: string,
  variables: Record<string, unknown>,
  apiKey: string,
): Promise<unknown> {
  if (!apiKey) {
    throw new Error(
      "Linear action requires LINEAR_API_KEY environment variable or api_key parameter",
    );
  }

  const res = await fetch("https://api.linear.app/graphql", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: apiKey,
    },
    body: JSON.stringify({ query, variables }),
  });

  const body = (await res.json()) as { data?: unknown; errors?: unknown[] };
  if (body.errors && body.errors.length > 0) {
    throw new Error(`Linear GraphQL error: ${JSON.stringify(body.errors)}`);
  }

  return body.data;
}

const issueCreate: ActionHandler = async (params) => {
  const apiKey = getLinearApiKey(params);
  const teamId = String(params.team_id || "");
  const title = String(params.title || "");
  const description = params.description
    ? String(params.description)
    : undefined;
  const stateId = params.state_id ? String(params.state_id) : undefined;

  const mutation = `
    mutation CreateIssue($input: IssueCreateInput!) {
      issueCreate(input: $input) {
        success
        issue {
          id
          identifier
          title
          url
        }
      }
    }
  `;

  return await linearGraphQL(
    mutation,
    { input: { teamId, title, description, stateId } },
    apiKey,
  );
};

const issueUpdateState: ActionHandler = async (params) => {
  const apiKey = getLinearApiKey(params);
  const issueId = String(params.issue_id || "");
  const state = String(params.state || "");

  const mutation = `
    mutation UpdateIssue($id: String!, $input: IssueUpdateInput!) {
      issueUpdate(id: $id, input: $input) {
        success
        issue {
          id
          identifier
          state {
            name
          }
        }
      }
    }
  `;

  return await linearGraphQL(
    mutation,
    { id: issueId, input: { stateId: state } },
    apiKey,
  );
};

const issueComment: ActionHandler = async (params) => {
  const apiKey = getLinearApiKey(params);
  const issueId = String(params.issue_id || "");
  const body = String(params.body || "");

  const mutation = `
    mutation CreateComment($input: CommentCreateInput!) {
      commentCreate(input: $input) {
        success
        comment {
          id
          body
        }
      }
    }
  `;

  return await linearGraphQL(mutation, { input: { issueId, body } }, apiKey);
};

export const linearConnector: ConnectorHandler = {
  actions: {
    "issue.create": issueCreate,
    "issue.update_state": issueUpdateState,
    "issue.comment": issueComment,
  },
};
