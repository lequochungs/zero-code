import React from "react";
import type { NodeProps } from "@xyflow/react";
import { Zap } from "lucide-react";
import { BaseNodeShell } from "./BaseNodeShell";
import type { ActionNode } from "../../../../workflow/core/types";

export function ActionNodeComponent(props: NodeProps) {
  const data = props.data as unknown as ActionNode & { _status?: string };

  return (
    <BaseNodeShell
      id={props.id}
      selected={props.selected}
      title={data.name || `Action (${data.connector})`}
      subtitle={data.action}
      badge="DO"
      icon={<Zap className="h-3.5 w-3.5" />}
      accentColor="#06b6d4"
      hasInput={true}
      hasOutput={true}
      status={
        data._status as
          "pending" | "running" | "succeeded" | "failed" | "waiting" | undefined
      }
    >
      <div className="rounded bg-neutral-950/60 p-1.5 font-mono text-[11px] text-neutral-300">
        {data.connector}.{data.action}
      </div>
    </BaseNodeShell>
  );
}
