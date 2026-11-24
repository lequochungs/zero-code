import React, { useEffect, useMemo, useState, useCallback } from "react";
import { useParams, Link, useNavigate } from "react-router";
import {
  ArrowLeft,
  Bot,
  Monitor,
  Activity,
  Save,
  Code,
  History,
  Play,
  AlertCircle,
  Check,
  Copy,
  Sparkles,
} from "lucide-react";
import { toast } from "react-hot-toast";
import { WorkflowAIAssistantDrawer } from "../components/features/workflow/agent/WorkflowAIAssistantDrawer";
import { fetchWorkflow, saveWorkflow } from "../workflow/client/api";
import type { Workflow, WorkflowNode } from "../workflow/core/types";
import type { AgentProviderId } from "../workflow/core/agent-protocol";
import { toToml } from "../workflow/core/stringify";
import { validateWorkflow } from "../workflow/core/validate";
import { isActionExecutable } from "../workflow/core/registry";
import { WorkflowCanvas } from "../components/features/workflow/editor/WorkflowCanvas";
import { WorkflowPropertiesPanel } from "../components/features/workflow/properties/WorkflowPropertiesPanel";
import { WorkflowTomlDrawer } from "../components/features/workflow/editor/WorkflowTomlDrawer";
import { WorkflowHistoryDrawer } from "../components/features/workflow/editor/WorkflowHistoryDrawer";
import { WorkflowDryRunModal } from "../components/features/workflow/editor/WorkflowDryRunModal";
import {
  AgentConsoleDrawer,
  type AgentConsoleView,
} from "../components/features/workflow/agent/AgentConsoleDrawer";
import { WorkflowMonitorPanel } from "../components/features/workflow/monitor/WorkflowMonitorPanel";
import { useMonitorFeed } from "../components/features/workflow/monitor/use-monitor-feed";
import type { MonitorRunSummary } from "../workflow/client/api";

/** Open the console on the provider the selected agent node is configured with. */
function initialAgentProvider(node: WorkflowNode | null): AgentProviderId {
  if (node?.type !== "agent") return "codex";
  return node.provider === "agy" || node.provider === "simulate"
    ? node.provider
    : "codex";
}
import { useWorkspacesStore } from "../stores/workspaces-store";

export default function WorkflowEditorPage() {
  const { workflowId } = useParams<{ workflowId: string }>();
  const navigate = useNavigate();
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [currentToml, setCurrentToml] = useState<string>("");
  const [selectedNode, setSelectedNode] = useState<WorkflowNode | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [notFound, setNotFound] = useState(false);
  const [showIssues, setShowIssues] = useState(false);
  const [saveError, setSaveError] = useState("");

  // Drawers and Modals
  const [showTomlDrawer, setShowTomlDrawer] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [showDryRunModal, setShowDryRunModal] = useState(false);
  const [showAgentConsole, setShowAgentConsole] = useState(false);
  const [showMonitorRail, setShowMonitorRail] = useState(true);
  const [focusNodeId, setFocusNodeId] = useState<string | null>(null);
  const [showAIAssistant, setShowAIAssistant] = useState(false);
  const [duplicating, setDuplicating] = useState(false);

  const handleDuplicate = async () => {
    if (!workflow || duplicating) return;
    setDuplicating(true);
    const toastId = toast.loading("Duplicating workflow...");
    try {
      const newId = `${workflow.id}-copy-${Date.now().toString(36).slice(-4)}`;
      const newName = `${workflow.name} (Copy)`;
      const copyWf: Workflow = {
        ...workflow,
        id: newId,
        name: newName,
      };
      const newToml = toToml(copyWf);
      await saveWorkflow(newToml, `Duplicated from ${workflow.id}`);
      toast.success(`Workflow duplicated as "${newName}"`, { id: toastId });
      navigate(`/workflows/${newId}`);
    } catch (err: unknown) {
      toast.error(
        `Failed to duplicate: ${err instanceof Error ? err.message : String(err)}`,
        { id: toastId },
      );
    } finally {
      setDuplicating(false);
    }
  };

  const handleApplyAIAssistant = (updated: Workflow) => {
    setWorkflow(updated);
    setCurrentToml(toToml(updated));
    setIsDirty(true);
    setSelectedNode(null);
  };
  const [consoleView, setConsoleView] = useState<AgentConsoleView>("console");

  // The canvas console runs the agent inside the active workspace.
  const activeWorkspaceId = useWorkspacesStore((state) => state.activeId);
  const loadWorkspaces = useWorkspacesStore((state) => state.load);

  // Live run feed for this workflow: the rail lists the steps and the canvas
  // rings the node execution is sitting on. Both read one snapshot.
  const monitorFeed = useMonitorFeed({
    workflowId: workflow?.id,
    limit: 20,
  });
  const watchingRun: MonitorRunSummary | null = useMemo(() => {
    const runs = monitorFeed.snapshot?.runs ?? [];
    return (
      runs.find(
        (run) => run.status === "running" || run.status === "waiting",
      ) ??
      runs[0] ??
      null
    );
  }, [monitorFeed.snapshot]);

  const nodeOverlay = useMemo(() => {
    const overlay: Record<
      string,
      {
        status: "pending" | "running" | "succeeded" | "failed" | "waiting";
        visits: number;
      }
    > = {};
    for (const step of watchingRun?.steps ?? []) {
      const previous = overlay[step.node_id];
      overlay[step.node_id] = {
        status: step.status === "skipped" ? "pending" : step.status,
        visits: (previous?.visits ?? 0) + 1,
      };
    }
    return overlay;
  }, [watchingRun]);

  useEffect(() => {
    void loadWorkspaces();
  }, [loadWorkspaces]);

  const load = useCallback(() => {
    if (!workflowId) return;
    setNotFound(false);
    fetchWorkflow(workflowId)
      .then((data) => {
        setWorkflow(data.workflow);
        setCurrentToml(data.toml);
        setIsDirty(false);
      })
      .catch((err) => {
        console.error(err);
        setNotFound(true);
      });
  }, [workflowId]);

  useEffect(() => {
    load();
  }, [load]);

  const handleUpdateWorkflow = (updated: Workflow) => {
    setWorkflow(updated);
    try {
      const generatedToml = toToml(updated);
      setCurrentToml(generatedToml);
    } catch {
      // Ignore stringify issues during fast editing
    }
    setIsDirty(true);
  };

  const handleUpdateNode = (updatedNode: WorkflowNode) => {
    if (!workflow) return;
    const updatedNodes = workflow.nodes.map((n) =>
      n.id === updatedNode.id ? updatedNode : n,
    );
    const updatedWorkflow = { ...workflow, nodes: updatedNodes };
    handleUpdateWorkflow(updatedWorkflow);
    setSelectedNode(updatedNode);
  };

  const handleDeleteNode = (nodeId: string) => {
    if (!workflow) return;
    const updatedNodes = workflow.nodes.filter((n) => n.id !== nodeId);
    const updatedEdges = workflow.edges.filter(
      (e) => e.from !== nodeId && e.to !== nodeId,
    );
    const updatedWorkflow = {
      ...workflow,
      nodes: updatedNodes,
      edges: updatedEdges,
    };
    handleUpdateWorkflow(updatedWorkflow);
    setSelectedNode(null);
  };

  const handleSave = async () => {
    if (!workflow) return;
    setSaveError("");
    try {
      setSaving(true);
      const tomlToSave = toToml(workflow);
      const validation = validateWorkflow(workflow);
      if (!validation.valid) {
        setShowIssues(true);
        document.getElementById("workflow-issues")?.focus();
        setSaving(false);
        return;
      }
      await saveWorkflow(tomlToSave, "Saved via Canvas Editor");
      setIsDirty(false);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 2000);
      load();
    } catch (err: unknown) {
      setSaveError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  if (notFound) {
    return (
      <div className="flex h-full w-full flex-col items-center justify-center bg-neutral-950 text-neutral-400 p-8 text-center">
        <h2 className="text-lg font-bold text-white mb-2">
          Workflow &quot;{workflowId}&quot; not found
        </h2>
        <p className="text-xs text-neutral-500 mb-6">
          This workflow does not exist in the database or was deleted.
        </p>
        <Link
          to="/workflows"
          className="rounded-xl bg-sky-600 px-4 py-2 text-xs font-semibold text-white hover:bg-sky-500"
        >
          Return to Workflows
        </Link>
      </div>
    );
  }

  if (!workflow) {
    return (
      <div className="flex h-full w-full items-center justify-center bg-neutral-950 text-neutral-500 text-sm">
        Loading workflow canvas...
      </div>
    );
  }

  const validation = validateWorkflow(workflow);
  const runtimeIssues = workflow.nodes.flatMap((n) => {
    const prefix = n.name || n.id;
    if (n.type === "action" && !isActionExecutable(n.connector, n.action))
      return [
        {
          nodeId: n.id,
          message: `${prefix}: ${n.connector}/${n.action} is not implemented on this backend.`,
        },
      ];
    return [];
  });
  const issues = [...validation.errors, ...runtimeIssues];

  return (
    <div className="flex h-full w-full flex-col bg-neutral-950 text-neutral-100 overflow-hidden">
      {/* Top Navigation Bar */}
      <div className="flex min-h-14 flex-wrap items-center justify-between gap-2 border-b border-neutral-800 bg-neutral-900/90 px-3 py-2 backdrop-blur-md md:h-14 md:flex-nowrap md:px-5 md:py-0">
        <div className="flex min-w-0 items-center gap-2 md:gap-4">
          <Link
            to="/workflows"
            className="flex items-center gap-1 text-xs text-neutral-400 hover:text-neutral-100"
          >
            <ArrowLeft className="h-4 w-4" />
            <span className="hidden sm:inline">Workflows</span>
          </Link>
          <div className="h-4 w-px bg-neutral-800" />
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <input
                aria-label="Workflow name"
                value={workflow.name}
                onChange={(e) =>
                  handleUpdateWorkflow({ ...workflow, name: e.target.value })
                }
                className="min-w-0 w-52 rounded border border-transparent bg-transparent px-1 py-1 text-sm font-semibold text-white hover:border-neutral-700 focus-visible:outline-2 focus-visible:outline-sky-400"
              />
              {isDirty && (
                <span
                  className="h-2 w-2 rounded-full bg-amber-400"
                  title="Unsaved changes"
                />
              )}
            </div>
          </div>
        </div>

        {/* Action Controls */}
        <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
          {issues.length > 0 && (
            <button
              type="button"
              onClick={() => setShowIssues((v) => !v)}
              aria-expanded={showIssues}
              aria-controls="workflow-issues"
              className="flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-400"
            >
              <AlertCircle className="h-3.5 w-3.5" />
              <span>{issues.length} issue(s)</span>
            </button>
          )}

          <button
            type="button"
            onClick={() => setShowAIAssistant(true)}
            className="flex items-center gap-1.5 rounded-lg border border-indigo-500/40 bg-gradient-to-r from-indigo-950/80 via-purple-950/60 to-neutral-900 px-2 py-1.5 text-xs font-semibold text-indigo-200 hover:border-indigo-500 hover:text-white shadow-sm transition-all sm:px-3"
            title="Describe the workflow and let the agent build or edit it"
          >
            <Sparkles className="h-3.5 w-3.5 text-indigo-400 animate-pulse" />
            <span className="hidden sm:inline">AI Builder</span>
          </button>

          <button
            type="button"
            disabled={duplicating}
            onClick={handleDuplicate}
            className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-700 hover:text-white transition-colors disabled:opacity-40 sm:px-3"
            title="Duplicate this workflow as a new copy"
          >
            <Copy className="h-3.5 w-3.5 text-sky-400" />
            <span className="hidden 2xl:inline">Duplicate</span>
          </button>

          <button
            type="button"
            onClick={() => setShowTomlDrawer(true)}
            className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-700 sm:px-3"
          >
            <Code className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">TOML</span>
          </button>

          <button
            type="button"
            onClick={() => setShowHistoryDrawer(true)}
            className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-700 sm:px-3"
          >
            <History className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">History</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setConsoleView("console");
              setShowAgentConsole(true);
            }}
            className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1.5 text-xs font-medium text-emerald-300 hover:bg-neutral-700 sm:px-3"
          >
            <Bot className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">Agent</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setConsoleView("screen");
              setShowAgentConsole(true);
            }}
            className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1.5 text-xs font-medium text-sky-300 hover:bg-neutral-700 sm:px-3"
          >
            <Monitor className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">Desktop VM</span>
          </button>

          <button
            type="button"
            onClick={() => setShowMonitorRail((value) => !value)}
            aria-pressed={showMonitorRail}
            title="Show the live run monitor beside the canvas"
            className={`flex items-center gap-1.5 rounded-lg border px-2 py-1.5 text-xs font-medium sm:px-3 ${
              showMonitorRail
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-neutral-700 bg-neutral-800 text-neutral-300 hover:bg-neutral-700"
            }`}
          >
            <Activity className="h-3.5 w-3.5" />
            <span className="hidden 2xl:inline">Monitor</span>
            {watchingRun?.status === "running" ? (
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
            ) : null}
          </button>

          <button
            type="button"
            disabled={isDirty || saving || issues.length > 0}
            title={
              issues.length
                ? "Review workflow issues before running"
                : isDirty
                  ? "Save changes before running"
                  : "Run the saved workflow"
            }
            onClick={() => setShowDryRunModal(true)}
            className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1.5 text-xs font-medium text-emerald-400 hover:bg-neutral-700 disabled:opacity-40 sm:px-3"
          >
            <Play className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Test Run</span>
          </button>

          <button
            type="button"
            disabled={saving}
            onClick={handleSave}
            className="flex items-center gap-1.5 rounded-lg bg-sky-600 px-3 py-1.5 text-xs font-semibold text-white shadow-md hover:bg-sky-500 disabled:opacity-50 sm:px-4"
          >
            {saveSuccess ? (
              <Check className="h-3.5 w-3.5" />
            ) : (
              <Save className="h-3.5 w-3.5" />
            )}
            <span className="hidden sm:inline">
              {saveSuccess ? "Saved!" : saving ? "Saving..." : "Save"}
            </span>
          </button>
        </div>
      </div>

      <div
        id="workflow-issues"
        tabIndex={-1}
        className="shrink-0 focus-visible:outline-2 focus-visible:outline-amber-400"
      >
        {saveError && (
          <p
            role="alert"
            className="bg-rose-500/10 px-5 py-3 text-sm text-rose-300"
          >
            {saveError}
          </p>
        )}
        {showIssues && issues.length > 0 && (
          <div className="max-h-40 overflow-y-auto border-b border-amber-500/20 bg-amber-500/5 px-5 py-3 text-xs">
            <p className="mb-2 font-semibold text-amber-200">
              Review before running · select an issue to open its node
            </p>
            <ul className="space-y-1">
              {issues.map((issue, i) => (
                <li key={i}>
                  <button
                    type="button"
                    className="rounded px-1 py-1 text-left text-amber-100/80 hover:bg-amber-500/10 focus-visible:outline-2 focus-visible:outline-amber-300"
                    onClick={() => {
                      const node = workflow.nodes.find(
                        (n) => n.id === issue.nodeId,
                      );
                      if (node) setSelectedNode(node);
                    }}
                  >
                    {issue.message}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Main Workspace (Canvas + Properties Panel) */}
      <div className="relative flex flex-1 overflow-hidden">
        <div className="flex-1">
          <WorkflowCanvas
            workflow={workflow}
            onChangeWorkflow={handleUpdateWorkflow}
            onSelectNode={setSelectedNode}
            selectedNodeId={selectedNode?.id}
            overlay={showMonitorRail ? nodeOverlay : undefined}
            focusNodeId={focusNodeId}
          />
        </div>

        {showMonitorRail ? (
          <div className="hidden w-[290px] shrink-0 md:block xl:w-[320px]">
            <WorkflowMonitorPanel
              feed={monitorFeed}
              onFocusNode={(nodeId) => setFocusNodeId(nodeId)}
              onOpenRun={(runId) => navigate(`/monitor/${runId}`)}
              onCollapse={() => setShowMonitorRail(false)}
            />
          </div>
        ) : null}

        {/* Right Properties Panel */}
        <WorkflowPropertiesPanel
          key={selectedNode?.id}
          node={selectedNode}
          allNodes={workflow.nodes}
          workflowId={workflow.id}
          dirty={isDirty}
          onUpdateNode={handleUpdateNode}
          onDeleteNode={handleDeleteNode}
          onClose={() => setSelectedNode(null)}
        />
      </div>

      {/* Drawers and Modals */}
      <WorkflowTomlDrawer
        open={showTomlDrawer}
        initialToml={currentToml}
        onApplyToml={(_, parsed) => {
          if (parsed.id !== workflow.id)
            throw new Error(
              "Workflow ID must match the open editor. Create a new workflow to use another ID.",
            );
          setWorkflow(parsed);
          setCurrentToml(toToml(parsed));
          setIsDirty(true);
          setSelectedNode(null);
        }}
        onClose={() => setShowTomlDrawer(false)}
      />

      <WorkflowHistoryDrawer
        open={showHistoryDrawer}
        workflowId={workflow.id}
        onRollbackSuccess={load}
        onClose={() => setShowHistoryDrawer(false)}
      />

      <WorkflowDryRunModal
        open={showDryRunModal}
        workflowId={workflow.id}
        triggerConnector={
          workflow.nodes.find((n) => n.type === "trigger")?.connector
        }
        onClose={() => setShowDryRunModal(false)}
      />

      <AgentConsoleDrawer
        open={showAgentConsole}
        onClose={() => setShowAgentConsole(false)}
        workspaceId={activeWorkspaceId}
        defaultPrompt={
          selectedNode?.type === "agent" ? selectedNode.prompt : ""
        }
        defaultProvider={initialAgentProvider(selectedNode)}
        initialView={consoleView}
      />

      {workflow && (
        <WorkflowAIAssistantDrawer
          open={showAIAssistant}
          onClose={() => setShowAIAssistant(false)}
          workflow={workflow}
          onApplyWorkflow={handleApplyAIAssistant}
        />
      )}
    </div>
  );
}
