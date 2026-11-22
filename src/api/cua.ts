import type {
  CuaContainerStatus,
  CuaDesktop,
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
  desktop: CuaDesktop = "primary",
): Promise<{ status: CuaContainerStatus }> {
  return request(
    `/api/cua/status?probe=${probe ? "1" : "0"}&desktop=${desktop}`,
  );
}

export function runCuaAction(
  action: CuaLifecycleAction,
  workspaceDir?: string,
  desktop: CuaDesktop = "primary",
): Promise<{ status: CuaContainerStatus }> {
  return request("/api/cua/action", {
    method: "POST",
    body: { action, workspaceDir, desktop },
  });
}

export function fetchCuaFrame(
  desktop: CuaDesktop = "primary",
): Promise<CuaFrameResponse> {
  return request(`/api/cua/frame?desktop=${desktop}`);
}

export function execCuaCommand(
  command: string,
  timeoutSeconds = 60,
  desktop: CuaDesktop = "primary",
): Promise<CuaExecResponse> {
  return request("/api/cua/exec", {
    method: "POST",
    body: { command, timeout_seconds: timeoutSeconds, desktop },
  });
}
