import { parse as parseTomlRaw } from "smol-toml";
import { WorkflowSchema } from "./schema.ts";
import type { Workflow } from "./types.ts";

export function parseToml(tomlContent: string): Workflow {
  if (!tomlContent || typeof tomlContent !== "string") {
    throw new Error("TOML content must be a non-empty string");
  }

  let raw: unknown;
  try {
    raw = parseTomlRaw(tomlContent);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`Failed to parse TOML syntax: ${message}`);
  }

  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    throw new Error("Invalid workflow TOML: expected top-level table");
  }

  const rawObj = raw as Record<string, unknown>;

  // Ensure default arrays if missing
  if (!Array.isArray(rawObj.nodes)) {
    rawObj.nodes = [];
  }
  if (!Array.isArray(rawObj.edges)) {
    rawObj.edges = [];
  }

  return WorkflowSchema.parse(rawObj) as Workflow;
}
