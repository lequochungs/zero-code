import { stringify as stringifyTomlRaw } from "smol-toml";
import type { Workflow } from "./types.ts";

export function toToml(workflow: Workflow): string {
  // We format with top-level fields first, then item/limits, then nodes, then edges
  const outObj: Record<string, unknown> = {
    schema: workflow.schema || "zero-code/workflow@1",
    id: workflow.id,
    name: workflow.name,
    enabled: workflow.enabled ?? true,
  };

  if (workflow.item) {
    outObj.item = {
      key: workflow.item.key,
      concurrency: workflow.item.concurrency || "skip",
    };
  }

  if (workflow.limits) {
    const limits: Record<string, unknown> = {};
    if (workflow.limits.max_run_minutes !== undefined) {
      limits.max_run_minutes = workflow.limits.max_run_minutes;
    }
    if (workflow.limits.max_loops !== undefined) {
      limits.max_loops = workflow.limits.max_loops;
    }
    if (Object.keys(limits).length > 0) {
      outObj.limits = limits;
    }
  }

  // Preserve nodes array
  outObj.nodes = (workflow.nodes || []).map((node) => {
    const nodeObj: Record<string, unknown> = {
      id: node.id,
      type: node.type,
    };
    if (node.name) nodeObj.name = node.name;

    for (const [key, val] of Object.entries(node)) {
      if (key !== "id" && key !== "type" && key !== "name" && key !== "ui") {
        nodeObj[key] = val;
      }
    }

    if (node.ui) {
      nodeObj.ui = { x: node.ui.x, y: node.ui.y };
    }

    return nodeObj;
  });

  // Preserve edges array
  outObj.edges = (workflow.edges || []).map((edge) => {
    const edgeObj: Record<string, unknown> = {
      from: edge.from,
      to: edge.to,
    };
    if (edge.when) edgeObj.when = edge.when;
    if (edge.sourceHandle) edgeObj.sourceHandle = edge.sourceHandle;
    if (edge.targetHandle) edgeObj.targetHandle = edge.targetHandle;
    return edgeObj;
  });

  return stringifyTomlRaw(outObj);
}
