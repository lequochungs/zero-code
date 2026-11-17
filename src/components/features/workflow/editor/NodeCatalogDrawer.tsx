import React, { useState } from "react";
import {
  X,
  FolderGit2,
  GitFork,
  Search,
  Play,
  SlidersHorizontal,
  Brain,
  Code2,
  GitBranch,
  Sparkles,
  Zap,
  ShieldCheck,
  Timer,
  RotateCw,
  GitMerge,
  Layers,
  CheckCircle2,
  GripVertical,
} from "lucide-react";
import type { WorkflowNode } from "../../../../workflow/core/types";

interface NodeCatalogDrawerProps {
  open: boolean;
  onClose: () => void;
  onSelectType: (type: WorkflowNode["type"]) => void;
}

interface NodeDefinition {
  type: WorkflowNode["type"];
  title: string;
  category:
    "Triggers" | "Logic & Data" | "AI & Agents" | "Actions" | "Flow Control";
  description: string;
  badge: string;
  icon: React.ReactNode;
  gradient: string;
}

const CATALOG_ITEMS: NodeDefinition[] = [
  // Triggers
  {
    type: "trigger",
    title: "Trigger Event",
    category: "Triggers",
    badge: "START",
    description: "GitHub, Linear, Webhook, Cron, or Manual",
    icon: <Play className="h-4 w-4" />,
    gradient: "from-emerald-500 to-teal-600",
  },

  // AI & Agents
  {
    type: "llm",
    title: "LLM Fast Synthesis",
    category: "AI & Agents",
    badge: "TEXT AI",
    description:
      "Lightweight LLM for news summary, text generation, translation, without workspace worktree.",
    icon: <Brain className="h-4 w-4" />,
    gradient: "from-fuchsia-500 to-indigo-600",
  },
  {
    type: "agent",
    title: "AI Agent",
    category: "AI & Agents",
    badge: "AI",
    description: "Run Codex or AGY in a workspace with app-managed models",
    icon: <Sparkles className="h-4 w-4" />,
    gradient: "from-violet-500 to-indigo-600",
  },

  // Logic & Data
  {
    type: "code",
    title: "Custom Script",
    category: "Logic & Data",
    badge: "SCRIPT",
    description: "Run custom JavaScript or Bash with $input",
    icon: <Code2 className="h-4 w-4" />,
    gradient: "from-amber-600 to-rose-600",
  },
  {
    type: "condition",
    title: "Condition (If / Else)",
    category: "Logic & Data",
    badge: "IF / ELSE",
    description: "Branch flow via JSONata: IN A, IN B -> MATCH, ELSE",
    icon: <GitBranch className="h-4 w-4" />,
    gradient: "from-amber-500 to-orange-600",
  },
  {
    type: "const",
    title: "Constants & Baseline",
    category: "Logic & Data",
    badge: "STATIC",
    description: "Define static threshold or baseline variables",
    icon: <SlidersHorizontal className="h-4 w-4" />,
    gradient: "from-blue-600 to-indigo-700",
  },

  {
    type: "workspace",
    title: "Workspace",
    category: "Actions",
    badge: "REPOSITORY",
    description:
      "Select a registered repository and verify the event belongs to it",
    icon: <FolderGit2 className="h-4 w-4" />,
    gradient: "from-teal-500 to-cyan-600",
  },
  {
    type: "worktree",
    title: "Worktree",
    category: "Actions",
    badge: "ISOLATE",
    description: "Create an isolated branch and directory for this run",
    icon: <GitFork className="h-4 w-4" />,
    gradient: "from-teal-500 to-cyan-600",
  },
  // Actions
  {
    type: "action",
    title: "Execute Action",
    category: "Actions",
    badge: "ACTION",
    description: "GitHub PR/Comment, Linear, HTTP, Shell",
    icon: <Zap className="h-4 w-4" />,
    gradient: "from-cyan-500 to-blue-600",
  },

  // Flow Control
  {
    type: "gate",
    title: "Approval Gate",
    category: "Flow Control",
    badge: "GATE",
    description: "Pause run for human approval in Inbox / Telegram",
    icon: <ShieldCheck className="h-4 w-4" />,
    gradient: "from-pink-500 to-rose-600",
  },
  {
    type: "wait",
    title: "Wait Delay",
    category: "Flow Control",
    badge: "DELAY",
    description: "Delay execution (e.g. 10s, 5m, 1h)",
    icon: <Timer className="h-4 w-4" />,
    gradient: "from-amber-600 to-yellow-600",
  },
  {
    type: "loop",
    title: "Loop (For Each)",
    category: "Flow Control",
    badge: "ITERATE",
    description: "Iterate sequentially over array items",
    icon: <RotateCw className="h-4 w-4" />,
    gradient: "from-fuchsia-600 to-pink-600",
  },
  {
    type: "parallel",
    title: "Parallel Branches",
    category: "Flow Control",
    badge: "FAN OUT",
    description: "Run ordered node paths concurrently and join the results",
    icon: <GitMerge className="h-4 w-4" />,
    gradient: "from-sky-600 to-indigo-600",
  },
  {
    type: "subflow",
    title: "Subflow",
    category: "Flow Control",
    badge: "CHILD",
    description: "Execute reusable child workflow",
    icon: <Layers className="h-4 w-4" />,
    gradient: "from-teal-500 to-emerald-700",
  },
  {
    type: "end",
    title: "End Workflow",
    category: "Flow Control",
    badge: "STOP",
    description: "Explicitly stop workflow execution",
    icon: <CheckCircle2 className="h-4 w-4" />,
    gradient: "from-slate-600 to-neutral-700",
  },
];

export function NodeCatalogDrawer({
  open,
  onClose,
  onSelectType,
}: NodeCatalogDrawerProps) {
  const [search, setSearch] = useState("");

  if (!open) return null;

  const filteredItems = CATALOG_ITEMS.filter(
    (item) =>
      item.title.toLowerCase().includes(search.toLowerCase()) ||
      item.description.toLowerCase().includes(search.toLowerCase()),
  );

  return (
    <div className="absolute left-0 top-0 bottom-0 z-30 flex w-72 flex-col border-r border-neutral-800 bg-neutral-950/95 text-neutral-100 shadow-2xl backdrop-blur-xl">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3 bg-neutral-900/60">
        <div>
          <h3 className="text-xs font-bold text-white uppercase tracking-wider">
            Nodes Palette
          </h3>
          <p className="text-[10px] text-sky-400 font-medium">
            Drag onto canvas or click to add
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close node palette"
          className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-white"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Search */}
      <div className="p-3 border-b border-neutral-800/60">
        <div className="flex items-center gap-2 rounded-xl border border-neutral-800 bg-neutral-900/90 px-2.5 py-1.5">
          <Search className="h-3.5 w-3.5 text-neutral-500 shrink-0" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search blocks..."
            aria-label="Search node palette"
            className="w-full bg-transparent text-xs text-white placeholder-neutral-500 focus:outline-none"
          />
        </div>
      </div>

      {/* Draggable Items List */}
      <div className="flex-1 overflow-y-auto p-3 space-y-2">
        {filteredItems.map((item) => (
          <button
            key={item.type}
            type="button"
            onDragStart={(e) => {
              e.dataTransfer.setData("application/reactflow/type", item.type);
              e.dataTransfer.effectAllowed = "move";
            }}
            draggable
            onClick={() => {
              onSelectType(item.type);
            }}
            className="group flex w-full cursor-grab active:cursor-grabbing items-center gap-3 rounded-xl border border-neutral-800/80 bg-neutral-900/60 p-2.5 text-left transition-all hover:border-neutral-700 hover:bg-neutral-800/80 hover:shadow-lg focus-visible:outline-2 focus-visible:outline-sky-400"
          >
            <GripVertical className="h-3.5 w-3.5 text-neutral-600 group-hover:text-neutral-400 shrink-0" />
            <div
              className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-gradient-to-br ${item.gradient} text-white shadow-md`}
            >
              {item.icon}
            </div>
            <div className="min-w-0 flex-1">
              <div className="text-xs font-bold text-white group-hover:text-sky-400 transition-colors truncate">
                {item.title}
              </div>
              <div className="text-[10px] text-neutral-400 truncate">
                {item.description}
              </div>
            </div>
          </button>
        ))}
      </div>
    </div>
  );
}
