import { useState } from "react";
import { FileDiffViewer } from "./file-diff-viewer";

export interface DiffChangeListItem {
  path: string;
  status: string;
}

export interface DiffChangeListProps {
  workspaceId: string;
  changes: DiffChangeListItem[];
}

/**
 * Single-open accordion of file diffs: expanding one path collapses the
 * previously open one, so only one Monaco instance is mounted at a time.
 */
export function DiffChangeList({ workspaceId, changes }: DiffChangeListProps) {
  const [expandedPath, setExpandedPath] = useState<string | null>(null);

  return (
    <div data-testid="diff-change-list" className="flex w-full flex-col">
      {changes.map((change) => (
        <FileDiffViewer
          key={change.path}
          workspaceId={workspaceId}
          path={change.path}
          status={change.status}
          isExpanded={expandedPath === change.path}
          onToggle={() =>
            setExpandedPath((previous) =>
              previous === change.path ? null : change.path,
            )
          }
        />
      ))}
    </div>
  );
}
