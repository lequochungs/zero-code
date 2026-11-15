import { DiffEditor, type BeforeMount } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { getLanguageFromPath } from "#/utils/get-language-from-path";
import { ZERO_CODE_THEME, defineThemes } from "./monaco-setup";

const SHARED_OPTIONS: editor.IDiffEditorConstructionOptions = {
  readOnly: true,
  automaticLayout: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  renderValidationDecorations: "off",
  fontSize: 12,
  lineHeight: 20,
  padding: { top: 12, bottom: 12 },
  smoothScrolling: true,
  scrollbar: { alwaysConsumeMouseWheel: false, verticalScrollbarSize: 10 },
  renderSideBySide: true,
  hideUnchangedRegions: { enabled: true },
};

export interface CodeDiffViewProps {
  path: string;
  original: string;
  modified: string;
}

/** Side-by-side Monaco diff for a workspace change. */
export function CodeDiffView({ path, original, modified }: CodeDiffViewProps) {
  return (
    <DiffEditor
      height="100%"
      original={original}
      modified={modified}
      language={getLanguageFromPath(path)}
      theme={ZERO_CODE_THEME}
      beforeMount={defineThemes as BeforeMount}
      loading={
        <span className="p-3 text-[11px] text-neutral-500">Loading diff…</span>
      }
      options={SHARED_OPTIONS}
    />
  );
}

export default CodeDiffView;
