import React, { useState } from "react";
import {
  X,
  Search,
  Play,
  SlidersHorizontal,
  Code2,
  GitBranch,
  Sparkles,
  Zap,
  ShieldCheck,
  Timer,
  RotateCw,
  Layers,
  CheckCircle2,
  ChevronRight,
} from "lucide-react";
import type { WorkflowNode } from "../../../../workflow/core/types";

interface NodeCatalogModalProps {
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
    description:
      "Start the flow from a GitHub event, Linear ticket update, Webhook, Cron schedule, or Manual click.",
    icon: <Play className="h-5 w-5" />,
    gradient: "from-emerald-500 to-teal-600",
  },

  // AI
  {
    type: "agent",
    title: "AI Agent",
    category: "AI & Agents",
    badge: "AI",
    description:
      "Simulated agent step — records the provider, workspace and prompt for a future agent runtime.",
    icon: <Sparkles className="h-5 w-5" />,
    gradient: "from-violet-500 to-indigo-600",
  },

  // Logic & Data
  {
    type: "code",
    title: "Custom Script",
    category: "Logic & Data",
    badge: "SCRIPT",
    description:
      "Write clean JavaScript or Bash to transform data, filter lists, or run calculations via $input.",
    icon: <Code2 className="h-5 w-5" />,
    gradient: "from-amber-600 to-rose-600",
  },
  {
    type: "condition",
    title: "Condition (If / Else)",
    category: "Logic & Data",
    badge: "IF / ELSE",
    description:
      "Branch your flow based on JSONata expressions with 2 inputs (IN A, IN B) and 2 outputs (MATCH, ELSE).",
    icon: <GitBranch className="h-5 w-5" />,
    gradient: "from-amber-500 to-orange-600",
  },
  {
    type: "const",
    title: "Constants & Baseline",
    category: "Logic & Data",
    badge: "STATIC",
    description:
      "Define baseline values, threshold numbers, or fixed configuration variables to feed into Condition or Code.",
    icon: <SlidersHorizontal className="h-5 w-5" />,
    gradient: "from-blue-600 to-indigo-700",
  },

  // Actions
  {
    type: "action",
    title: "Execute Action",
    category: "Actions",
    badge: "ACTION",
    description:
      "Perform external actions: create GitHub PR, comment on Linear ticket, send HTTP request, or run shell command.",
    icon: <Zap className="h-5 w-5" />,
    gradient: "from-cyan-500 to-blue-600",
  },

  // Flow Control
  {
    type: "gate",
    title: "Human Approval Gate",
    category: "Flow Control",
    badge: "APPROVAL",
    description:
      "Pause the run until a human clicks Approve / Reject via Web Inbox or Telegram Bot buttons.",
    icon: <ShieldCheck className="h-5 w-5" />,
    gradient: "from-pink-500 to-rose-600",
  },
  {
    type: "wait",
    title: "Wait / Delay",
    category: "Flow Control",
    badge: "DELAY",
    description:
      "Delay execution for a specific duration (e.g. 10s, 5m, 1h) or until a future timestamp.",
    icon: <Timer className="h-5 w-5" />,
    gradient: "from-amber-600 to-yellow-600",
  },
  {
    type: "loop",
    title: "Loop (For Each)",
    category: "Flow Control",
    badge: "ITERATE",
    description:
      "Iterate sequentially over an array of items with loop safety guards.",
    icon: <RotateCw className="h-5 w-5" />,
    gradient: "from-fuchsia-600 to-pink-600",
  },
  {
    type: "subflow",
    title: "Execute Subflow",
    category: "Flow Control",
    badge: "SUBFLOW",
    description: "Call and execute another reusable child workflow.",
    icon: <Layers className="h-5 w-5" />,
    gradient: "from-teal-500 to-emerald-700",
  },
  {
    type: "end",
    title: "End Workflow",
    category: "Flow Control",
    badge: "TERMINATE",
    description:
      "Explicitly stop and finish the workflow execution with Success, Failed, or Cancelled status.",
    icon: <CheckCircle2 className="h-5 w-5" />,
    gradient: "from-slate-600 to-neutral-700",
  },
];

const CATEGORIES = [
  "All",
  "Triggers",
  "AI & Agents",
  "Logic & Data",
  "Actions",
  "Flow Control",
] as const;

export function NodeCatalogModal({
  open,
  onClose,
  onSelectType,
}: NodeCatalogModalProps) {
  const [search, setSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState<string>("All");

  if (!open) return null;

  const filteredItems = CATALOG_ITEMS.filter((item) => {
    const matchesSearch =
      item.title.toLowerCase().includes(search.toLowerCase()) ||
      item.description.toLowerCase().includes(search.toLowerCase()) ||
      item.badge.toLowerCase().includes(search.toLowerCase());
    const matchesCategory =
      selectedCategory === "All" || item.category === selectedCategory;
    return matchesSearch && matchesCategory;
  });

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-md transition-opacity">
      <div className="flex h-[620px] w-full max-w-3xl flex-col rounded-2xl border border-neutral-800 bg-neutral-950 text-neutral-100 shadow-2xl overflow-hidden">
        {/* Search Header */}
        <div className="flex items-center gap-3 border-b border-neutral-800/80 px-6 py-4 bg-neutral-900/60">
          <Search className="h-5 w-5 text-neutral-400 shrink-0" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search nodes... (e.g. Code, Agent, GitHub, Condition, Gate)"
            className="w-full bg-transparent text-sm text-white placeholder-neutral-500 focus:outline-none"
          />
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Category Tabs */}
        <div className="flex items-center gap-1.5 border-b border-neutral-800/60 px-6 py-2.5 bg-neutral-900/30 overflow-x-auto">
          {CATEGORIES.map((cat) => (
            <button
              key={cat}
              type="button"
              onClick={() => setSelectedCategory(cat)}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition-all ${
                selectedCategory === cat
                  ? "bg-sky-500 text-white shadow-md shadow-sky-500/20"
                  : "text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
              }`}
            >
              {cat}
            </button>
          ))}
        </div>

        {/* Items List */}
        <div className="flex-1 overflow-y-auto p-6 space-y-2.5">
          {filteredItems.length === 0 ? (
            <div className="py-20 text-center text-sm text-neutral-500">
              No nodes matching &quot;{search}&quot;
            </div>
          ) : (
            filteredItems.map((item) => (
              <button
                key={item.type}
                type="button"
                onClick={() => {
                  onSelectType(item.type);
                  onClose();
                }}
                onDragStart={(e) => {
                  e.dataTransfer.setData(
                    "application/reactflow/type",
                    item.type,
                  );
                  e.dataTransfer.effectAllowed = "move";
                }}
                draggable
                className="group flex w-full cursor-grab active:cursor-grabbing items-center justify-between rounded-2xl border border-neutral-800/80 bg-neutral-900/50 p-4 text-left transition-all hover:border-neutral-700 hover:bg-neutral-800/70 hover:scale-[1.008]"
              >
                <div className="flex items-center gap-4 min-w-0">
                  <div
                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${item.gradient} text-white shadow-md`}
                  >
                    {item.icon}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-bold text-white group-hover:text-sky-400 transition-colors">
                        {item.title}
                      </span>
                      <span className="rounded-full bg-neutral-800 px-2 py-0.5 text-[9px] font-bold uppercase tracking-wider text-neutral-400">
                        {item.badge}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-neutral-400 leading-relaxed truncate max-w-lg">
                      {item.description}
                    </p>
                  </div>
                </div>

                <div className="flex items-center gap-1 text-neutral-500 group-hover:text-white transition-colors pl-4">
                  <span className="text-xs font-medium opacity-0 group-hover:opacity-100 transition-opacity">
                    Add
                  </span>
                  <ChevronRight className="h-4 w-4" />
                </div>
              </button>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
