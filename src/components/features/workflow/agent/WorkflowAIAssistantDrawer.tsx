import React, { useState, useRef, useEffect } from "react";
import {
  X,
  Sparkles,
  Send,
  Loader2,
  Check,
  Copy,
  Code,
  GitBranch,
  Bot,
  Zap,
  RotateCcw,
  Layers,
} from "lucide-react";
import { toast } from "react-hot-toast";
import { Link } from "react-router";
import type { Workflow } from "../../../../workflow/core/types";
import { toToml } from "../../../../workflow/core/stringify";
import {
  WORKFLOW_AGENT_SYSTEM_PROMPT,
  parseAgentWorkflowResponse,
  synthesizeWorkflowFallback,
  autoArrangeWorkflowNodes,
  type AgentWorkflowResult,
} from "../../../../workflow/core/ai-assistant";
import { completeLLM } from "../../../../workflow/client/api";
import { useProviders } from "#/api/providers";

const LAST_MODEL_KEY = "zc.workflow-ai.model";

interface Message {
  id: string;
  sender: "user" | "assistant";
  text: string;
  result?: AgentWorkflowResult;
  timestamp: number;
}

interface WorkflowAIAssistantDrawerProps {
  open: boolean;
  onClose: () => void;
  workflow: Workflow;
  onApplyWorkflow: (updated: Workflow) => void;
}

const QUICK_PROMPTS = [
  {
    label: "GitHub PR Code Review",
    prompt:
      "Build a workflow that runs when a GitHub pull request opens: a Codex agent reviews the diff for bugs and security issues, comments on the PR, then sends a Telegram notification.",
  },
  {
    label: "Daily Scheduled Health Report",
    prompt:
      "Build a workflow on a 9:00 AM daily cron: call a health HTTP API, let an LLM summarise anomalies, and post the report to Telegram.",
  },
  {
    label: "Add Telegram Notification",
    prompt:
      "Add a Telegram action node at the end of this workflow to post the result.",
  },
  {
    label: "Add Approval Gate",
    prompt:
      "Add an approval gate node so a human confirms before the next step runs.",
  },
  {
    label: "Auto-arrange Layout",
    prompt: "Recompute the node coordinates and tidy the layout on the canvas.",
  },
];

export function WorkflowAIAssistantDrawer({
  open,
  onClose,
  workflow,
  onApplyWorkflow,
}: WorkflowAIAssistantDrawerProps) {
  const [messages, setMessages] = useState<Message[]>([
    {
      id: "welcome",
      sender: "assistant",
      text: "Describe the flow you want in words and I will build the nodes and edges for you. Pick a suggestion below or type a request to get started.",
      timestamp: Date.now(),
    },
  ]);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const [loadingStep, setLoadingStep] = useState("");
  const [mode, setMode] = useState<"modify" | "new">("modify");
  const [showTomlId, setShowTomlId] = useState<string | null>(null);
  const [appliedId, setAppliedId] = useState<string | null>(null);

  // The builder talks directly to an app-managed OpenAI-compatible provider.
  const providerList = useProviders();
  const [providerId, setProviderId] = useState<string>("");
  const [modelId, setModelId] = useState<string>("");

  const selectedProvider =
    providerList.providers.find((p) => p.id === providerId) ??
    providerList.providers.find(
      (p) => p.id === providerList.default_provider,
    ) ??
    providerList.providers[0] ??
    null;

  // Restore the last model the user picked, else fall back to the default.
  useEffect(() => {
    if (providerId || providerList.providers.length === 0) return;
    let saved: { provider?: string; model?: string } = {};
    try {
      saved = JSON.parse(localStorage.getItem(LAST_MODEL_KEY) ?? "{}");
    } catch {
      saved = {};
    }
    const savedProvider = providerList.providers.find(
      (p) => p.id === saved.provider,
    );
    const chosenProvider =
      savedProvider ??
      providerList.providers.find(
        (p) => p.id === providerList.default_provider,
      ) ??
      providerList.providers[0];
    setProviderId(chosenProvider.id);
    const savedModel = chosenProvider.models.find((m) => m.id === saved.model);
    setModelId(savedModel?.id ?? chosenProvider.default_model);
  }, [providerList.providers, providerList.default_provider, providerId]);

  useEffect(() => {
    if (!providerId || !modelId) return;
    localStorage.setItem(
      LAST_MODEL_KEY,
      JSON.stringify({ provider: providerId, model: modelId }),
    );
  }, [providerId, modelId]);

  const messagesEndRef = useRef<HTMLDivElement>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (open) {
      setTimeout(() => textareaRef.current?.focus(), 150);
    }
  }, [open]);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading]);

  if (!open) return null;

  const handleSend = async (userPromptText?: string) => {
    const textToSend = (userPromptText ?? input).trim();
    if (!textToSend || loading) return;

    setInput("");
    const userMsg: Message = {
      id: `user-${Date.now()}`,
      sender: "user",
      text: textToSend,
      timestamp: Date.now(),
    };
    setMessages((prev) => [...prev, userMsg]);
    setLoading(true);
    setLoadingStep("Reading the current workflow...");

    try {
      const currentToml = toToml(workflow);
      const isModifyMode = mode === "modify";

      let promptPayload = textToSend;
      if (isModifyMode) {
        promptPayload = `Current workflow TOML:
\`\`\`toml
${currentToml}
\`\`\`

User Request: ${textToSend}

Please update or extend the existing workflow to satisfy the request.`;
      } else {
        promptPayload = `Create a brand new workflow from scratch based on this requirement: ${textToSend}`;
      }

      let agentResult: AgentWorkflowResult | null = null;

      // Check if user specifically asks for auto-arrange layout
      const lower = textToSend.toLowerCase();
      if (
        lower.includes("sắp xếp") ||
        lower.includes("arrange") ||
        lower.includes("layout") ||
        lower.includes("căn lề")
      ) {
        const arranged = autoArrangeWorkflowNodes(workflow);
        agentResult = {
          explanation:
            "Recomputed every node position and re-laid the graph along its DAG order.",
          changes_summary: [
            "Recomputed the display coordinates for each node.",
          ],
          workflow: arranged,
          toml: toToml(arranged),
          source: "offline",
        };
      } else {
        // Try calling real LLM completion
        try {
          setLoadingStep("Generating nodes and edges...");
          const llmRes = await completeLLM({
            ...(selectedProvider ? { provider: selectedProvider.id } : {}),
            ...(modelId ? { model: modelId } : {}),
            prompt: promptPayload,
            system_prompt: WORKFLOW_AGENT_SYSTEM_PROMPT,
          });

          setLoadingStep("Validating the generated schema...");
          agentResult = {
            ...parseAgentWorkflowResponse(
              llmRes.text,
              isModifyMode ? workflow : undefined,
            ),
            source: "model",
          };
        } catch (llmErr) {
          console.warn(
            "LLM complete failed, switching to Smart Synthesizer:",
            llmErr,
          );
          toast.error(
            `The model did not answer (${
              llmErr instanceof Error ? llmErr.message : String(llmErr)
            }). Falling back to the offline generator.`,
            { duration: 6000 },
          );
          // Graceful fallback: Synthesize using intelligent rule engine
          setLoadingStep("Synthesising the workflow locally...");
          agentResult = {
            ...synthesizeWorkflowFallback(
              textToSend,
              isModifyMode ? workflow : undefined,
            ),
            source: "offline",
          };
        }
      }

      if (!agentResult) {
        throw new Error(
          "Could not build a workflow from that request. Try a more specific description.",
        );
      }

      const assistantMsg: Message = {
        id: `assistant-${Date.now()}`,
        sender: "assistant",
        text: agentResult.explanation,
        result: agentResult,
        timestamp: Date.now(),
      };

      setMessages((prev) => [...prev, assistantMsg]);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      toast.error(errMsg);
      setMessages((prev) => [
        ...prev,
        {
          id: `assistant-err-${Date.now()}`,
          sender: "assistant",
          text: `⚠️ Something went wrong: ${errMsg}`,
          timestamp: Date.now(),
        },
      ]);
    } finally {
      setLoading(false);
      setLoadingStep("");
    }
  };

  const handleApply = (msgId: string, wf: Workflow) => {
    onApplyWorkflow(wf);
    setAppliedId(msgId);
    toast.success("Workflow applied to the canvas.");
  };

  const handleCopyToml = (toml: string) => {
    navigator.clipboard.writeText(toml);
    toast.success("TOML copied to the clipboard.");
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex w-full flex-col border-l border-neutral-800 bg-neutral-900/98 shadow-2xl backdrop-blur-md sm:w-[500px] md:w-[560px]">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-neutral-800/80 bg-neutral-900/90 px-4 py-3">
        <div className="flex items-center gap-2.5">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-gradient-to-tr from-indigo-600 to-purple-500 shadow-md shadow-indigo-500/20">
            <Sparkles className="h-4 w-4 text-white" />
          </div>
          <div>
            <h2 className="text-sm font-semibold text-neutral-100 flex items-center gap-2">
              AI Workflow Architect
              <span className="rounded-full bg-indigo-500/10 px-2 py-0.5 text-[10px] font-medium text-indigo-400 border border-indigo-500/20">
                Assistant
              </span>
            </h2>
            <p className="text-[11px] text-neutral-400">
              Describe a flow and let the model build the graph
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-white transition-colors"
          title="Close"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Mode & Context Banner */}
      <div className="flex items-center justify-between border-b border-neutral-800/60 bg-neutral-950/40 px-4 py-2 text-xs">
        <div className="flex items-center gap-1.5 text-neutral-400">
          <Layers className="h-3.5 w-3.5 text-indigo-400" />
          <span className="truncate max-w-[170px] font-medium text-neutral-300">
            {workflow.name || "Untitled"}
          </span>
          <span className="text-neutral-500">
            ({workflow.nodes.length} nodes, {workflow.edges.length} edges)
          </span>
        </div>

        <div className="flex items-center rounded-lg border border-neutral-800 bg-neutral-900 p-0.5">
          <button
            type="button"
            onClick={() => setMode("modify")}
            className={`rounded px-2 py-1 text-[11px] font-medium transition-all ${
              mode === "modify"
                ? "bg-indigo-600 text-white shadow-sm"
                : "text-neutral-400 hover:text-neutral-200"
            }`}
            title="Extend the workflow you have open"
          >
            Modify current
          </button>
          <button
            type="button"
            onClick={() => setMode("new")}
            className={`rounded px-2 py-1 text-[11px] font-medium transition-all ${
              mode === "new"
                ? "bg-indigo-600 text-white shadow-sm"
                : "text-neutral-400 hover:text-neutral-200"
            }`}
            title="Start from an empty workflow"
          >
            New workflow
          </button>
        </div>
      </div>

      {/* Model / Provider picker */}
      <div className="flex flex-wrap items-center gap-2 border-b border-neutral-800/60 bg-neutral-950/60 px-4 py-2">
        <span className="flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
          <Bot className="h-3 w-3 text-indigo-400" />
          Model
        </span>

        {providerList.providers.length === 0 ? (
          <span className="text-[11px] text-amber-300/90">
            {providerList.error
              ? `Could not load providers: ${providerList.error}`
              : "No providers configured."}{" "}
            <Link
              to="/settings/providers"
              className="underline decoration-dotted hover:text-amber-200"
            >
              Configure in Settings → Providers
            </Link>
          </span>
        ) : (
          <>
            <select
              aria-label="LLM provider"
              value={selectedProvider?.id ?? ""}
              onChange={(e) => {
                const next = providerList.providers.find(
                  (p) => p.id === e.target.value,
                );
                setProviderId(e.target.value);
                setModelId(next?.default_model ?? "");
              }}
              disabled={loading}
              className="max-w-[150px] rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px] text-neutral-200 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
            >
              {providerList.providers.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                  {p.id === providerList.default_provider ? " (default)" : ""}
                </option>
              ))}
            </select>

            <select
              aria-label="Model"
              value={modelId}
              onChange={(e) => setModelId(e.target.value)}
              disabled={loading || !selectedProvider}
              className="max-w-[210px] rounded-lg border border-neutral-700 bg-neutral-900 px-2 py-1 text-[11px] text-neutral-200 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
            >
              {(selectedProvider?.models ?? []).length === 0 ? (
                <option value={modelId}>{modelId || "—"}</option>
              ) : (
                selectedProvider?.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.name || m.id}
                  </option>
                ))
              )}
            </select>

            <Link
              to="/settings/providers"
              className="ml-auto text-[10px] text-neutral-500 underline decoration-dotted hover:text-neutral-300"
              title="Add or edit providers in Settings"
            >
              Manage providers
            </Link>
          </>
        )}
      </div>

      {/* Chat Messages */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
        {messages.map((msg) => (
          <div
            key={msg.id}
            className={`flex flex-col ${
              msg.sender === "user" ? "items-end" : "items-start"
            }`}
          >
            <div
              className={`max-w-[92%] rounded-2xl p-3.5 text-xs leading-relaxed shadow-sm ${
                msg.sender === "user"
                  ? "bg-indigo-600 text-white rounded-tr-none"
                  : "bg-neutral-800/90 text-neutral-200 border border-neutral-700/60 rounded-tl-none"
              }`}
            >
              {msg.sender === "assistant" && (
                <div className="flex items-center gap-1.5 mb-1.5 text-[11px] font-medium text-indigo-400">
                  <Bot className="h-3.5 w-3.5" />
                  <span>Agent Architect</span>
                  {msg.result?.source === "offline" && (
                    <span
                      className="rounded bg-amber-500/10 px-1.5 py-0.5 text-[9px] font-normal text-amber-300"
                      title="Built by the offline generator because the model request failed"
                    >
                      offline
                    </span>
                  )}
                </div>
              )}

              <p className="whitespace-pre-wrap">{msg.text}</p>

              {msg.result && (
                <div className="mt-3 pt-3 border-t border-neutral-700/60 space-y-2.5">
                  {msg.result.changes_summary && (
                    <div className="space-y-1">
                      <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400">
                        Changes:
                      </span>
                      <ul className="space-y-0.5 text-[11px] text-neutral-300">
                        {msg.result.changes_summary.map((item, idx) => (
                          <li key={idx} className="flex items-center gap-1.5">
                            <span className="h-1 w-1 rounded-full bg-indigo-400 shrink-0" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}

                  {/* Summary card */}
                  <div className="rounded-lg border border-neutral-700 bg-neutral-900/80 p-2.5">
                    <div className="flex items-center justify-between text-[11px] font-medium text-neutral-300 mb-1.5">
                      <span className="flex items-center gap-1.5">
                        <GitBranch className="h-3.5 w-3.5 text-indigo-400" />
                        {msg.result.workflow.name}
                      </span>
                      <span className="rounded bg-neutral-800 px-1.5 py-0.5 text-[10px] text-neutral-400">
                        {msg.result.workflow.nodes.length} nodes ·{" "}
                        {msg.result.workflow.edges.length} edges
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1 mt-1">
                      {msg.result.workflow.nodes.map((n) => (
                        <span
                          key={n.id}
                          className="rounded border border-neutral-700/60 bg-neutral-800/80 px-1.5 py-0.5 text-[10px] text-neutral-300 font-mono"
                        >
                          {n.id} ({n.type})
                        </span>
                      ))}
                    </div>
                  </div>

                  {/* Action Buttons */}
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handleApply(msg.id, msg.result!.workflow)}
                      className={`flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold shadow-sm transition-all ${
                        appliedId === msg.id
                          ? "bg-emerald-600 text-white"
                          : "bg-indigo-600 text-white hover:bg-indigo-500"
                      }`}
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>
                        {appliedId === msg.id ? "Applied" : "Apply to canvas"}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() =>
                        setShowTomlId(showTomlId === msg.id ? null : msg.id)
                      }
                      className="flex items-center gap-1.5 rounded-lg border border-neutral-700 bg-neutral-800/80 px-2.5 py-1.5 text-xs font-medium text-neutral-300 hover:bg-neutral-700 hover:text-white transition-colors"
                    >
                      <Code className="h-3.5 w-3.5" />
                      <span>
                        {showTomlId === msg.id ? "Hide TOML" : "View TOML"}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleCopyToml(msg.result!.toml)}
                      className="rounded-lg border border-neutral-700 p-1.5 text-neutral-400 hover:bg-neutral-800 hover:text-white transition-colors"
                      title="Copy TOML"
                    >
                      <Copy className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  {showTomlId === msg.id && (
                    <pre className="mt-2 max-h-52 overflow-auto rounded-lg border border-neutral-800 bg-neutral-950 p-2.5 font-mono text-[10px] text-neutral-300 leading-relaxed">
                      {msg.result.toml}
                    </pre>
                  )}
                </div>
              )}
            </div>
          </div>
        ))}

        {loading && (
          <div className="flex flex-col items-start">
            <div className="flex items-center gap-2.5 rounded-2xl rounded-tl-none border border-neutral-700/60 bg-neutral-800/90 p-3.5 text-xs text-neutral-300 shadow-sm">
              <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
              <span className="animate-pulse">
                {loadingStep || "Working..."}
              </span>
            </div>
          </div>
        )}

        <div ref={messagesEndRef} />
      </div>

      {/* Quick Prompts */}
      <div className="border-t border-neutral-800/60 bg-neutral-950/40 px-3.5 py-2">
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[10px] font-semibold uppercase tracking-wider text-neutral-400 flex items-center gap-1">
            <Zap className="h-3 w-3 text-amber-400" />
            Suggestions
          </span>
          <button
            type="button"
            onClick={() =>
              setMessages([
                {
                  id: "welcome",
                  sender: "assistant",
                  text: "Conversation cleared. Describe the workflow you want.",
                  timestamp: Date.now(),
                },
              ])
            }
            className="text-[10px] text-neutral-500 hover:text-neutral-300 flex items-center gap-1"
            title="Reset the conversation"
          >
            <RotateCcw className="h-2.5 w-2.5" />
            Reset
          </button>
        </div>

        <div className="flex flex-wrap gap-1.5">
          {QUICK_PROMPTS.map((qp, idx) => (
            <button
              key={idx}
              type="button"
              disabled={loading}
              onClick={() => handleSend(qp.prompt)}
              className="rounded-full border border-neutral-800 bg-neutral-900/90 px-2.5 py-1 text-[11px] text-neutral-300 hover:border-indigo-500/40 hover:bg-indigo-950/20 hover:text-indigo-200 transition-all text-left truncate max-w-[240px]"
            >
              {qp.label}
            </button>
          ))}
        </div>
      </div>

      {/* Input Form */}
      <div className="border-t border-neutral-800 bg-neutral-900/95 p-3.5">
        <div className="relative flex items-end rounded-xl border border-neutral-700/80 bg-neutral-950/80 p-1.5 focus-within:border-indigo-500 transition-colors">
          <textarea
            ref={textareaRef}
            value={input}
            onChange={(e) => setInput(e.target.value)}
            onKeyDown={handleKeyDown}
            disabled={loading}
            placeholder="Describe a workflow (e.g. on a GitHub webhook, run a Codex review, then send Telegram)..."
            rows={2}
            className="flex-1 resize-none bg-transparent px-2.5 py-1 text-xs text-neutral-200 placeholder-neutral-500 focus:outline-none"
          />

          <button
            type="button"
            disabled={!input.trim() || loading}
            onClick={() => handleSend()}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-indigo-600 text-white disabled:opacity-30 disabled:cursor-not-allowed hover:bg-indigo-500 transition-colors shadow-sm"
            title="Send (Enter)"
          >
            {loading ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Send className="h-4 w-4" />
            )}
          </button>
        </div>
        <p className="mt-1.5 text-center text-[10px] text-neutral-500">
          <kbd className="rounded bg-neutral-800 px-1 py-0.5 font-mono text-[9px]">
            Enter
          </kbd>{" "}
          to send,{" "}
          <kbd className="rounded bg-neutral-800 px-1 py-0.5 font-mono text-[9px]">
            Shift + Enter
          </kbd>{" "}
          for a new line
        </p>
      </div>
    </div>
  );
}
