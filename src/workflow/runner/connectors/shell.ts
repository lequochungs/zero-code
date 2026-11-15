import { spawn } from "node:child_process";
import type { ActionHandler } from "./types.ts";

export const shellExecAction: ActionHandler = async (params) => {
  const command = String(params.command || "");
  if (!command) {
    throw new Error("Shell action requires a valid command");
  }

  const cwd = (params.cwd as string) || process.cwd();
  const timeoutMs = (Number(params.timeout_seconds) || 60) * 1000;
  const customEnv = (params.env as Record<string, string>) || {};

  return new Promise((resolve, reject) => {
    const child = spawn(command, {
      shell: true,
      cwd,
      env: { ...process.env, ...customEnv },
    });

    let stdout = "";
    let stderr = "";

    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });

    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });

    const timer = setTimeout(() => {
      child.kill("SIGTERM");
      reject(new Error(`Command timed out after ${timeoutMs}ms: "${command}"`));
    }, timeoutMs);

    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({
        command,
        exitCode: code ?? 0,
        stdout: stdout.trim(),
        stderr: stderr.trim(),
        ok: code === 0,
      });
    });

    child.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });
};
