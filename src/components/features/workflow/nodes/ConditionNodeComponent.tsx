import React from "react";
import type { NodeProps } from "@xyflow/react";
import { GitBranch } from "lucide-react";
import { BaseNodeShell } from "./BaseNodeShell";
import type { ConditionNode } from "../../../../workflow/core/types";

export function ConditionNodeComponent(props: NodeProps) {
  const data = props.data as unknown as ConditionNode & { _status?: string };

  return (
    <BaseNodeShell
      id={props.id}
      selected={props.selected}
      title={data.name || "Condition"}
      subtitle="Evaluate JSONata"
      badge="IF"
      icon={<GitBranch className="h-3.5 w-3.5" />}
      accentColor="#f59e0b"
      hasInput={true}
      hasOutput={true}
      status={
        data._status as
          "pending" | "running" | "succeeded" | "failed" | "waiting" | undefined
      }
    >
      <div className="truncate rounded bg-neutral-950/60 p-1.5 font-mono text-[11px] text-amber-200/90">
        {data.expr || "expr..."}
      </div>
    </BaseNodeShell>
  );
}
