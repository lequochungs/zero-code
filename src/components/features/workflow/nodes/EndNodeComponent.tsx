import React from "react";
import type { NodeProps } from "@xyflow/react";
import { CheckCircle2 } from "lucide-react";
import { BaseNodeShell } from "./BaseNodeShell";
import type { EndNode } from "../../../../workflow/core/types";

export function EndNodeComponent(props: NodeProps) {
  const data = props.data as unknown as EndNode & { _status?: string };

  return (
    <BaseNodeShell
      id={props.id}
      selected={props.selected}
      title={data.name || "End"}
      subtitle={`Status: ${data.status || "success"}`}
      badge="STOP"
      icon={<CheckCircle2 className="h-3.5 w-3.5" />}
      accentColor="#64748b"
      hasInput={true}
      hasOutput={false}
      status={
        data._status as
          "pending" | "running" | "succeeded" | "failed" | "waiting" | undefined
      }
    >
      <div className="rounded bg-neutral-950/60 p-1.5 font-mono text-[11px] text-neutral-400">
        Workflow terminates
      </div>
    </BaseNodeShell>
  );
}
