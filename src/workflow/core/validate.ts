import jsonataLib from "jsonata";
const jsonata =
  typeof jsonataLib === "function"
    ? jsonataLib
    : (jsonataLib as unknown as { default: typeof jsonataLib }).default;
import type {
  ValidationResult,
  ValidationError,
  Workflow,
  WorkflowNode,
} from "./types.ts";
import {
  isActionSupported,
  isEventSupported,
  getConnector,
} from "./registry.ts";

export function validateWorkflow(workflow: Workflow): ValidationResult {
  const errors: ValidationError[] = [];

  const nodes = workflow.nodes || [];
  const edges = workflow.edges || [];

  // Rule 1: Exactly 1 trigger node
  const triggers = nodes.filter((n) => n.type === "trigger");
  if (triggers.length === 0) {
    errors.push({
      rule: "trigger_count",
      message: "Workflow must have exactly one trigger node (found 0)",
      path: "nodes",
    });
  } else if (triggers.length > 1) {
    errors.push({
      rule: "trigger_count",
      message: `Workflow can only have one trigger node (found ${triggers.length})`,
      path: "nodes",
    });
  }

  // Rule 2: Unique node IDs
  const nodeMap = new Map<string, WorkflowNode>();
  const seenIds = new Set<string>();
  for (const node of nodes) {
    if (seenIds.has(node.id)) {
      errors.push({
        rule: "unique_node_ids",
        message: `Duplicate node ID detected: "${node.id}"`,
        nodeId: node.id,
        path: `nodes.${node.id}`,
      });
    } else {
      seenIds.add(node.id);
      nodeMap.set(node.id, node);
    }
  }

  // Rule 3: Valid edges (from and to exist)
  for (const edge of edges) {
    if (!nodeMap.has(edge.from)) {
      errors.push({
        rule: "valid_edge",
        message: `Edge references non-existent source node: "${edge.from}"`,
        edge: { from: edge.from, to: edge.to },
      });
    }
    if (!nodeMap.has(edge.to)) {
      errors.push({
        rule: "valid_edge",
        message: `Edge references non-existent target node: "${edge.to}"`,
        edge: { from: edge.from, to: edge.to },
      });
    }
    if (edge.from === edge.to) {
      errors.push({
        rule: "self_loop",
        message: `Edge cannot connect node "${edge.from}" to itself`,
        edge: { from: edge.from, to: edge.to },
      });
    }
  }

  // Rule 4: Cycle detection without loop bounds
  const adj = new Map<string, string[]>();
  for (const node of nodes) {
    adj.set(node.id, []);
  }
  for (const edge of edges) {
    if (nodeMap.has(edge.from) && nodeMap.has(edge.to)) {
      adj.get(edge.from)?.push(edge.to);
    }
  }

  const visited = new Set<string>();
  const inStack = new Set<string>();
  let hasCycle = false;

  function dfs(curr: string) {
    visited.add(curr);
    inStack.add(curr);

    const neighbors = adj.get(curr) || [];
    for (const nxt of neighbors) {
      if (!visited.has(nxt)) {
        dfs(nxt);
      } else if (inStack.has(nxt)) {
        hasCycle = true;
      }
    }

    inStack.delete(curr);
  }

  for (const node of nodes) {
    if (!visited.has(node.id)) {
      dfs(node.id);
    }
  }

  if (hasCycle) {
    const maxLoops = workflow.limits?.max_loops;
    if (maxLoops === undefined || maxLoops <= 0) {
      errors.push({
        rule: "unbounded_cycle",
        message:
          "Workflow contains cycles but [limits.max_loops] is not defined or is 0",
        path: "limits.max_loops",
      });
    }
  }

  // Rule 5: Reachability from trigger node
  if (triggers.length === 1) {
    const triggerId = triggers[0].id;
    const reachable = new Set<string>();
    const q = [triggerId];
    reachable.add(triggerId);

    while (q.length > 0) {
      const u = q.shift()!;
      const neighbors = adj.get(u) || [];
      for (const v of neighbors) {
        if (!reachable.has(v)) {
          reachable.add(v);
          q.push(v);
        }
      }
    }

    for (const node of nodes) {
      if (!reachable.has(node.id)) {
        errors.push({
          rule: "unreachable_node",
          message: `Node "${node.id}" is unreachable from trigger "${triggerId}"`,
          nodeId: node.id,
          path: `nodes.${node.id}`,
        });
      }
    }
  }

  // Rule 6: Validate JSONata expressions
  for (const node of nodes) {
    if (node.type === "llm") {
      if (!node.prompt?.trim()) {
        errors.push({
          rule: "llm_empty_prompt",
          message: `LLM node "${node.id}" has empty prompt`,
          nodeId: node.id,
          path: `nodes.${node.id}.prompt`,
        });
      } else {
        validateTemplatesInString(
          node.prompt,
          node.id,
          `nodes.${node.id}.prompt`,
          errors,
        );
      }
    }

    if (node.type === "const") {
      if (!node.values || Object.keys(node.values).length === 0) {
        errors.push({
          rule: "const_empty",
          message: `Const node "${node.id}" has no values defined`,
          nodeId: node.id,
          path: `nodes.${node.id}.values`,
        });
      }
    }

    if (node.type === "code") {
      if (!node.code?.trim()) {
        errors.push({
          rule: "code_empty",
          message: `Code node "${node.id}" has empty script`,
          nodeId: node.id,
          path: `nodes.${node.id}.code`,
        });
      } else if (
        !node.language ||
        node.language === "javascript" ||
        node.language === "js"
      ) {
        try {
          new Function(
            "$input",
            "trigger",
            "nodes",
            "item",
            "env",
            `async () => { ${node.code} }`,
          );
        } catch (err: unknown) {
          const msg = err instanceof Error ? err.message : String(err);
          errors.push({
            rule: "code_syntax_error",
            message: `JavaScript syntax error in node "${node.id}": ${msg}`,
            nodeId: node.id,
            path: `nodes.${node.id}.code`,
          });
        }
      }
    }

    if (node.type === "condition") {
      try {
        jsonata(node.expr);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push({
          rule: "jsonata_syntax",
          message: `Condition node "${node.id}" has invalid JSONata expression: ${msg}`,
          nodeId: node.id,
          path: `nodes.${node.id}.expr`,
        });
      }
    }

    // Check templates in node prompts or fields
    if (node.type === "agent" && node.prompt) {
      validateTemplatesInString(
        node.prompt,
        node.id,
        `nodes.${node.id}.prompt`,
        errors,
      );
    }
    if (node.type === "action" && node.with) {
      for (const [k, v] of Object.entries(node.with)) {
        if (typeof v === "string") {
          validateTemplatesInString(
            v,
            node.id,
            `nodes.${node.id}.with.${k}`,
            errors,
          );
        }
      }
    }
  }

  for (const edge of edges) {
    if (edge.when && edge.when !== "true" && edge.when !== "false") {
      try {
        jsonata(edge.when);
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        errors.push({
          rule: "jsonata_syntax",
          message: `Edge ${edge.from} -> ${edge.to} has invalid JSONata "when" expression: ${msg}`,
          edge: { from: edge.from, to: edge.to },
          path: "edges.when",
        });
      }
    }
  }

  // Rule 7: Connector & Action schema validation
  for (const node of nodes) {
    if (node.type === "trigger") {
      const c = getConnector(node.connector);
      if (!c) {
        errors.push({
          rule: "unknown_connector",
          message: `Trigger references unknown connector: "${node.connector}"`,
          nodeId: node.id,
          path: `nodes.${node.id}.connector`,
        });
      } else if (!isEventSupported(node.connector, node.event)) {
        errors.push({
          rule: "unknown_event",
          message: `Trigger references unknown event "${node.event}" for connector "${node.connector}"`,
          nodeId: node.id,
          path: `nodes.${node.id}.event`,
        });
      }
    } else if (node.type === "action") {
      const c = getConnector(node.connector);
      if (!c) {
        errors.push({
          rule: "unknown_connector",
          message: `Action references unknown connector: "${node.connector}"`,
          nodeId: node.id,
          path: `nodes.${node.id}.connector`,
        });
      } else if (!isActionSupported(node.connector, node.action)) {
        errors.push({
          rule: "unknown_action",
          message: `Action references unknown action "${node.action}" for connector "${node.connector}"`,
          nodeId: node.id,
          path: `nodes.${node.id}.action`,
        });
      }
    }
  }

  return {
    valid: errors.length === 0,
    errors,
  };
}

function validateTemplatesInString(
  text: string,
  nodeId: string,
  fieldPath: string,
  errors: ValidationError[],
) {
  const matches = text.matchAll(/\{\{\s*([\s\S]*?)\s*\}\}/g);
  for (const match of matches) {
    const expr = match[1];
    try {
      jsonata(expr);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : String(err);
      errors.push({
        rule: "jsonata_template_syntax",
        message: `Invalid JSONata template "${match[0]}" in ${fieldPath}: ${msg}`,
        nodeId,
        path: fieldPath,
      });
    }
  }
}
