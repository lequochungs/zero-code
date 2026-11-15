import type {
  CuaContainerStatus,
  CuaExecResponse,
  CuaFrameResponse,
  CuaLifecycleAction,
} from "../workflow/core/cua-protocol";

async function request<T>(
  url: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const hasBody = options.body !== undefined;
  const response = await fetch(url, {
    method: options.method ?? "GET",
    body: hasBody ? JSON.stringify(options.body) : undefined,
    headers: hasBody ? { "Content-Type": "application/json" } : undefined,
  });

  if (!response.ok) {
    let message = `HTTP ${response.status}`;
    try {
      const body = (await response.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Keep fallback status message
    }
    throw new Error(message);
  }
  return (await response.json()) as T;
}

export function fetchCuaStatus(
  probe = true,
): Promise<{ status: CuaContainerStatus }> {
  return request(`/api/cua/status?probe=${probe ? "1" : "0"}`);
}

export function runCuaAction(
  action: CuaLifecycleAction,
  workspaceDir?: string,
): Promise<{ status: CuaContainerStatus }> {
  return request("/api/cua/action", {
    method: "POST",
    body: { action, workspaceDir },
  });
}

export function fetchCuaFrame(): Promise<CuaFrameResponse> {
  return request("/api/cua/frame");
}

export function execCuaCommand(
  command: string,
  timeoutSeconds = 60,
): Promise<CuaExecResponse> {
  return request("/api/cua/exec", {
    method: "POST",
    body: { command, timeout_seconds: timeoutSeconds },
  });
}
