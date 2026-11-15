import { Editor, type BeforeMount } from "@monaco-editor/react";
import type { editor } from "monaco-editor";
import { getLanguageFromPath } from "#/utils/get-language-from-path";
import { ZERO_CODE_THEME, defineThemes } from "./monaco-setup";

const SHARED_OPTIONS: editor.IStandaloneEditorConstructionOptions = {
  readOnly: true,
  domReadOnly: true,
  automaticLayout: true,
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  renderValidationDecorations: "off",
  fontSize: 12,
  lineHeight: 20,
  padding: { top: 12, bottom: 12 },
  smoothScrolling: true,
  scrollbar: { alwaysConsumeMouseWheel: false, verticalScrollbarSize: 10 },
  contextmenu: false,
  wordWrap: "off",
};

export interface CodeEditorViewProps {
  path: string;
  value: string;
}

/** Read-only source view used by the workspace file preview. */
export function CodeEditorView({ path, value }: CodeEditorViewProps) {
  return (
    <Editor
      height="100%"
      path={path}
      language={getLanguageFromPath(path)}
      value={value}
      theme={ZERO_CODE_THEME}
      beforeMount={defineThemes as BeforeMount}
      loading={
        <span className="p-3 text-[11px] text-neutral-500">
          Loading editor…
        </span>
      }
      options={SHARED_OPTIONS}
    />
  );
}

export default CodeEditorView;
