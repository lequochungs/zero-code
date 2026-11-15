import { loader } from "@monaco-editor/react";
import * as monaco from "monaco-editor";
import editorWorker from "monaco-editor/editor/editor.worker?worker";
import jsonWorker from "monaco-editor/language/json/json.worker?worker";
import cssWorker from "monaco-editor/language/css/css.worker?worker";
import htmlWorker from "monaco-editor/language/html/html.worker?worker";
import tsWorker from "monaco-editor/language/typescript/ts.worker?worker";

/**
 * Monaco, bundled locally instead of loaded from a CDN.
 *
 * `@monaco-editor/react` fetches Monaco from jsDelivr by default, which
 * breaks offline / air-gapped use and leaks a third-party request from a
 * local dev tool. Registering the bundled instance through `loader.config`
 * keeps everything in the app bundle; the workers are wired up through
 * Vite's `?worker` imports so they are emitted as real worker chunks.
 *
 * This module is imported only by lazily-loaded components, so the whole
 * editor lands in its own chunk and never blocks the initial paint.
 */
const environment = {
  getWorker(_workerId: string, label: string): Worker {
    switch (label) {
      case "json":
        return new jsonWorker();
      case "css":
      case "scss":
      case "less":
        return new cssWorker();
      case "html":
      case "handlebars":
      case "razor":
        return new htmlWorker();
      case "typescript":
      case "javascript":
        return new tsWorker();
      default:
        return new editorWorker();
    }
  },
};

(
  globalThis as unknown as { MonacoEnvironment: typeof environment }
).MonacoEnvironment = environment;

loader.config({ monaco });

export const ZERO_CODE_THEME = "zero-code-dark";

let themeDefined = false;

/** Register the app's dark palette once, on the first editor mount. */
export function defineThemes(instance: typeof monaco): void {
  if (themeDefined) return;
  themeDefined = true;
  instance.editor.defineTheme(ZERO_CODE_THEME, {
    base: "vs-dark",
    inherit: true,
    rules: [
      { token: "comment", foreground: "737373", fontStyle: "italic" },
      { token: "keyword", foreground: "7dd3fc" },
      { token: "string", foreground: "a5e75e" },
      { token: "number", foreground: "e9c46a" },
      { token: "type", foreground: "c4b5fd" },
    ],
    colors: {
      "editor.background": "#0a0a0a",
      "editor.foreground": "#fafafa",
      "editorLineNumber.foreground": "#525252",
      "editorLineNumber.activeForeground": "#a3a3a3",
      "editorCursor.foreground": "#34d399",
      "editor.selectionBackground": "#33415588",
      "editor.lineHighlightBackground": "#171717",
      "editorGutter.background": "#0a0a0a",
      "editorWidget.background": "#171717",
      "editorWidget.border": "#262626",
      "diffEditor.insertedTextBackground": "#014b0188",
      "diffEditor.removedTextBackground": "#75000088",
      "diffEditor.insertedLineBackground": "#003f0088",
      "diffEditor.removedLineBackground": "#5a000088",
      "diffEditor.border": "#262626",
    },
  });
}

export { monaco };
