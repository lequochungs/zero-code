import type { ReactNode } from "react";
import { cn } from "#/utils/utils";

interface AccordionPanelProps {
  open: boolean;
  children: ReactNode;
  testId?: string;
  className?: string;
}

/**
 * Height-animated expand/collapse wrapper for diff rows.
 *
 * Uses the `grid-template-rows: 0fr → 1fr` trick instead of a measured
 * height, so the content can grow when the diff editor finishes laying
 * out without a re-measure pass.
 */
export function AccordionPanel({
  open,
  children,
  testId,
  className,
}: AccordionPanelProps) {
  return (
    <div
      data-testid={testId}
      data-open={open}
      className={cn(
        "grid transition-[grid-template-rows,opacity] duration-200 ease-in-out motion-reduce:transition-none",
        open ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
      )}
      aria-hidden={!open}
    >
      <div className={cn("overflow-hidden", className)}>{children}</div>
    </div>
  );
}
