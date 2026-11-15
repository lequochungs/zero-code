import type { ActionHandler, ConnectorHandler } from "./types.ts";

function getGithubToken(params: Record<string, unknown>): string {
  const token =
    (params.token as string) ||
    process.env.GITHUB_TOKEN ||
    process.env.GH_TOKEN ||
    "";
  return token;
}

async function githubFetch(
  endpoint: string,
  options: RequestInit,
  token: string,
): Promise<unknown> {
  const url = endpoint.startsWith("https://")
    ? endpoint
    : `https://api.github.com${endpoint}`;

  const headers: Record<string, string> = {
    Accept: "application/vnd.github.v3+json",
    "User-Agent": "zero-code/workflow-runner",
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(url, { ...options, headers });
  if (!res.ok) {
    const errorBody = await res.text();
    throw new Error(`GitHub API error (${res.status}): ${errorBody}`);
  }

  if (res.status === 204) return { success: true };
  return res.json();
}

const issueCreate: ActionHandler = async (params) => {
  const token = getGithubToken(params);
  const repo = String(params.repo || "");
  const title = String(params.title || "");
  const body = params.body ? String(params.body) : undefined;
  const labels = params.labels
    ? Array.isArray(params.labels)
      ? params.labels
      : String(params.labels)
          .split(",")
          .map((s) => s.trim())
    : undefined;

  const data = await githubFetch(
    `/repos/${repo}/issues`,
    {
      method: "POST",
      body: JSON.stringify({ title, body, labels }),
    },
    token,
  );
  return data;
};

const issueComment: ActionHandler = async (params) => {
  const token = getGithubToken(params);
  const repo = String(params.repo || "");
  const issueNumber = params.issue_number;
  const body = String(params.body || "");

  const data = await githubFetch(
    `/repos/${repo}/issues/${issueNumber}/comments`,
    {
      method: "POST",
      body: JSON.stringify({ body }),
    },
    token,
  );
  return data;
};

const labelAdd: ActionHandler = async (params) => {
  const token = getGithubToken(params);
  const repo = String(params.repo || "");
  const issueNumber = params.issue_number;
  const label = params.label;
  const labels = Array.isArray(label) ? label : [String(label)];

  const data = await githubFetch(
    `/repos/${repo}/issues/${issueNumber}/labels`,
    {
      method: "POST",
      body: JSON.stringify({ labels }),
    },
    token,
  );
  return data;
};

const pullRequestCreate: ActionHandler = async (params) => {
  const token = getGithubToken(params);
  const repo = String(params.repo || "");
  const title = String(params.title || "");
  const head = String(params.head || "");
  const base = String(params.base || "main");
  const body = params.body ? String(params.body) : undefined;
  const draft = Boolean(params.draft);

  const data = await githubFetch(
    `/repos/${repo}/pulls`,
    {
      method: "POST",
      body: JSON.stringify({ title, head, base, body, draft }),
    },
    token,
  );
  return data;
};

const pullRequestReview: ActionHandler = async (params) => {
  const token = getGithubToken(params);
  const repo = String(params.repo || "");
  const pullNumber = params.pull_number;
  const event = String(params.event || "APPROVE");
  const body = params.body ? String(params.body) : undefined;

  const data = await githubFetch(
    `/repos/${repo}/pulls/${pullNumber}/reviews`,
    {
      method: "POST",
      body: JSON.stringify({ event, body }),
    },
    token,
  );
  return data;
};

const pullRequestMerge: ActionHandler = async (params) => {
  const token = getGithubToken(params);
  const repo = String(params.repo || "");
  const pullNumber = params.pull_number;
  const mergeMethod = String(params.merge_method || "squash");

  const data = await githubFetch(
    `/repos/${repo}/pulls/${pullNumber}/merge`,
    {
      method: "PUT",
      body: JSON.stringify({ merge_method: mergeMethod }),
    },
    token,
  );
  return data;
};

export const githubConnector: ConnectorHandler = {
  actions: {
    "issue.create": issueCreate,
    "issue.comment": issueComment,
    "label.add": labelAdd,
    "pull_request.create": pullRequestCreate,
    "pull_request.review": pullRequestReview,
    "pull_request.merge": pullRequestMerge,
  },
};
