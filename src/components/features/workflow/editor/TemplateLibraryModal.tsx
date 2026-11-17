import React, { useState } from "react";
import { useNavigate } from "react-router";
import { X, Sparkles, ArrowRight, Code } from "lucide-react";
import {
  WORKFLOW_TEMPLATES,
  type WorkflowTemplate,
} from "../../../../workflow/core/templates";
import { parseToml } from "../../../../workflow/core/parse";
import { toToml } from "../../../../workflow/core/stringify";
import { saveWorkflow } from "../../../../workflow/client/api";

interface TemplateLibraryModalProps {
  open: boolean;
  onClose: () => void;
}

export function TemplateLibraryModal({
  open,
  onClose,
}: TemplateLibraryModalProps) {
  const navigate = useNavigate();
  const [selectedTemplate, setSelectedTemplate] =
    useState<WorkflowTemplate | null>(null);
  const [showTomlPreview, setShowTomlPreview] = useState(false);
  const [importing, setImporting] = useState(false);

  if (!open) return null;

  const handleUseTemplate = async (template: WorkflowTemplate) => {
    try {
      setImporting(true);
      const workflow = parseToml(template.toml);
      workflow.id = `${template.id}-${crypto.randomUUID().slice(0, 8)}`;
      await saveWorkflow(
        toToml(workflow),
        `Created from template: ${template.name}`,
      );
      onClose();
      navigate(`/workflows/${workflow.id}`);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-md">
      <div className="flex max-h-[85vh] w-full max-w-4xl flex-col rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-100 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-neutral-800 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-7 w-7 items-center justify-center rounded-lg bg-sky-500/20 text-sky-400">
              <Sparkles className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">
                Starter Workflow Templates
              </h2>
              <p className="text-xs text-neutral-400">
                Pre-configured architecture workflows for Codex, Linear, GitHub,
                and Telegram
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-white"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Templates Grid */}
        <div className="flex-1 space-y-4 overflow-y-auto p-6">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {WORKFLOW_TEMPLATES.map((tmpl) => (
              <div
                key={tmpl.id}
                className="flex flex-col justify-between rounded-xl border border-neutral-800 bg-neutral-900/60 p-5 hover:border-neutral-700 hover:bg-neutral-900 transition-all shadow-sm"
              >
                <div>
                  <div className="flex items-center justify-between">
                    <span className="rounded-full bg-sky-500/10 px-2.5 py-0.5 text-[10px] font-bold tracking-wider text-sky-400">
                      {tmpl.category}
                    </span>
                    <span className="text-[10px] font-semibold text-neutral-500 uppercase">
                      {tmpl.badge}
                    </span>
                  </div>

                  <h3 className="mt-2.5 text-sm font-bold text-white">
                    {tmpl.name}
                  </h3>
                  <p className="mt-1 text-xs text-neutral-400 leading-relaxed">
                    {tmpl.description}
                  </p>

                  {/* Architecture Pipeline Steps */}
                  <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-neutral-800/80 pt-3">
                    {tmpl.nodesSummary.map((step, idx) => (
                      <React.Fragment key={idx}>
                        <span className="rounded bg-neutral-950 px-2 py-0.5 font-mono text-[10px] text-neutral-300">
                          {step}
                        </span>
                        {idx < tmpl.nodesSummary.length - 1 && (
                          <ArrowRight className="h-3 w-3 text-neutral-600" />
                        )}
                      </React.Fragment>
                    ))}
                  </div>
                </div>

                {/* Card Actions */}
                <div className="mt-5 flex items-center justify-between border-t border-neutral-800/60 pt-3">
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedTemplate(tmpl);
                      setShowTomlPreview(true);
                    }}
                    className="flex items-center gap-1 text-xs text-neutral-400 hover:text-neutral-200"
                  >
                    <Code className="h-3.5 w-3.5" />
                    <span>View TOML</span>
                  </button>

                  <button
                    type="button"
                    disabled={importing}
                    onClick={() => handleUseTemplate(tmpl)}
                    className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white shadow-sm hover:bg-sky-500 disabled:opacity-50"
                  >
                    <span>Use Template</span>
                    <ArrowRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* TOML Preview Dialog */}
        {showTomlPreview && selectedTemplate && (
          <div className="border-t border-neutral-800 bg-neutral-900 p-4">
            <div className="flex items-center justify-between mb-2">
              <span className="text-xs font-semibold text-neutral-300">
                TOML Source: {selectedTemplate.name}
              </span>
              <button
                type="button"
                onClick={() => setShowTomlPreview(false)}
                className="text-xs text-neutral-400 hover:text-white"
              >
                Close Preview
              </button>
            </div>
            <pre className="max-h-48 overflow-y-auto rounded-lg bg-neutral-950 p-3 font-mono text-[11px] text-neutral-300">
              {selectedTemplate.toml}
            </pre>
          </div>
        )}
      </div>
    </div>
  );
}
