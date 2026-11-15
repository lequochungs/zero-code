import React from "react";
import { fetchWorkspaceDiff, type WorkspaceDiff } from "#/api/workspaces";
import { DiffRow } from "./diff-row";

const CodeDiffView = React.lazy(
  () => import("#/components/features/monaco/code-diff-view"),
);

export interface FileDiffViewerProps {
  workspaceId: string;
  path: string;
  status: string;
  isExpanded: boolean;
  onToggle: () => void;
}

/**
 * Collapsible row that loads a file's change on demand and renders it in a
 * Monaco diff editor. Fetching only when expanded keeps a dirty tree with
 * dozens of files cheap to open.
 */
export function FileDiffViewer({
  workspaceId,
  path,
  status,
  isExpanded,
  onToggle,
}: FileDiffViewerProps) {
  const [diff, setDiff] = React.useState<WorkspaceDiff | null>(null);
  const [error, setError] = React.useState<string | null>(null);
  const [loading, setLoading] = React.useState(false);

  React.useEffect(() => {
    if (!isExpanded || diff) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchWorkspaceDiff(workspaceId, path)
      .then((data) => {
        if (!cancelled) setDiff(data);
      })
      .catch((loadError: unknown) => {
        if (cancelled) return;
        setError(
          loadError instanceof Error ? loadError.message : String(loadError),
        );
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [diff, isExpanded, path, workspaceId]);

  const unchanged =
    diff !== null && !diff.binary && diff.original === diff.modified;

  return (
    <DiffRow
      path={path}
      status={status}
      isExpanded={isExpanded}
      onToggle={onToggle}
      loading={loading}
    >
      {error ? (
        <p className="px-3 py-2 text-[11px] text-rose-400">{error}</p>
      ) : diff?.binary ? (
        <p className="px-3 py-2 text-[11px] text-neutral-500">
          Binary file — no text diff available.
        </p>
      ) : unchanged ? (
        <p className="px-3 py-2 text-[11px] text-neutral-500">
          No textual changes.
        </p>
      ) : diff ? (
        <div className="h-72 w-full border-t border-neutral-800">
          <React.Suspense
            fallback={
              <p className="px-3 py-2 text-[11px] text-neutral-500">
                Loading diff…
              </p>
            }
          >
            <CodeDiffView
              path={path}
              original={diff.original}
              modified={diff.modified}
            />
          </React.Suspense>
        </div>
      ) : null}
    </DiffRow>
  );
}
