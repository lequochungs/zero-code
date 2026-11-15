import { ShieldAlert } from "lucide-react";
import type { AgentPermissionRequestMessage } from "#/workflow/core/agent-protocol";

export interface PermissionCardProps {
  request: AgentPermissionRequestMessage;
  onAnswer: (requestId: string, optionId?: string) => void;
}

/** The agent is asking to run a tool; the user has to pick an option. */
export function PermissionCard({ request, onAnswer }: PermissionCardProps) {
  return (
    <div
      className="rounded-xl border border-amber-500/30 bg-amber-500/5 p-3"
      data-testid="chat-permission"
    >
      <div className="flex items-center gap-1.5 text-xs font-medium text-amber-200">
        <ShieldAlert className="h-3.5 w-3.5" aria-hidden />
        <span>{request.title ?? "The agent wants to run a tool"}</span>
      </div>
      <div className="mt-2.5 flex flex-wrap gap-2">
        {request.options.map((option) => (
          <button
            key={option.optionId}
            type="button"
            onClick={() => onAnswer(request.requestId, option.optionId)}
            className="cursor-pointer rounded-lg border border-neutral-700 bg-neutral-800/80 px-2.5 py-1 text-[11px] text-neutral-100 hover:border-emerald-500/40 hover:bg-neutral-800"
          >
            {option.name}
          </button>
        ))}
        <button
          type="button"
          onClick={() => onAnswer(request.requestId)}
          className="cursor-pointer rounded-lg border border-rose-500/40 px-2.5 py-1 text-[11px] text-rose-300 hover:bg-rose-500/10"
        >
          Deny
        </button>
      </div>
    </div>
  );
}
