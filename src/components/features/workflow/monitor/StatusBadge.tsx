import {
  CheckCircle2,
  CircleDashed,
  Loader2,
  Timer,
  XCircle,
} from "lucide-react";
import { cn } from "#/utils/utils";
import {
  RUN_STATUS_META,
  STEP_STATUS_META,
  type StatusMeta,
} from "./monitor-format";
import type { RunStatus, StepStatus } from "#/workflow/client/api";

function StatusIcon({
  status,
  className,
}: {
  status: RunStatus | StepStatus;
  className?: string;
}) {
  switch (status) {
    case "running":
      return <Loader2 className={cn("animate-spin", className)} />;
    case "succeeded":
      return <CheckCircle2 className={className} />;
    case "failed":
      return <XCircle className={className} />;
    case "waiting":
      return <Timer className={className} />;
    case "cancelled":
      return <XCircle className={className} />;
    default:
      return <CircleDashed className={className} />;
  }
}

export function metaFor(status: RunStatus | StepStatus): StatusMeta {
  if (status in RUN_STATUS_META) return RUN_STATUS_META[status as RunStatus];
  return STEP_STATUS_META[status as StepStatus];
}

export function StatusBadge({
  status,
  size = "sm",
  className,
}: {
  status: RunStatus | StepStatus;
  size?: "sm" | "xs";
  className?: string;
}) {
  const meta = metaFor(status);
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full border font-medium tracking-wide",
        size === "sm" ? "px-2.5 py-1 text-[11px]" : "px-2 py-0.5 text-[10px]",
        meta.chip,
        className,
      )}
    >
      <StatusIcon status={status} className="h-3 w-3 shrink-0" />
      {meta.label}
    </span>
  );
}

export function StatusDot({
  status,
  pulse = false,
  className,
}: {
  status: RunStatus | StepStatus;
  pulse?: boolean;
  className?: string;
}) {
  const meta = metaFor(status);
  return (
    <span className={cn("relative flex h-2.5 w-2.5 shrink-0", className)}>
      {pulse ? (
        <span
          className={cn(
            "absolute inline-flex h-full w-full animate-ping rounded-full opacity-60",
            meta.dot,
          )}
        />
      ) : null}
      <span
        className={cn(
          "relative inline-flex h-2.5 w-2.5 rounded-full",
          meta.dot,
        )}
      />
    </span>
  );
}
