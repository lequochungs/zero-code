import React, { useEffect, useState, useCallback } from "react";
import { useParams, Link } from "react-router";
import {
  ArrowLeft,
  Bot,
  Monitor,
  Save,
  Code,
  History,
  Play,
  AlertCircle,
  Check,
} from "lucide-react";
import { fetchWorkflow, saveWorkflow } from "../workflow/client/api";
import type { Workflow, WorkflowNode } from "../workflow/core/types";
import type { AgentProviderId } from "../workflow/core/agent-protocol";
import { toToml } from "../workflow/core/stringify";
import { validateWorkflow } from "../workflow/core/validate";
import { WorkflowCanvas } from "../components/features/workflow/editor/WorkflowCanvas";
import { WorkflowPropertiesPanel } from "../components/features/workflow/properties/WorkflowPropertiesPanel";
import { WorkflowTomlDrawer } from "../components/features/workflow/editor/WorkflowTomlDrawer";
import { WorkflowHistoryDrawer } from "../components/features/workflow/editor/WorkflowHistoryDrawer";
import { WorkflowDryRunModal } from "../components/features/workflow/editor/WorkflowDryRunModal";
import {
  AgentConsoleDrawer,
  type AgentConsoleView,
} from "../components/features/workflow/agent/AgentConsoleDrawer";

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
  const [workflow, setWorkflow] = useState<Workflow | null>(null);
  const [currentToml, setCurrentToml] = useState<string>("");
  const [selectedNode, setSelectedNode] = useState<WorkflowNode | null>(null);
  const [isDirty, setIsDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveSuccess, setSaveSuccess] = useState(false);
  const [notFound, setNotFound] = useState(false);

  // Drawers and Modals
  const [showTomlDrawer, setShowTomlDrawer] = useState(false);
  const [showHistoryDrawer, setShowHistoryDrawer] = useState(false);
  const [showDryRunModal, setShowDryRunModal] = useState(false);
  const [showAgentConsole, setShowAgentConsole] = useState(false);
  const [consoleView, setConsoleView] = useState<AgentConsoleView>("console");

  // The canvas console runs the agent inside the active workspace.
  const activeWorkspaceId = useWorkspacesStore((state) => state.activeId);
  const loadWorkspaces = useWorkspacesStore((state) => state.load);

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
    try {
      setSaving(true);
      const tomlToSave = toToml(workflow);
      const validation = validateWorkflow(workflow);
      if (!validation.valid) {
        alert(
          `Cannot save invalid workflow:\n${validation.errors.map((e) => `• ${e.message}`).join("\n")}`,
        );
        setSaving(false);
        return;
      }
      await saveWorkflow(tomlToSave, "Saved via Canvas Editor");
      setIsDirty(false);
      setSaveSuccess(true);
      setTimeout(() => setSaveSuccess(false), 2000);
      load();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : String(err));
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
          <div>
            <div className="flex items-center gap-2">
              <span className="font-semibold text-sm text-white">
                {workflow.name}
              </span>
              <span className="hidden rounded bg-neutral-800 px-1.5 py-0.5 font-mono text-[10px] text-neutral-400 sm:inline">
                {workflow.id}
              </span>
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
          {!validation.valid && (
            <div
              className="flex items-center gap-1 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1 text-xs text-amber-400"
              title={validation.errors.map((e) => e.message).join("\n")}
            >
              <AlertCircle className="h-3.5 w-3.5" />
              <span>{validation.errors.length} issue(s)</span>
            </div>
          )}

          <button
            type="button"
            onClick={() => setShowTomlDrawer(true)}
            className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-700 sm:px-3"
          >
            <Code className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">TOML</span>
          </button>

          <button
            type="button"
            onClick={() => setShowHistoryDrawer(true)}
            className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1.5 text-xs font-medium text-neutral-200 hover:bg-neutral-700 sm:px-3"
          >
            <History className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">History</span>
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
            <span className="hidden sm:inline">Agent</span>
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
            <span className="hidden sm:inline">Desktop VM</span>
          </button>

          <button
            type="button"
            onClick={() => setShowDryRunModal(true)}
            className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800 px-2 py-1.5 text-xs font-medium text-emerald-400 hover:bg-neutral-700 sm:px-3"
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

      {/* Main Workspace (Canvas + Properties Panel) */}
      <div className="relative flex flex-1 overflow-hidden">
        <div className="flex-1">
          <WorkflowCanvas
            workflow={workflow}
            onChangeWorkflow={handleUpdateWorkflow}
            onSelectNode={setSelectedNode}
            selectedNodeId={selectedNode?.id}
          />
        </div>

        {/* Right Properties Panel */}
        <WorkflowPropertiesPanel
          node={selectedNode}
          allNodes={workflow.nodes}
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
          setWorkflow(parsed);
          setCurrentToml(toToml(parsed));
          setIsDirty(true);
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
    </div>
  );
}
