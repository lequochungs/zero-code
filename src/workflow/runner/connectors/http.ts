import type { ActionHandler } from "./types.ts";

export const httpRequestAction: ActionHandler = async (params) => {
  const url = String(params.url || "");
  if (!url) {
    throw new Error("HTTP request requires a valid url parameter");
  }

  const method = String(params.method || "GET").toUpperCase();
  const headers = (params.headers as Record<string, string>) || {};
  let body: BodyInit | undefined;

  if (params.body !== undefined && method !== "GET" && method !== "HEAD") {
    if (typeof params.body === "string") {
      body = params.body;
    } else {
      body = JSON.stringify(params.body);
      if (!headers["Content-Type"] && !headers["content-type"]) {
        headers["Content-Type"] = "application/json";
      }
    }
  }

  const response = await fetch(url, {
    method,
    headers,
    body,
  });

  const contentType = response.headers.get("content-type") || "";
  let data: unknown;
  if (contentType.includes("application/json")) {
    try {
      data = await response.json();
    } catch {
      data = await response.text();
    }
  } else {
    data = await response.text();
  }

  return {
    status: response.status,
    statusText: response.statusText,
    ok: response.ok,
    headers: Object.fromEntries(response.headers.entries()),
    data,
  };
};
