import type { ConnectorHandler } from "./types.ts";
import {
  callCuaTool,
  captureCuaFrame,
  execInCuaContainer,
} from "../cua/container.ts";

export const cuaConnector: ConnectorHandler = {
  actions: {
    "desktop.screenshot": async () => {
      if (process.env.WORKFLOW_AGENT_SIMULATE === "1") {
        return {
          simulated: true,
          format: "png",
          viewerUrl: "http://127.0.0.1:6080/vnc.html",
        };
      }
      const frame = await captureCuaFrame();
      return {
        format: frame.format,
        capturedAt: frame.capturedAt,
        viewerUrl: frame.viewerUrl,
        pngLength: frame.png.length,
      };
    },
    "desktop.click": async (params) => {
      const x = Number(params.x ?? 0);
      const y = Number(params.y ?? 0);
      const button = String(params.button ?? "left");
      if (process.env.WORKFLOW_AGENT_SIMULATE === "1") {
        return { simulated: true, clicked: { x, y, button } };
      }
      const result = await callCuaTool("click", { x, y, button });
      return { clicked: { x, y, button }, result };
    },
    "desktop.type_text": async (params) => {
      const text = String(params.text ?? "");
      if (process.env.WORKFLOW_AGENT_SIMULATE === "1") {
        return { simulated: true, typed: text };
      }
      const result = await callCuaTool("type_text", { text });
      return { typed: text, result };
    },
    "desktop.exec": async (params) => {
      const command = String(params.command ?? "");
      const timeoutSeconds = Number(params.timeout_seconds ?? 60);
      if (process.env.WORKFLOW_AGENT_SIMULATE === "1") {
        return { simulated: true, exitCode: 0, stdout: command, stderr: "" };
      }
      return execInCuaContainer(command, timeoutSeconds);
    },
  },
};
