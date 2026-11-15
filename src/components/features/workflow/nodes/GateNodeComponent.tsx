import React from "react";
import type { NodeProps } from "@xyflow/react";
import { UserCheck } from "lucide-react";
import { BaseNodeShell } from "./BaseNodeShell";
import type { GateNode } from "../../../../workflow/core/types";

export function GateNodeComponent(props: NodeProps) {
  const data = props.data as unknown as GateNode & { _status?: string };

  return (
    <BaseNodeShell
      id={props.id}
      selected={props.selected}
      title={data.name || "Approval Gate"}
      subtitle={`Channel: ${data.channel || "inbox"}`}
      badge="GATE"
      icon={<UserCheck className="h-3.5 w-3.5" />}
      accentColor="#ec4899"
      hasInput={true}
      hasOutput={true}
      status={
        data._status as
          "pending" | "running" | "succeeded" | "failed" | "waiting" | undefined
      }
    >
      <div className="line-clamp-2 rounded bg-neutral-950/60 p-1.5 text-[11px] text-neutral-300">
        {data.prompt || "Approval required to proceed"}
      </div>
    </BaseNodeShell>
  );
}
