import React, { useState } from "react";
import type { AgentFileChange } from "#/utils/agent-changes";
import { DiffRow } from "./diff-row";

const CodeDiffView = React.lazy(
  () => import("#/components/features/monaco/code-diff-view"),
);

function ChangeBody({ change }: { change: AgentFileChange }) {
  if (!change.hasDiff) {
    return (
      <p className="px-3 py-2 text-[11px] text-neutral-500">
        {change.status === "D"
          ? "The agent deleted this file but streamed no content for it."
          : "The agent reported this file without streaming a diff for it."}
      </p>
    );
  }
  if (change.original === change.modified) {
    return (
      <p className="px-3 py-2 text-[11px] text-neutral-500">
        No textual changes.
      </p>
    );
  }
  return (
    <div className="h-72 w-full border-t border-neutral-800">
      <React.Suspense
        fallback={
          <p className="px-3 py-2 text-[11px] text-neutral-500">
            Loading diff…
          </p>
        }
      >
        <CodeDiffView
          path={change.path}
          original={change.original}
          modified={change.modified}
        />
      </React.Suspense>
    </div>
  );
}

export interface AgentChangeListProps {
  changes: AgentFileChange[];
}

/**
 * Single-open accordion of the files the agent edited.
 *
 * The before/after text comes from the agent's own tool calls, so the list
 * shows exactly what happened in the turn — not whatever git happens to have
 * in the working tree — and keeps only one Monaco instance mounted.
 */
export function AgentChangeList({ changes }: AgentChangeListProps) {
  const [expandedPath, setExpandedPath] = useState<string | null>(null);

  return (
    <div data-testid="agent-change-list" className="flex w-full flex-col">
      {changes.map((change) => (
        <DiffRow
          key={change.path}
          path={change.path}
          status={change.status}
          isExpanded={expandedPath === change.path}
          onToggle={() =>
            setExpandedPath((previous) =>
              previous === change.path ? null : change.path,
            )
          }
        >
          {/* Monaco is expensive: mount the body only for the open row. */}
          {expandedPath === change.path ? <ChangeBody change={change} /> : null}
        </DiffRow>
      ))}
    </div>
  );
}
