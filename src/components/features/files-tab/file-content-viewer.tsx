import React, { useEffect, useState } from "react";
import { MarkdownRenderer } from "#/components/features/markdown/markdown-renderer";
import { isMarkdownFilePath } from "#/utils/is-markdown-file-path";
import { cn } from "#/utils/utils";
import {
  fetchWorkspaceFile,
  type WorkspaceFilePreview,
} from "#/api/workspaces";

const CodeEditorView = React.lazy(
  () => import("#/components/features/monaco/code-editor-view"),
);

export type FileViewMode = "rich" | "plain";

interface FileContentViewerProps {
  workspaceId: string;
  path: string;
  viewMode: FileViewMode;
  /** Bump to force a refetch (workspace refresh, agent edits). */
  reloadToken?: number;
}

// Document formats we cannot preview inline. The label doubles as the
// allow-list and feeds a format-named message instead of a generic "binary".
const UNPREVIEWABLE_DOCUMENTS: Record<string, string> = {
  pptx: "PowerPoint",
  ppt: "PowerPoint",
  docx: "Word",
  doc: "Word",
  xlsx: "Excel",
  xls: "Excel",
};

function extensionOf(path: string): string {
  const index = path.lastIndexOf(".");
  return index === -1 ? "" : path.slice(index + 1).toLowerCase();
}

function Placeholder({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex h-full items-center justify-center p-6 text-center text-[11px] text-neutral-500">
      {children}
    </div>
  );
}

/**
 * Renders one workspace file: Markdown gets a rich preview, images are
 * inlined from a data URL, and everything else opens read-only in Monaco.
 */
export function FileContentViewer({
  workspaceId,
  path,
  viewMode,
  reloadToken = 0,
}: FileContentViewerProps) {
  const [file, setFile] = useState<WorkspaceFilePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    fetchWorkspaceFile(workspaceId, path)
      .then((data) => {
        if (!cancelled) setFile(data);
      })
      .catch((loadError: unknown) => {
        if (cancelled) return;
        setFile(null);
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
  }, [workspaceId, path, reloadToken]);

  if (loading && !file) return <Placeholder>Loading…</Placeholder>;
  if (error) return <Placeholder>{error}</Placeholder>;
  if (!file) return <Placeholder>No file selected.</Placeholder>;

  if (file.kind === "image" && file.dataUrl) {
    return (
      <div className="flex h-full w-full items-center justify-center overflow-auto bg-neutral-950 p-4">
        <img
          src={file.dataUrl}
          alt={file.path}
          className="max-h-full max-w-full object-contain"
        />
      </div>
    );
  }

  if (file.kind === "binary") {
    const documentLabel = UNPREVIEWABLE_DOCUMENTS[extensionOf(path)];
    return (
      <Placeholder>
        {documentLabel
          ? `${documentLabel} documents cannot be previewed here.`
          : "This binary file cannot be previewed."}
      </Placeholder>
    );
  }

  if (viewMode === "rich" && isMarkdownFilePath(path)) {
    return (
      <div className="h-full w-full overflow-auto bg-neutral-950">
        <div className="prose prose-sm prose-invert max-w-none px-5 py-4">
          <MarkdownRenderer
            content={file.content}
            includeStandard
            includeHeadings
          />
        </div>
      </div>
    );
  }

  return (
    <div className="h-full w-full overflow-hidden bg-neutral-950">
      <React.Suspense fallback={<Placeholder>Loading editor…</Placeholder>}>
        <CodeEditorView path={path} value={file.content} />
      </React.Suspense>
      {file.truncated ? (
        <p
          className={cn(
            "border-t border-neutral-800 px-3 py-1 text-[10px] text-amber-300/80",
          )}
        >
          Preview truncated to 512 KB.
        </p>
      ) : null}
    </div>
  );
}
