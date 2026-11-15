import React, { useEffect, useState } from "react";
import { X, RotateCcw, Clock, History } from "lucide-react";
import {
  fetchWorkflowVersions,
  rollbackWorkflowVersion,
  type WorkflowVersionItem,
} from "../../../../workflow/client/api";

interface WorkflowHistoryDrawerProps {
  open: boolean;
  workflowId: string;
  onRollbackSuccess: () => void;
  onClose: () => void;
}

export function WorkflowHistoryDrawer({
  open,
  workflowId,
  onRollbackSuccess,
  onClose,
}: WorkflowHistoryDrawerProps) {
  const [versions, setVersions] = useState<WorkflowVersionItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [rollingBackVer, setRollingBackVer] = useState<number | null>(null);

  useEffect(() => {
    if (open && workflowId) {
      setLoading(true);
      fetchWorkflowVersions(workflowId)
        .then(setVersions)
        .catch(console.error)
        .finally(() => setLoading(false));
    }
  }, [open, workflowId]);

  if (!open) return null;

  const handleRollback = async (version: number) => {
    if (!confirm(`Are you sure you want to rollback to version ${version}?`))
      return;
    try {
      setRollingBackVer(version);
      await rollbackWorkflowVersion(workflowId, version);
      onRollbackSuccess();
      onClose();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setRollingBackVer(null);
    }
  };

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex w-full max-w-full sm:w-[480px] flex-col border-l border-neutral-800 bg-neutral-950 text-neutral-200 shadow-2xl">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-neutral-800 px-5 py-3.5">
        <div className="flex items-center gap-2">
          <History className="h-4 w-4 text-sky-400" />
          <h2 className="text-sm font-semibold text-neutral-100">
            Version History
          </h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-neutral-400 hover:bg-neutral-800"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* List */}
      <div className="flex-1 space-y-3 overflow-y-auto p-4">
        {loading ? (
          <div className="py-12 text-center text-xs text-neutral-500">
            Loading version history...
          </div>
        ) : versions.length === 0 ? (
          <div className="py-12 text-center text-xs text-neutral-500">
            No previous versions saved.
          </div>
        ) : (
          versions.map((ver, idx) => (
            <div
              key={ver.id}
              className={`rounded-xl border p-3.5 transition-all ${
                idx === 0
                  ? "border-sky-500/50 bg-sky-500/5"
                  : "border-neutral-800 bg-neutral-900/60 hover:border-neutral-700"
              }`}
            >
              <div className="flex items-center justify-between mb-1.5">
                <div className="flex items-center gap-2">
                  <span
                    className={`rounded px-1.5 py-0.5 text-xs font-bold ${
                      idx === 0
                        ? "bg-sky-500 text-white"
                        : "bg-neutral-800 text-neutral-300"
                    }`}
                  >
                    v{ver.version}
                  </span>
                  {idx === 0 && (
                    <span className="text-[10px] font-medium text-sky-400">
                      CURRENT ACTIVE
                    </span>
                  )}
                </div>
                {idx > 0 && (
                  <button
                    type="button"
                    disabled={rollingBackVer !== null}
                    onClick={() => handleRollback(ver.version)}
                    className="flex items-center gap-1 rounded bg-neutral-800 px-2 py-1 text-xs text-neutral-200 hover:bg-neutral-700 disabled:opacity-50"
                  >
                    <RotateCcw className="h-3 w-3 text-sky-400" />
                    <span>Rollback</span>
                  </button>
                )}
              </div>

              <div className="flex items-center gap-1.5 text-[11px] text-neutral-400">
                <Clock className="h-3 w-3" />
                <span>{new Date(ver.created_at).toLocaleString()}</span>
                {ver.created_by && <span>• by {ver.created_by}</span>}
              </div>

              {ver.comment && (
                <div className="mt-2 rounded bg-neutral-950 p-2 text-xs text-neutral-300">
                  {ver.comment}
                </div>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
