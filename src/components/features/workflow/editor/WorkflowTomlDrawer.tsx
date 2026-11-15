import React, { useState, useEffect } from "react";
import { X, Check, AlertCircle, Copy } from "lucide-react";
import { parseToml } from "../../../../workflow/core/parse";
import { validateWorkflow } from "../../../../workflow/core/validate";
import type { Workflow } from "../../../../workflow/core/types";

interface WorkflowTomlDrawerProps {
  open: boolean;
  initialToml: string;
  onApplyToml: (newToml: string, parsed: Workflow) => void;
  onClose: () => void;
}

export function WorkflowTomlDrawer({
  open,
  initialToml,
  onApplyToml,
  onClose,
}: WorkflowTomlDrawerProps) {
  const [content, setContent] = useState(initialToml);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    setContent(initialToml);
    setError(null);
  }, [initialToml, open]);

  if (!open) return null;

  const handleApply = () => {
    try {
      const parsed = parseToml(content);
      const validation = validateWorkflow(parsed);
      if (!validation.valid) {
        setError(
          validation.errors.map((e) => `[${e.rule}] ${e.message}`).join("\n"),
        );
        return;
      }
      setError(null);
      onApplyToml(content, parsed);
      onClose();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleCopy = () => {
    navigator.clipboard.writeText(content);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex w-full max-w-full sm:w-[550px] flex-col border-l border-neutral-800 bg-neutral-950 text-neutral-200 shadow-2xl">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-neutral-800 px-5 py-3.5">
        <div>
          <h2 className="text-sm font-semibold text-neutral-100">
            Workflow TOML Code
          </h2>
          <p className="text-xs text-neutral-400">
            Bidirectional TOML specification
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={handleCopy}
            className="flex items-center gap-1 rounded bg-neutral-800 px-2.5 py-1 text-xs text-neutral-300 hover:bg-neutral-700"
          >
            {copied ? (
              <Check className="h-3.5 w-3.5 text-emerald-400" />
            ) : (
              <Copy className="h-3.5 w-3.5" />
            )}
            <span>{copied ? "Copied" : "Copy"}</span>
          </button>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-neutral-400 hover:bg-neutral-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>
      </div>

      {/* Editor Body */}
      <div className="flex-1 p-4">
        <textarea
          value={content}
          onChange={(e) => {
            setContent(e.target.value);
            setError(null);
          }}
          spellCheck={false}
          className="h-full w-full resize-none rounded-lg border border-neutral-800 bg-neutral-900/90 p-4 font-mono text-xs leading-relaxed text-neutral-200 focus:border-sky-500 focus:outline-none"
        />
      </div>

      {/* Error Banner */}
      {error && (
        <div className="mx-4 mb-2 flex items-start gap-2 rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-xs text-rose-300">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0 text-rose-400" />
          <pre className="whitespace-pre-wrap font-sans">{error}</pre>
        </div>
      )}

      {/* Footer */}
      <div className="flex items-center justify-end gap-2 border-t border-neutral-800 px-4 py-3">
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg border border-neutral-700 px-3 py-1.5 text-xs text-neutral-300 hover:bg-neutral-800"
        >
          Cancel
        </button>
        <button
          type="button"
          onClick={handleApply}
          className="rounded-lg bg-sky-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-sky-500"
        >
          Apply to Canvas
        </button>
      </div>
    </div>
  );
}
