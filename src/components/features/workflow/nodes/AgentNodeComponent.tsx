import React from "react";
import type { NodeProps } from "@xyflow/react";
import { Bot } from "lucide-react";
import { BaseNodeShell } from "./BaseNodeShell";
import type { AgentNode } from "../../../../workflow/core/types";

export function AgentNodeComponent(props: NodeProps) {
  const data = props.data as unknown as AgentNode & { _status?: string };

  const badge =
    data.computer_use === "container"
      ? "CUA VM"
      : data.workspace === "worktree"
        ? "WORKTREE"
        : "CURRENT";

  return (
    <BaseNodeShell
      id={props.id}
      selected={props.selected}
      title={data.name || "Agent Step"}
      subtitle={`Agent: ${data.provider || "codex"}`}
      badge={badge}
      icon={<Bot className="h-3.5 w-3.5" />}
      accentColor="#8b5cf6"
      hasInput={true}
      hasOutput={true}
      status={
        data._status as
          "pending" | "running" | "succeeded" | "failed" | "waiting" | undefined
      }
    >
      <div className="line-clamp-2 rounded bg-neutral-950/60 p-1.5 text-[11px] text-neutral-300">
        {data.prompt || "No prompt specified"}
      </div>
    </BaseNodeShell>
  );
}
