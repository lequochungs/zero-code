import React, { useEffect, useState } from "react";
import { Link, useNavigate } from "react-router";
import {
  Plus,
  Code,
  Trash2,
  Clock,
  CheckCircle2,
  XCircle,
  Sparkles,
  Copy,
} from "lucide-react";
import { toast } from "react-hot-toast";
import { TemplateLibraryModal } from "../components/features/workflow/editor/TemplateLibraryModal";
import {
  fetchWorkflows,
  fetchWorkflow,
  deleteWorkflow,
  saveWorkflow,
  setWorkflowEnabled,
  type WorkflowSummary,
} from "../workflow/client/api";
import { parseToml } from "../workflow/core/parse";
import { toToml } from "../workflow/core/stringify";

const BLANK_WORKFLOW_TOML = `schema = "zero-code/workflow@1"
id = "my-new-workflow"
name = "New Untitled Workflow"
enabled = true

[[nodes]]
id = "trigger"
type = "trigger"
connector = "manual"
event = "run.manual"
  [nodes.ui]
  x = 100
  y = 160
`;

export default function WorkflowsListPage() {
  const navigate = useNavigate();
  const [workflows, setWorkflows] = useState<WorkflowSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [showTemplatesModal, setShowTemplatesModal] = useState(false);
  const [pendingStatus, setPendingStatus] = useState<Set<string>>(new Set());
  const [duplicatingId, setDuplicatingId] = useState<string | null>(null);

  const handleDuplicate = async (wf: WorkflowSummary) => {
    if (duplicatingId) return;
    setDuplicatingId(wf.id);
    const toastId = toast.loading(`Duplicating "${wf.name}"...`);
    try {
      const details = await fetchWorkflow(wf.id);
      const parsed = parseToml(details.toml);
      const newId = `${parsed.id}-copy-${Date.now().toString(36).slice(-4)}`;
      const newName = `${parsed.name || "Workflow"} (Copy)`;
      parsed.id = newId;
      parsed.name = newName;
      const newToml = toToml(parsed);
      await saveWorkflow(newToml, `Duplicated from ${wf.id}`);
      toast.success(`Duplicated "${wf.name}" as "${newName}"`, { id: toastId });
      load();
    } catch (err: unknown) {
      toast.error(
        `Failed to duplicate: ${err instanceof Error ? err.message : String(err)}`,
        { id: toastId },
      );
    } finally {
      setDuplicatingId(null);
    }
  };

  const load = () => {
    setLoading(true);
    fetchWorkflows()
      .then(setWorkflows)
      .catch(console.error)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const handleCreateNew = async () => {
    const id = `wf-${Date.now().toString(36).slice(-5)}`;
    const starter = BLANK_WORKFLOW_TOML.replace(
      'id = "my-new-workflow"',
      `id = "${id}"`,
    );
    try {
      await saveWorkflow(starter, "Initial template");
      navigate(`/workflows/${id}`);
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async (id: string, name: string) => {
    if (!confirm(`Delete workflow "${name}" (${id})?`)) return;
    try {
      await deleteWorkflow(id);
      load();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : String(err));
    }
  };

  const handleToggle = async (workflow: WorkflowSummary) => {
    if (pendingStatus.has(workflow.id)) return;
    setPendingStatus((pending) => new Set(pending).add(workflow.id));
    try {
      const { enabled } = await setWorkflowEnabled(
        workflow.id,
        !workflow.enabled,
      );
      setWorkflows((current) =>
        current.map((wf) => (wf.id === workflow.id ? { ...wf, enabled } : wf)),
      );
      toast.success(`${workflow.name} ${enabled ? "enabled" : "disabled"}`);
    } catch (err: unknown) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setPendingStatus((pending) => {
        const next = new Set(pending);
        next.delete(workflow.id);
        return next;
      });
    }
  };

  return (
    <div className="flex h-full w-full flex-col bg-neutral-950 text-neutral-100 p-4 overflow-y-auto sm:p-6 md:p-8">
      {/* Top Header */}
      <div className="flex flex-col gap-4 pb-6 border-b border-neutral-800 md:flex-row md:items-center md:justify-between">
        <div>
          <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
            Workflows
          </h1>
          <p className="text-sm text-neutral-400 mt-1">
            Build and manage declarative, event-driven workflows
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 sm:gap-3">
          <button
            type="button"
            onClick={() => setShowTemplatesModal(true)}
            className="flex items-center gap-2 rounded-xl border border-neutral-700 bg-neutral-900 px-4 py-2 text-xs font-medium text-neutral-300 hover:bg-neutral-800"
          >
            <Sparkles className="h-4 w-4 text-amber-400" />
            <span>Templates</span>
          </button>
          <button
            type="button"
            onClick={handleCreateNew}
            className="flex items-center gap-2 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white shadow-lg hover:bg-sky-500"
          >
            <Plus className="h-4 w-4" />
            <span>New Workflow</span>
          </button>
        </div>
      </div>

      {/* Grid List */}
      <div className="pt-6">
        {loading ? (
          <div className="py-24 text-center text-sm text-neutral-500">
            Loading workflows...
          </div>
        ) : workflows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 rounded-2xl border border-dashed border-neutral-800">
            <Code className="h-10 w-10 text-neutral-600 mb-3" />
            <h3 className="text-base font-semibold text-neutral-300">
              No workflows created yet
            </h3>
            <p className="text-xs text-neutral-500 mt-1 max-w-sm text-center">
              Create your first workflow to orchestrate actions and trigger
              actions automatically.
            </p>
            <button
              type="button"
              onClick={handleCreateNew}
              className="mt-4 flex items-center gap-2 rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
            >
              <Plus className="h-4 w-4" />
              <span>Create Workflow</span>
            </button>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {workflows.map((wf) => (
              <div
                key={wf.id}
                className="flex flex-col justify-between rounded-2xl border border-neutral-800/80 bg-neutral-900/60 p-5 shadow-sm transition hover:border-neutral-700 hover:bg-neutral-900"
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="rounded bg-sky-500/10 px-2 py-0.5 font-mono text-[11px] font-semibold text-sky-400">
                      v{wf.latest_version}
                    </span>
                    <div className="flex items-center gap-2">
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${
                          wf.enabled
                            ? "bg-emerald-500/10 text-emerald-400"
                            : "bg-neutral-800 text-neutral-400"
                        }`}
                      >
                        {wf.enabled ? (
                          <CheckCircle2
                            className="h-3 w-3"
                            aria-hidden="true"
                          />
                        ) : (
                          <XCircle className="h-3 w-3" aria-hidden="true" />
                        )}
                        {wf.enabled ? "Active" : "Disabled"}
                      </span>
                      <button
                        type="button"
                        aria-label={`${wf.enabled ? "Disable" : "Enable"} ${wf.name}`}
                        aria-disabled={pendingStatus.has(wf.id)}
                        onClick={() => void handleToggle(wf)}
                        className="min-h-6 rounded-md border border-neutral-700 px-2 text-xs font-medium text-neutral-200 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-400 aria-disabled:cursor-wait aria-disabled:opacity-50"
                      >
                        {wf.enabled ? "Disable" : "Enable"}
                      </button>
                    </div>
                  </div>

                  <h3 className="mt-3 text-base font-semibold text-white">
                    {wf.name}
                  </h3>
                  <div className="mt-1 font-mono text-xs text-neutral-500">
                    {wf.id}
                  </div>
                </div>

                <div className="mt-6 border-t border-neutral-800/60 pt-4 flex items-center justify-between">
                  <div className="flex items-center gap-1 text-[11px] text-neutral-500">
                    <Clock className="h-3 w-3" />
                    <span>{new Date(wf.updated_at).toLocaleDateString()}</span>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      disabled={duplicatingId === wf.id}
                      onClick={() => handleDuplicate(wf)}
                      className="rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-sky-400 transition-colors disabled:opacity-40"
                      title="Duplicate Workflow"
                    >
                      <Copy className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDelete(wf.id, wf.name)}
                      className="rounded-lg p-1.5 text-neutral-400 hover:bg-rose-500/10 hover:text-rose-400 transition-colors"
                      title="Delete Workflow"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                    <Link
                      to={`/workflows/${wf.id}`}
                      className="flex items-center gap-1.5 rounded-lg bg-neutral-800 px-3 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-700"
                    >
                      <span>Edit Canvas</span>
                    </Link>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <TemplateLibraryModal
        open={showTemplatesModal}
        onClose={() => {
          setShowTemplatesModal(false);
          load();
        }}
      />
    </div>
  );
}
