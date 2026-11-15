import React, { useState } from "react";
import { X, Play, Loader2, CheckCircle, XCircle } from "lucide-react";
import {
  triggerWorkflowRun,
  fetchRunDetails,
  type RunItem,
  type RunStepItem,
} from "../../../../workflow/client/api";

interface WorkflowDryRunModalProps {
  open: boolean;
  workflowId: string;
  onClose: () => void;
}

export function WorkflowDryRunModal({
  open,
  workflowId,
  onClose,
}: WorkflowDryRunModalProps) {
  const [payloadText, setPayloadText] = useState(
    '{\n  "identifier": "ENG-101",\n  "title": "Sample test issue",\n  "state": { "name": "Todo" },\n  "labels": [{ "name": "agent" }]\n}',
  );
  const [running, setRunning] = useState(false);
  const [activeRun, setActiveRun] = useState<RunItem | null>(null);
  const [steps, setSteps] = useState<RunStepItem[]>([]);
  const [error, setError] = useState<string | null>(null);

  if (!open) return null;

  const handleStartRun = async () => {
    try {
      setRunning(true);
      setError(null);
      let payload: Record<string, unknown> = {};
      if (payloadText.trim()) {
        payload = JSON.parse(payloadText);
      }

      const res = await triggerWorkflowRun(workflowId, payload);
      setActiveRun(res.run);

      // Poll run details
      const interval = setInterval(async () => {
        try {
          const details = await fetchRunDetails(res.run.id);
          setActiveRun(details.run);
          setSteps(details.steps);
          if (details.run.status !== "running") {
            clearInterval(interval);
            setRunning(false);
          }
        } catch {
          clearInterval(interval);
          setRunning(false);
        }
      }, 800);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : String(err));
      setRunning(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-sm">
      <div className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-2xl border border-neutral-800 bg-neutral-950 shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-neutral-800 px-6 py-4">
          <div className="flex items-center gap-2">
            <Play className="h-4 w-4 text-emerald-400" />
            <h3 className="text-sm font-semibold text-neutral-100">
              Test Run (Dry-run)
            </h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded p-1 text-neutral-400 hover:bg-neutral-800"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 space-y-4 overflow-y-auto p-6 text-xs text-neutral-200">
          <div>
            <span className="mb-1 block font-medium text-neutral-400">
              Trigger Event Payload (JSON)
            </span>
            <textarea
              rows={5}
              value={payloadText}
              onChange={(e) => setPayloadText(e.target.value)}
              disabled={running}
              className="w-full rounded-lg border border-neutral-800 bg-neutral-900 p-3 font-mono text-neutral-200 focus:border-sky-500 focus:outline-none"
            />
          </div>

          {error && (
            <div className="rounded-lg border border-rose-500/30 bg-rose-500/10 p-3 text-rose-300">
              {error}
            </div>
          )}

          {activeRun && (
            <div className="space-y-3 rounded-xl border border-neutral-800 bg-neutral-900/60 p-4">
              <div className="flex items-center justify-between">
                <div className="font-semibold text-neutral-200">
                  Run ID: {activeRun.id}
                </div>
                <span
                  className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                    activeRun.status === "succeeded"
                      ? "bg-emerald-500/20 text-emerald-400"
                      : activeRun.status === "waiting"
                        ? "bg-purple-500/20 text-purple-400"
                        : activeRun.status === "failed"
                          ? "bg-rose-500/20 text-rose-400"
                          : "bg-amber-500/20 text-amber-400"
                  }`}
                >
                  {activeRun.status}
                </span>
              </div>

              {/* Steps timeline */}
              <div className="space-y-2 pt-2">
                <div className="text-[11px] font-medium text-neutral-400">
                  Steps Timeline:
                </div>
                {steps.map((st) => (
                  <div
                    key={st.id}
                    className="flex items-center justify-between rounded-lg border border-neutral-800 bg-neutral-950 p-2"
                  >
                    <div className="flex items-center gap-2">
                      {st.status === "succeeded" ? (
                        <CheckCircle className="h-3.5 w-3.5 text-emerald-400" />
                      ) : st.status === "failed" ? (
                        <XCircle className="h-3.5 w-3.5 text-rose-400" />
                      ) : (
                        <Loader2 className="h-3.5 w-3.5 animate-spin text-amber-400" />
                      )}
                      <span className="font-mono text-neutral-200">
                        {st.node_id}
                      </span>
                    </div>
                    <span className="text-[10px] text-neutral-400">
                      {st.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2 border-t border-neutral-800 px-6 py-3.5">
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg border border-neutral-700 px-4 py-2 text-xs font-medium text-neutral-300 hover:bg-neutral-800"
          >
            Close
          </button>
          <button
            type="button"
            disabled={running}
            onClick={handleStartRun}
            className="flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
          >
            {running ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
            <span>{running ? "Running..." : "Run Test"}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
