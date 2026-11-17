import React, { useCallback, useMemo, useState } from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  addEdge,
  useNodesState,
  useEdgesState,
  useReactFlow,
  ReactFlowProvider,
  BackgroundVariant,
  Position,
  type Connection,
  type Edge,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { workflowNodeTypes } from "../nodes";
import { NodeCatalogDrawer } from "./NodeCatalogDrawer";
import type {
  Workflow,
  WorkflowNode,
  WorkflowEdge,
} from "../../../../workflow/core/types";
import {
  Plus,
  GitBranch,
  Sparkles,
  Code2,
  Maximize2,
  Minimize2,
  Scan,
} from "lucide-react";

interface WorkflowCanvasProps {
  workflow: Workflow;
  onChangeWorkflow: (updated: Workflow) => void;
  onSelectNode: (node: WorkflowNode | null) => void;
  selectedNodeId?: string;
}

const COMPACT_STEP_SPACING = 220;
const DETAILED_STEP_SPACING = 420;
const DETAILED_NODE_WIDTH = 288;
const DETAILED_NODE_GAP = 72;

/**
 * Older canvas versions placed nodes 220px apart in Detailed mode, while a
 * detailed card is 288px wide. Normalize only collisions on the same row so
 * existing custom layouts keep their coordinates.
 */
function normalizeDetailedPositions(
  nodes: WorkflowNode[],
): Array<{ x: number; y: number }> {
  const positions = nodes.map((node, index) => ({
    x: node.ui?.x ?? 80 + index * DETAILED_STEP_SPACING,
    y: node.ui?.y ?? 160,
  }));
  const rows = new Map<number, number[]>();

  positions.forEach((position, index) => {
    const row = Math.round(position.y / 24) * 24;
    rows.set(row, [...(rows.get(row) ?? []), index]);
  });

  const minAdvance = DETAILED_NODE_WIDTH + DETAILED_NODE_GAP;
  for (const indexes of rows.values()) {
    const ordered = [...indexes].sort(
      (left, right) => positions[left].x - positions[right].x || left - right,
    );
    for (let i = 1; i < ordered.length; i += 1) {
      const previous = positions[ordered[i - 1]];
      const current = positions[ordered[i]];
      if (current.x < previous.x + minAdvance) {
        current.x = previous.x + minAdvance;
      }
    }
  }

  return positions;
}

function WorkflowCanvasInner({
  workflow,
  onChangeWorkflow,
  onSelectNode,
  selectedNodeId,
}: WorkflowCanvasProps) {
  const { fitView, screenToFlowPosition } = useReactFlow();
  const [isCompact, setIsCompact] = useState(true);
  const [showCatalog, setShowCatalog] = useState(false);

  // Convert workflow nodes to ReactFlow nodes
  const initialNodes: Node[] = useMemo(() => {
    const detailedPositions = normalizeDetailedPositions(workflow.nodes || []);

    return (workflow.nodes || []).map((node, index) => {
      // Compact mode is a generated overview. Use one horizontal rhythm so
      // nodes with explicit canvas coordinates cannot grow into each other.
      const defaultX = 80 + index * COMPACT_STEP_SPACING;
      const defaultY = 160;
      const detailedPosition = detailedPositions[index];
      const x = isCompact ? defaultX : detailedPosition.x;
      const y = isCompact ? defaultY : detailedPosition.y;

      return {
        id: node.id,
        type: node.type,
        sourcePosition: Position.Right,
        targetPosition: Position.Left,
        position: { x, y },
        data: {
          ...(node as unknown as Record<string, unknown>),
          _compact: isCompact,
        },
        selected: node.id === selectedNodeId,
      };
    });
  }, [workflow.nodes, selectedNodeId, isCompact]);

  // Convert workflow edges to styled smoothstep edges
  const initialEdges: Edge[] = useMemo(() => {
    return (workflow.edges || []).map((edge) => {
      const isTrue = edge.when === "true" || edge.sourceHandle === "true";
      const isFalse = edge.when === "false" || edge.sourceHandle === "false";

      let strokeColor = "#64748b";
      if (isTrue) strokeColor = "#10b981";
      if (isFalse) strokeColor = "#f43f5e";

      return {
        id: `${edge.from}->${edge.to}`,
        source: edge.from,
        target: edge.to,
        sourceHandle: edge.sourceHandle,
        targetHandle: edge.targetHandle,
        type: "smoothstep",
        label: edge.when && edge.when !== "true" ? edge.when : undefined,
        animated: true,
        style: { stroke: strokeColor, strokeWidth: 2 },
        labelStyle: { fill: "#94a3b8", fontSize: 10, fontFamily: "monospace" },
        labelBgStyle: { fill: "#0f172a", fillOpacity: 0.85, rx: 4, ry: 4 },
      };
    });
  }, [workflow.edges]);

  const [nodes, setNodes, onNodesChange] = useNodesState(initialNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState(initialEdges);

  // Sync ReactFlow internal state whenever workflow.nodes or workflow.edges change
  React.useEffect(() => {
    setNodes(initialNodes);
  }, [initialNodes, setNodes]);

  React.useEffect(() => {
    setEdges(initialEdges);
  }, [initialEdges, setEdges]);

  // Handle node deletion (Delete / Backspace keyboard or UI)
  const onNodesDelete = useCallback(
    (deletedNodes: Node[]) => {
      const deletedIds = new Set(deletedNodes.map((n) => n.id));
      const remainingNodes = workflow.nodes.filter(
        (n) => !deletedIds.has(n.id),
      );
      const remainingEdges = workflow.edges.filter(
        (e) => !deletedIds.has(e.from) && !deletedIds.has(e.to),
      );
      onChangeWorkflow({
        ...workflow,
        nodes: remainingNodes,
        edges: remainingEdges,
      });
      if (selectedNodeId && deletedIds.has(selectedNodeId)) {
        onSelectNode(null);
      }
    },
    [workflow, onChangeWorkflow, selectedNodeId, onSelectNode],
  );

  // Handle edge deletion
  const onEdgesDelete = useCallback(
    (deletedEdges: Edge[]) => {
      const deletedKeys = new Set(
        deletedEdges.map((e) => `${e.source}->${e.target}`),
      );
      const remainingEdges = workflow.edges.filter(
        (e) => !deletedKeys.has(`${e.from}->${e.to}`),
      );
      onChangeWorkflow({
        ...workflow,
        edges: remainingEdges,
      });
    },
    [workflow, onChangeWorkflow],
  );

  // Sync node position changes back to workflow
  const handleNodeDragStop = useCallback(
    (_: unknown, node: Node) => {
      const updatedNodes = workflow.nodes.map((n) => {
        if (n.id === node.id) {
          return {
            ...n,
            ui: {
              x: Math.round(node.position.x),
              y: Math.round(node.position.y),
            },
          };
        }
        return n;
      });
      onChangeWorkflow({ ...workflow, nodes: updatedNodes });
    },
    [workflow, onChangeWorkflow],
  );

  // Connect new edge
  const onConnect = useCallback(
    (connection: Connection) => {
      if (!connection.source || !connection.target) return;
      const newEdge: WorkflowEdge = {
        from: connection.source,
        to: connection.target,
        sourceHandle: connection.sourceHandle || undefined,
        when:
          workflow.nodes.find((n) => n.id === connection.source)?.type ===
          "condition"
            ? connection.sourceHandle || undefined
            : undefined,
        targetHandle: connection.targetHandle || undefined,
      };
      setEdges((eds) =>
        addEdge({ ...connection, type: "smoothstep", animated: true }, eds),
      );
      onChangeWorkflow({
        ...workflow,
        edges: [...workflow.edges, newEdge],
      });
    },
    [workflow, onChangeWorkflow, setEdges],
  );

  // Add new node from palette
  const addNode = (type: WorkflowNode["type"]) => {
    const id = `${type}_${Date.now().toString(36).slice(-4)}`;
    const stepSpacing = isCompact
      ? COMPACT_STEP_SPACING
      : DETAILED_STEP_SPACING;
    const lastNode = workflow.nodes[workflow.nodes.length - 1];
    const newX = isCompact
      ? 80 + workflow.nodes.length * stepSpacing
      : lastNode?.ui?.x
        ? lastNode.ui.x + stepSpacing
        : 80 + workflow.nodes.length * stepSpacing;
    const newY = isCompact ? 160 : (lastNode?.ui?.y ?? 160);

    let newNode: WorkflowNode;

    switch (type) {
      case "workspace":
        newNode = {
          id,
          type,
          workspace_id: "",
          repository: "{{ trigger.data.repository.full_name }}",
          base_branch: "main",
          ui: { x: newX, y: newY },
        };
        break;
      case "worktree":
        newNode = {
          id,
          type,
          workspace_from:
            workflow.nodes.find((n) => n.type === "workspace")?.id || "",
          ui: { x: newX, y: newY },
        };
        break;
      case "wait":
        newNode = {
          id,
          type: "wait",
          duration: "10s",
          ui: { x: newX, y: newY },
        };
        break;
      case "loop":
        newNode = {
          id,
          type: "loop",
          over: "trigger.data.items",
          as: "item",
          max_iterations: 50,
          body: [],
          ui: { x: newX, y: newY },
        };
        break;
      case "subflow":
        newNode = {
          id,
          type: "subflow",
          workflow_id: "child-workflow",
          version: "latest",
          ui: { x: newX, y: newY },
        };
        break;
      case "parallel":
        newNode = {
          id,
          type: "parallel",
          branches: [[], []],
          join: "all",
          ui: { x: newX, y: newY },
        };
        break;
      case "const":
        newNode = {
          id,
          type: "const",
          values: {
            threshold: 10,
            target_env: "production",
          },
          ui: { x: newX, y: newY },
        };
        break;
      case "code":
        newNode = {
          id,
          type: "code",
          language: "javascript",
          code: "// Access inputs via $input, trigger, nodes\nconst { trigger } = $input;\nreturn {\n  processed: true,\n  timestamp: Date.now(),\n};",
          ui: { x: newX, y: newY },
        };
        break;
      case "trigger":
        newNode = {
          id,
          type: "trigger",
          connector: "github",
          event: "issues.opened",
          ui: { x: newX, y: newY },
        };
        break;
      case "condition":
        newNode = {
          id,
          type: "condition",
          expr: "true",
          ui: { x: newX, y: newY },
        };
        break;
      case "llm":
        newNode = {
          id,
          type: "llm",
          provider: "default",
          prompt:
            "Tổng hợp thông tin sau thành 3 ý chính:\n{{ trigger.data.text }}",
          system_prompt: "Bạn là biên tập viên tin tức súc tích, khách quan.",
          ui: { x: newX, y: newY },
        };
        break;
      case "agent":
        newNode = {
          id,
          type: "agent",
          provider: "codex",
          prompt: "Analyze the issue and fix the codebase...",
          ui: { x: newX, y: newY },
        };
        break;
      case "action":
        newNode = {
          id,
          type: "action",
          connector: "github",
          action: "pull_request.create",
          ui: { x: newX, y: newY },
        };
        break;
      case "gate":
        newNode = {
          id,
          type: "gate",
          channel: "inbox",
          prompt: "Approve deployment to production?",
          ui: { x: newX, y: newY },
        };
        break;
      case "end":
        newNode = {
          id,
          type: "end",
          status: "success",
          ui: { x: newX, y: newY },
        };
        break;
      default:
        newNode = { id, type: "end", ui: { x: newX, y: newY } };
    }

    const updated = {
      ...workflow,
      nodes: [...workflow.nodes, newNode],
    };
    onChangeWorkflow(updated);
    onSelectNode(newNode);
  };

  const onDragOver = useCallback((event: React.DragEvent) => {
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
  }, []);

  const onDrop = useCallback(
    (event: React.DragEvent) => {
      console.log("[Canvas onDrop] triggered", event.dataTransfer?.types);
      event.preventDefault();

      const type = event.dataTransfer.getData(
        "application/reactflow/type",
      ) as WorkflowNode["type"];
      if (!type) return;

      const position = screenToFlowPosition({
        x: event.clientX,
        y: event.clientY,
      });

      const id = `${type}_${Date.now().toString(36).slice(-4)}`;
      let newNode: WorkflowNode;

      switch (type) {
        case "workspace":
          newNode = {
            id,
            type,
            workspace_id: "",
            repository: "{{ trigger.data.repository.full_name }}",
            base_branch: "main",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "worktree":
          newNode = {
            id,
            type,
            workspace_from:
              workflow.nodes.find((n) => n.type === "workspace")?.id || "",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "llm":
          newNode = {
            id,
            type,
            provider: "default",
            prompt: "Summarize {{ trigger.data }}",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;

        case "const":
          newNode = {
            id,
            type: "const",
            values: { threshold: 10, target_env: "production" },
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "code":
          newNode = {
            id,
            type: "code",
            language: "javascript",
            code: "// Access inputs via $input, trigger, nodes\nconst { trigger } = $input;\nreturn {\n  processed: true,\n  timestamp: Date.now(),\n};",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "trigger":
          newNode = {
            id,
            type: "trigger",
            connector: "github",
            event: "issues.opened",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "condition":
          newNode = {
            id,
            type: "condition",
            expr: "true",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "agent":
          newNode = {
            id,
            type: "agent",
            provider: "codex",
            prompt: "Analyze the issue and fix the codebase...",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "action":
          newNode = {
            id,
            type: "action",
            connector: "github",
            action: "pull_request.create",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "gate":
          newNode = {
            id,
            type: "gate",
            channel: "inbox",
            prompt: "Approve deployment to production?",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "wait":
          newNode = {
            id,
            type: "wait",
            duration: "10s",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "loop":
          newNode = {
            id,
            type: "loop",
            over: "trigger.data.items",
            as: "item",
            max_iterations: 50,
            body: [],
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "subflow":
          newNode = {
            id,
            type: "subflow",
            workflow_id: "child-workflow",
            version: "latest",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "parallel":
          newNode = {
            id,
            type: "parallel",
            branches: [[], []],
            join: "all",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        case "end":
          newNode = {
            id,
            type: "end",
            status: "success",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
          break;
        default:
          newNode = {
            id,
            type: "end",
            ui: { x: Math.round(position.x), y: Math.round(position.y) },
          };
      }

      onChangeWorkflow({
        ...workflow,
        nodes: [...workflow.nodes, newNode],
      });
      onSelectNode(newNode);
      setShowCatalog(false);
    },
    [screenToFlowPosition, workflow, onChangeWorkflow, onSelectNode],
  );

  const handleFitView = () => {
    fitView({ padding: 0.2, duration: 400, minZoom: 0.1 });
  };

  return (
    <div className="relative h-full w-full bg-[#0a0a0c]">
      {/* Clean n8n-Style Control Dock */}
      <div className="absolute left-4 top-4 z-20 flex max-w-[calc(100%-2rem)] flex-wrap items-center gap-2 rounded-2xl border border-neutral-800/90 bg-neutral-900/95 p-1.5 shadow-2xl backdrop-blur-xl">
        {/* Prominent Add Node Button */}
        <button
          type="button"
          onClick={() => setShowCatalog(true)}
          data-testid="palette-open-catalog"
          className="flex items-center gap-2 rounded-xl bg-sky-600 px-3.5 py-2 text-xs font-bold text-white shadow-lg shadow-sky-600/20 hover:bg-sky-500 transition-all hover:scale-[1.02]"
        >
          <Plus className="h-4 w-4" />
          <span>Add Node</span>
        </button>

        <label htmlFor="canvas-node-select" className="sr-only">
          Select workflow node
        </label>
        <select
          id="canvas-node-select"
          value={selectedNodeId || ""}
          onChange={(e) => {
            const found = workflow.nodes.find((n) => n.id === e.target.value);
            onSelectNode(found || null);
            if (found)
              void fitView({
                nodes: [{ id: found.id }],
                duration: 300,
                maxZoom: 1,
                minZoom: 0.5,
                padding: 0.6,
              });
          }}
          className="w-36 rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1.5 text-xs text-neutral-200 focus-visible:outline-2 focus-visible:outline-sky-500"
        >
          <option value="">Select node ({workflow.nodes.length})</option>
          {workflow.nodes.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name || n.id} · {n.type}
            </option>
          ))}
        </select>
        <div className="h-5 w-px bg-neutral-800 my-auto" />

        {/* Quick-add top 3 common nodes */}
        <button
          type="button"
          onClick={() => addNode("code")}
          onDragStart={(e) => {
            e.dataTransfer.setData("application/reactflow/type", "code");
            e.dataTransfer.effectAllowed = "move";
          }}
          draggable
          className="flex items-center gap-1.5 rounded-xl bg-neutral-800/80 px-2.5 py-1.5 text-xs font-medium text-neutral-300 hover:bg-neutral-700 hover:text-white transition-all"
          title="Quick add Custom Script"
        >
          <Code2 className="h-3.5 w-3.5 text-amber-400" />
          <span className="hidden sm:inline">Code</span>
        </button>

        <button
          type="button"
          onClick={() => addNode("condition")}
          onDragStart={(e) => {
            e.dataTransfer.setData("application/reactflow/type", "condition");
            e.dataTransfer.effectAllowed = "move";
          }}
          draggable
          className="flex items-center gap-1.5 rounded-xl bg-neutral-800/80 px-2.5 py-1.5 text-xs font-medium text-neutral-300 hover:bg-neutral-700 hover:text-white transition-all"
          title="Quick add Condition"
        >
          <GitBranch className="h-3.5 w-3.5 text-amber-500" />
          <span className="hidden sm:inline">Condition</span>
        </button>

        <button
          type="button"
          onClick={() => addNode("agent")}
          onDragStart={(e) => {
            e.dataTransfer.setData("application/reactflow/type", "agent");
            e.dataTransfer.effectAllowed = "move";
          }}
          draggable
          className="flex items-center gap-1.5 rounded-xl bg-neutral-800/80 px-2.5 py-1.5 text-xs font-medium text-neutral-300 hover:bg-neutral-700 hover:text-white transition-all"
          title="Quick add Agent"
        >
          <Sparkles className="h-3.5 w-3.5 text-violet-400" />
          <span className="hidden sm:inline">Agent</span>
        </button>

        <div className="h-5 w-px bg-neutral-800 my-auto" />

        {/* View Switcher: Compact vs Detail */}
        <button
          type="button"
          onClick={() => setIsCompact(!isCompact)}
          className={`flex items-center gap-1.5 rounded-xl px-2.5 py-1.5 text-xs font-semibold transition-all border ${
            isCompact
              ? "bg-sky-500/20 text-sky-400 border-sky-500/30"
              : "bg-neutral-800 text-neutral-300 border-neutral-700 hover:bg-neutral-700"
          }`}
          title={
            isCompact ? "Switch to Detailed View" : "Switch to Compact View"
          }
        >
          {isCompact ? (
            <Minimize2 className="h-3.5 w-3.5" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" />
          )}
          <span>{isCompact ? "Compact" : "Detail"}</span>
        </button>

        {/* 1-Click Fit View */}
        <button
          type="button"
          onClick={handleFitView}
          className="flex items-center gap-1.5 rounded-xl border border-neutral-700 bg-neutral-800 px-2.5 py-1.5 text-xs font-semibold text-neutral-300 hover:bg-neutral-700 hover:text-white transition-all"
          title="Fit whole workflow to screen"
        >
          <Scan className="h-3.5 w-3.5 text-sky-400" />
          <span className="hidden sm:inline">Fit View</span>
        </button>
      </div>

      <NodeCatalogDrawer
        open={showCatalog}
        onClose={() => setShowCatalog(false)}
        onSelectType={(type) => {
          addNode(type);
          setShowCatalog(false);
        }}
      />

      {/* Modern ReactFlow Canvas */}
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={workflowNodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodesDelete={onNodesDelete}
        onEdgesDelete={onEdgesDelete}
        deleteKeyCode={["Backspace", "Delete"]}
        onNodeDragStop={handleNodeDragStop}
        onConnect={onConnect}
        onNodeClick={(_, node) => {
          const found = workflow.nodes.find((n) => n.id === node.id);
          onSelectNode(found || null);
        }}
        onPaneClick={() => onSelectNode(null)}
        onDragOver={onDragOver}
        onDrop={onDrop}
        fitView
        minZoom={0.1}
        fitViewOptions={{ minZoom: 0.1, padding: 0.2 }}
      >
        <Background
          variant={BackgroundVariant.Dots}
          color="#334155"
          gap={20}
          size={1.2}
        />
        <Controls className="!border-neutral-800 !bg-neutral-900/90 !text-neutral-300 !rounded-xl !overflow-hidden shadow-2xl" />
        <MiniMap
          nodeColor="#6366f1"
          maskColor="rgba(10, 10, 12, 0.85)"
          className="!border-neutral-800 !bg-neutral-950 !rounded-xl shadow-2xl"
        />
      </ReactFlow>
    </div>
  );
}

export function WorkflowCanvas(props: WorkflowCanvasProps) {
  return (
    <ReactFlowProvider>
      <WorkflowCanvasInner {...props} />
    </ReactFlowProvider>
  );
}
