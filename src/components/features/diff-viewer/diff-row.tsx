import type { ReactNode } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileDiff,
  FileMinus,
  FilePlus,
  FileQuestion,
} from "lucide-react";
import { cn } from "#/utils/utils";
import { AccordionPanel } from "./accordion-panel";
import { LoadingSpinner } from "./loading-spinner";

export const DIFF_STATUS_STYLES: Record<
  string,
  { label: string; className: string }
> = {
  A: { label: "A", className: "text-emerald-400" },
  "??": { label: "U", className: "text-emerald-400" },
  M: { label: "M", className: "text-amber-300" },
  D: { label: "D", className: "text-rose-400" },
  R: { label: "R", className: "text-sky-300" },
};

export function diffStatusStyles(status: string) {
  return (
    DIFF_STATUS_STYLES[status] ?? {
      label: status.slice(0, 1) || "?",
      className: "text-neutral-400",
    }
  );
}

function statusIcon(status: string) {
  switch (status) {
    case "A":
    case "??":
      return <FilePlus className="h-3.5 w-3.5" />;
    case "D":
      return <FileMinus className="h-3.5 w-3.5" />;
    case "M":
      return <FileDiff className="h-3.5 w-3.5" />;
    default:
      return <FileQuestion className="h-3.5 w-3.5" />;
  }
}

export interface DiffRowProps {
  path: string;
  status: string;
  isExpanded: boolean;
  onToggle: () => void;
  /** Swaps the status icon for a spinner while the diff loads. */
  loading?: boolean;
  /** Rendered below the header; mount it only when expanded if it is costly. */
  children?: ReactNode;
}

/**
 * Header row shared by every diff list: status badge, path, chevron, and the
 * height-animated body. Each list owns how (and when) the body is loaded.
 */
export function DiffRow({
  path,
  status,
  isExpanded,
  onToggle,
  loading = false,
  children,
}: DiffRowProps) {
  const badge = diffStatusStyles(status);

  return (
    <div
      data-testid="file-diff-viewer-outer"
      className="flex w-full flex-col border-b border-neutral-800/80"
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={isExpanded}
        className="flex h-9 items-center gap-2 px-3 text-left hover:bg-neutral-900"
      >
        <span
          className={cn(
            "inline-flex w-4 shrink-0 items-center justify-center",
            badge.className,
          )}
          aria-hidden
        >
          {loading ? (
            <LoadingSpinner className="h-3 w-3" />
          ) : (
            statusIcon(status)
          )}
        </span>
        <span className="min-w-0 flex-1 truncate text-xs text-neutral-200">
          {path}
        </span>
        <span className={cn("font-mono text-[10px]", badge.className)}>
          {badge.label}
        </span>
        {isExpanded ? (
          <ChevronDown className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
        ) : (
          <ChevronRight className="h-3.5 w-3.5 shrink-0 text-neutral-500" />
        )}
      </button>

      <AccordionPanel open={isExpanded}>{children}</AccordionPanel>
    </div>
  );
}
