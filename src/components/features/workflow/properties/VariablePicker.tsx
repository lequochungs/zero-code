import React, { useState } from "react";
import { Braces } from "lucide-react";
import type { WorkflowNode } from "../../../../workflow/core/types";

interface VariablePickerProps {
  nodes: WorkflowNode[];
  onSelectVariable: (variable: string) => void;
}

export function VariablePicker({
  nodes,
  onSelectVariable,
}: VariablePickerProps) {
  const [open, setOpen] = useState(false);

  const variables: { label: string; value: string; desc: string }[] = [
    {
      label: "trigger.data",
      value: "trigger.data",
      desc: "Full trigger event payload",
    },
    {
      label: "trigger.data.identifier",
      value: "trigger.data.identifier",
      desc: "Issue / item key",
    },
    {
      label: "trigger.data.title",
      value: "trigger.data.title",
      desc: "Issue or PR title",
    },
    {
      label: "trigger.data.body",
      value: "trigger.data.body",
      desc: "Description or text",
    },
  ];

  for (const node of nodes) {
    if (node.type === "workspace" || node.type === "worktree") {
      for (const key of node.type === "workspace"
        ? ["cwd", "repository", "base_branch"]
        : ["cwd", "branch", "base_commit", "base_branch"]) {
        variables.push({
          label: `nodes.${node.id}.output.${key}`,
          value: `nodes.${node.id}.output.${key}`,
          desc: `${key} from ${node.name || node.id}`,
        });
      }
    } else if (node.type === "agent") {
      variables.push({
        label: `nodes.${node.id}.output.status`,
        value: `nodes.${node.id}.output.status`,
        desc: `Status of agent ${node.id}`,
      });
      variables.push({
        label: `nodes.${node.id}.output.summary`,
        value: `nodes.${node.id}.output.summary`,
        desc: `Summary message from agent ${node.id}`,
      });
    } else if (node.type === "action") {
      variables.push({
        label: `nodes.${node.id}.output`,
        value: `nodes.${node.id}.output`,
        desc: `Result of action ${node.id}`,
      });
    } else if (node.type === "llm") {
      for (const [key, desc] of [
        ["text", "Generated text"],
        ["data", "Structured model output"],
        ["model", "Model used by the request"],
        ["summary", "Short model summary"],
      ]) {
        variables.push({
          label: `nodes.${node.id}.output.${key}`,
          value: `nodes.${node.id}.output.${key}`,
          desc: `${desc} from ${node.name || node.id}`,
        });
      }
    } else if (node.type === "const") {
      for (const key of Object.keys(node.values || {})) {
        variables.push({
          label: `nodes.${node.id}.output.${key}`,
          value: `nodes.${node.id}.output.${key}`,
          desc: `Constant ${key} from ${node.name || node.id}`,
        });
      }
    } else if (node.type === "condition") {
      variables.push({
        label: `nodes.${node.id}.output.result`,
        value: `nodes.${node.id}.output.result`,
        desc: `Boolean result of ${node.name || node.id}`,
      });
    } else if (node.type === "end") {
      variables.push({
        label: `nodes.${node.id}.output`,
        value: `nodes.${node.id}.output`,
        desc: `Result returned by workflow ${node.name || node.id}`,
      });
    }
  }

  return (
    <div className="relative inline-block">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1 rounded bg-neutral-800 px-2 py-1 text-xs text-neutral-300 hover:bg-neutral-700"
        title="Insert Variable"
      >
        <Braces className="h-3.5 w-3.5 text-sky-400" />
        <span>Insert Var</span>
      </button>

      {open && (
        <div className="absolute right-0 top-full z-50 mt-1 w-64 rounded-lg border border-neutral-700 bg-neutral-900 p-2 shadow-xl">
          <div className="mb-1.5 text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
            Available Variables
          </div>
          <div className="max-h-48 space-y-1 overflow-y-auto">
            {variables.map((v) => (
              <button
                key={v.value}
                type="button"
                onClick={() => {
                  onSelectVariable(`{{ ${v.value} }}`);
                  setOpen(false);
                }}
                className="w-full text-left rounded p-1.5 hover:bg-neutral-800"
              >
                <div className="font-mono text-xs text-sky-400">{v.label}</div>
                <div className="text-[10px] text-neutral-400">{v.desc}</div>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
