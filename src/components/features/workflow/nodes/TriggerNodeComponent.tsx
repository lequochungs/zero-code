import React from "react";
import type { NodeProps } from "@xyflow/react";
import { Play } from "lucide-react";
import { BaseNodeShell } from "./BaseNodeShell";
import type { TriggerNode } from "../../../../workflow/core/types";

export function TriggerNodeComponent(props: NodeProps) {
  const data = props.data as unknown as TriggerNode & { _status?: string };

  return (
    <BaseNodeShell
      id={props.id}
      selected={props.selected}
      title={data.name || `Trigger (${data.connector})`}
      subtitle={data.event}
      badge="ENTRY"
      icon={<Play className="h-3.5 w-3.5" />}
      accentColor="#10b981"
      hasInput={false}
      hasOutput={true}
      status={
        data._status as
          "pending" | "running" | "succeeded" | "failed" | "waiting" | undefined
      }
    >
      <div className="rounded bg-neutral-950/60 p-1.5 font-mono text-[11px] text-neutral-300">
        {data.connector} → {data.event}
      </div>
    </BaseNodeShell>
  );
}
