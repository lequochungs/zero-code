import React from "react";
import { Trash2, X } from "lucide-react";
import type { WorkflowNode } from "../../../../workflow/core/types";
import {
  CONNECTOR_REGISTRY,
  getAllConnectors,
} from "../../../../workflow/core/registry";
import { VariablePicker } from "./VariablePicker";

interface WorkflowPropertiesPanelProps {
  node: WorkflowNode | null;
  allNodes: WorkflowNode[];
  onUpdateNode: (updated: WorkflowNode) => void;
  onDeleteNode: (nodeId: string) => void;
  onClose: () => void;
}

export function WorkflowPropertiesPanel({
  node,
  allNodes,
  onUpdateNode,
  onDeleteNode,
  onClose,
}: WorkflowPropertiesPanelProps) {
  if (!node) {
    return (
      <div className="hidden h-full w-80 flex-col items-center justify-center border-l border-neutral-800 bg-neutral-900/60 p-6 text-center text-sm text-neutral-500 md:flex">
        Click a node on the canvas to configure its properties
      </div>
    );
  }

  const updateFields = (fields: Record<string, unknown>) => {
    onUpdateNode({
      ...node,
      ...fields,
    } as WorkflowNode);
  };

  const updateField = (field: string, value: unknown) => {
    onUpdateNode({
      ...node,
      [field]: value,
    } as WorkflowNode);
  };

  const connectors = getAllConnectors();

  return (
    <div className="absolute inset-y-0 right-0 z-30 flex h-full w-[min(100%,20rem)] flex-col border-l border-neutral-800 bg-neutral-900 text-neutral-200 shadow-2xl md:static md:z-auto md:shadow-none">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-neutral-800 px-4 py-3">
        <div>
          <span className="rounded bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-sky-400">
            {node.type}
          </span>
          <h3 className="text-sm font-semibold text-neutral-100">
            {node.name || node.id}
          </h3>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Body Form */}
      <div className="flex-1 space-y-4 overflow-y-auto p-4 text-xs">
        {/* Node ID */}
        <div>
          <span className="mb-1 block font-medium text-neutral-400">
            Node ID
          </span>
          <input
            type="text"
            value={node.id}
            disabled
            className="w-full rounded border border-neutral-800 bg-neutral-950 px-2.5 py-1.5 font-mono text-neutral-400"
          />
        </div>

        {/* Node Name */}
        <div>
          <span className="mb-1 block font-medium text-neutral-400">
            Display Name
          </span>
          <input
            type="text"
            value={node.name || ""}
            onChange={(e) => updateField("name", e.target.value)}
            placeholder="e.g. Filter Bugs Only"
            className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200 focus:border-sky-500 focus:outline-none"
          />
        </div>

        {/* Const Node fields */}
        {node.type === "const" && (
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-neutral-300">
                Constants & Variables
              </span>
              <button
                type="button"
                onClick={() => {
                  const currentVals =
                    (node.values as Record<string, unknown>) || {};
                  const newKey = `var_${Object.keys(currentVals).length + 1}`;
                  updateField("values", { ...currentVals, [newKey]: "" });
                }}
                className="rounded bg-sky-500/10 px-2 py-1 text-[11px] font-semibold text-sky-400 hover:bg-sky-500/20"
              >
                + Add Variable
              </button>
            </div>

            <p className="text-[11px] text-neutral-500 leading-relaxed">
              Define static baseline values, thresholds, or configurations to
              feed into Condition, Code, or Action nodes.
            </p>

            <div className="space-y-2 pt-1">
              {Object.entries(
                (node.values as Record<string, unknown>) || {},
              ).map(([key, val], idx) => (
                <div
                  key={idx}
                  className="rounded-xl border border-neutral-800 bg-neutral-950/80 p-2.5 space-y-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[10px] font-mono text-neutral-500 uppercase">
                      Variable #{idx + 1}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const currentVals = {
                          ...((node.values as Record<string, unknown>) || {}),
                        };
                        delete currentVals[key];
                        updateField("values", currentVals);
                      }}
                      className="text-neutral-500 hover:text-rose-400 p-0.5 text-xs"
                      title="Remove Variable"
                    >
                      &times;
                    </button>
                  </div>

                  <div className="grid grid-cols-2 gap-2">
                    <div>
                      <span className="text-[10px] text-neutral-400 block mb-0.5">
                        Name
                      </span>
                      <input
                        type="text"
                        value={key}
                        onChange={(e) => {
                          const newKeyName = e.target.value.trim();
                          if (!newKeyName) return;
                          const currentVals = {
                            ...((node.values as Record<string, unknown>) || {}),
                          };
                          const existingVal = currentVals[key];
                          delete currentVals[key];
                          currentVals[newKeyName] = existingVal;
                          updateField("values", currentVals);
                        }}
                        placeholder="key"
                        className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1 font-mono text-xs text-neutral-200 focus:border-sky-500 focus:outline-none"
                      />
                    </div>
                    <div>
                      <span className="text-[10px] text-neutral-400 block mb-0.5">
                        Value
                      </span>
                      <input
                        type="text"
                        value={
                          typeof val === "object"
                            ? JSON.stringify(val)
                            : String(val ?? "")
                        }
                        onChange={(e) => {
                          let parsedVal: unknown = e.target.value;
                          if (e.target.value === "true") parsedVal = true;
                          else if (e.target.value === "false")
                            parsedVal = false;
                          else if (
                            !isNaN(Number(e.target.value)) &&
                            e.target.value !== ""
                          )
                            parsedVal = Number(e.target.value);
                          const currentVals = {
                            ...((node.values as Record<string, unknown>) || {}),
                          };
                          currentVals[key] = parsedVal;
                          updateField("values", currentVals);
                        }}
                        placeholder="value"
                        className="w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1 font-mono text-xs text-neutral-200 focus:border-sky-500 focus:outline-none"
                      />
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Code Node fields */}
        {node.type === "code" && (
          <>
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Language
              </span>
              <select
                value={node.language || "javascript"}
                onChange={(e) => updateField("language", e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                <option value="javascript">JavaScript (Node.js)</option>
                <option value="bash">Bash / Shell</option>
              </select>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium text-neutral-400">
                  Code Script
                </span>
                <VariablePicker
                  nodes={allNodes}
                  onSelectVariable={(v) =>
                    updateField("code", `${node.code || ""}${v}`)
                  }
                />
              </div>
              <p className="mb-1.5 text-[11px] text-neutral-500">
                Access inputs via{" "}
                <code className="text-sky-400 font-mono">$input</code>,{" "}
                <code className="text-sky-400 font-mono">trigger</code>,{" "}
                <code className="text-sky-400 font-mono">nodes</code>. Return an
                object:{" "}
                <code className="text-emerald-400 font-mono">
                  return &#123; result: 123 &#125;;
                </code>
              </p>
              <textarea
                rows={8}
                value={node.code || ""}
                onChange={(e) => updateField("code", e.target.value)}
                placeholder={`// JavaScript code here...\nconst { trigger } = $input;\nreturn { status: "ok" };`}
                className="w-full rounded border border-neutral-700 bg-neutral-950 p-2 font-mono text-xs text-neutral-200 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Execution Timeout (ms)
              </span>
              <input
                type="number"
                value={node.timeout_ms || 5000}
                onChange={(e) =>
                  updateField("timeout_ms", Number(e.target.value))
                }
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              />
            </div>
          </>
        )}

        {/* Trigger Node fields */}
        {node.type === "trigger" && (
          <>
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Connector
              </span>
              <select
                value={node.connector}
                onChange={(e) => {
                  const newConnector = e.target.value;
                  const conn = CONNECTOR_REGISTRY[newConnector];
                  const newEvent = conn?.events?.[0]?.id || "";
                  const defaultWith =
                    newConnector === "cron"
                      ? { schedule: "0 9 * * *" }
                      : (node.with as Record<string, unknown>) || {};
                  updateFields({
                    connector: newConnector,
                    event: newEvent,
                    with: defaultWith,
                  });
                }}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                {connectors
                  .filter((c) => c.events.length > 0)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </div>
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Event
              </span>
              <select
                value={node.event}
                onChange={(e) => updateField("event", e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                {(CONNECTOR_REGISTRY[node.connector]?.events || []).map(
                  (ev) => (
                    <option key={ev.id} value={ev.id}>
                      {ev.name} ({ev.id})
                    </option>
                  ),
                )}
              </select>
            </div>

            {node.connector === "cron" && (
              <div className="space-y-2 pt-2 border-t border-neutral-800">
                <span className="mb-1 block font-medium text-neutral-400">
                  Cron Schedule Expression
                </span>
                <input
                  type="text"
                  value={String(
                    (node.with as Record<string, unknown>)?.schedule ??
                      "0 9 * * *",
                  )}
                  onChange={(e) => {
                    const currentWith =
                      (node.with as Record<string, unknown>) || {};
                    updateField("with", {
                      ...currentWith,
                      schedule: e.target.value,
                    });
                  }}
                  placeholder="0 9 * * *"
                  className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-neutral-200 focus:border-emerald-500 focus:outline-none"
                />
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {[
                    { label: "Every 15m", value: "*/15 * * * *" },
                    { label: "Every hour", value: "0 * * * *" },
                    { label: "Daily 9 AM", value: "0 9 * * *" },
                    { label: "Weekly Mon", value: "0 9 * * 1" },
                  ].map((preset) => (
                    <button
                      key={preset.value}
                      type="button"
                      onClick={() => {
                        const currentWith =
                          (node.with as Record<string, unknown>) || {};
                        updateField("with", {
                          ...currentWith,
                          schedule: preset.value,
                        });
                      }}
                      className="rounded bg-neutral-800 px-2 py-1 text-[10px] text-neutral-300 hover:bg-neutral-700 hover:text-white"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {node.connector === "webhook" && (
              <div className="space-y-2 pt-2 border-t border-neutral-800">
                <span className="mb-1 block font-medium text-neutral-400">
                  Webhook Endpoint
                </span>
                <div className="rounded border border-neutral-800 bg-neutral-950 p-2 font-mono text-[11px] text-emerald-400 select-all">
                  POST /hooks/webhook
                </div>
                <p className="text-[10px] text-neutral-500">
                  Send JSON payloads to this endpoint to trigger the workflow.
                </p>
              </div>
            )}
          </>
        )}

        {/* Condition Node fields */}
        {node.type === "condition" && (
          <div>
            <div className="mb-1 flex items-center justify-between">
              <span className="font-medium text-neutral-400">
                Expression (JSONata)
              </span>
              <VariablePicker
                nodes={allNodes}
                onSelectVariable={(v) =>
                  updateField("expr", `${node.expr || ""} ${v}`.trim())
                }
              />
            </div>
            <textarea
              rows={3}
              value={node.expr}
              onChange={(e) => updateField("expr", e.target.value)}
              placeholder="e.g. trigger.data.state.name = 'Todo'"
              className="w-full rounded border border-neutral-700 bg-neutral-950 p-2 font-mono text-neutral-200 focus:border-amber-500 focus:outline-none"
            />
          </div>
        )}

        {/* LLM Node fields */}
        {node.type === "llm" && (
          <div className="space-y-3">
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                LLM Provider
              </span>
              <select
                value={node.provider || "openai"}
                onChange={(e) => updateField("provider", e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                <option value="openai">OpenAI</option>
                <option value="openrouter">OpenRouter</option>
                <option value="anthropic">Anthropic</option>
                <option value="gemini">Google Gemini</option>
                <option value="ollama">Ollama (Local)</option>
              </select>
            </div>

            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Model
              </span>
              <input
                type="text"
                value={node.model || "gpt-4o-mini"}
                onChange={(e) => updateField("model", e.target.value)}
                placeholder="e.g. gpt-4o-mini, gpt-4o, claude-3-5-sonnet"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200 focus:border-fuchsia-500 focus:outline-none"
              />
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium text-neutral-400">Prompt</span>
                <VariablePicker
                  nodes={allNodes}
                  onSelectVariable={(v) =>
                    updateField("prompt", `${node.prompt || ""}${v}`)
                  }
                />
              </div>
              <textarea
                rows={5}
                value={node.prompt || ""}
                onChange={(e) => updateField("prompt", e.target.value)}
                placeholder="e.g. Hãy tổng hợp các tin tức sau đây thành 3 gạch đầu dòng ngắn gọn:\n{{ trigger.data.news_articles }}"
                className="w-full rounded border border-neutral-700 bg-neutral-950 p-2 text-xs text-neutral-200 focus:border-fuchsia-500 focus:outline-none"
              />
            </div>

            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                System Instructions (Optional)
              </span>
              <textarea
                rows={2}
                value={node.system_prompt || ""}
                onChange={(e) => updateField("system_prompt", e.target.value)}
                placeholder="e.g. Bạn là một trợ lý tổng hợp tin tức súc tích."
                className="w-full rounded border border-neutral-700 bg-neutral-950 p-2 text-xs text-neutral-200 focus:border-neutral-500 focus:outline-none"
              />
            </div>

            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Output Format
              </span>
              <select
                value={node.output_format || "text"}
                onChange={(e) => updateField("output_format", e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                <option value="text">Plain Text (Summary)</option>
                <option value="json">Structured JSON</option>
              </select>
            </div>
          </div>
        )}

        {/* Agent Node fields */}
        {node.type === "agent" && (
          <>
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Provider
              </span>
              <select
                value={node.provider || "codex"}
                onChange={(e) => updateField("provider", e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                <option value="codex">Codex (ACP)</option>
                <option value="agy">AGY (ACP)</option>
                <option value="simulate">Simulated (offline)</option>
              </select>
            </div>

            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Workspace Isolation
              </span>
              <select
                value={node.workspace || "worktree"}
                onChange={(e) => updateField("workspace", e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                <option value="worktree">Worktree (Isolated git branch)</option>
                <option value="current">
                  Current (Local working directory)
                </option>
              </select>
            </div>

            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Computer Use (TryCua)
              </span>
              <select
                value={node.computer_use || "none"}
                onChange={(e) =>
                  updateField(
                    "computer_use",
                    e.target.value === "none" ? undefined : e.target.value,
                  )
                }
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                <option value="none">None (Headless CLI only)</option>
                <option value="container">
                  Docker Container VM (trycua/xfce-cua)
                </option>
              </select>
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium text-neutral-400">
                  Agent Prompt
                </span>
                <VariablePicker
                  nodes={allNodes}
                  onSelectVariable={(v) =>
                    updateField("prompt", `${node.prompt || ""}${v}`)
                  }
                />
              </div>
              <textarea
                rows={5}
                value={node.prompt}
                onChange={(e) => updateField("prompt", e.target.value)}
                placeholder="Describe instructions for the agent..."
                className="w-full rounded border border-neutral-700 bg-neutral-950 p-2 text-neutral-200 focus:border-purple-500 focus:outline-none"
              />
            </div>
          </>
        )}

        {/* Action Node fields */}
        {node.type === "action" && (
          <>
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Connector
              </span>
              <select
                value={node.connector}
                onChange={(e) => {
                  const newConnector = e.target.value;
                  const conn = CONNECTOR_REGISTRY[newConnector];
                  const newAction = conn?.actions?.[0]?.id || "";
                  updateFields({
                    connector: newConnector,
                    action: newAction,
                    with: {},
                  });
                }}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                {connectors
                  .filter((c) => c.actions.length > 0)
                  .map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Action
              </span>
              <select
                value={node.action}
                onChange={(e) => updateField("action", e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                {(CONNECTOR_REGISTRY[node.connector]?.actions || []).map(
                  (act) => (
                    <option key={act.id} value={act.id}>
                      {act.name} ({act.id})
                    </option>
                  ),
                )}
              </select>
            </div>

            {/* Dynamic params from registry */}
            <div className="space-y-2 pt-2">
              <div className="font-semibold text-neutral-400">Parameters</div>
              {(
                CONNECTOR_REGISTRY[node.connector]?.actions.find(
                  (a) => a.id === node.action,
                )?.params || []
              ).map((param) => (
                <div key={param.name}>
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[11px] text-neutral-400">
                      {param.label}{" "}
                      {param.required && (
                        <span className="text-rose-400">*</span>
                      )}
                    </span>
                    <VariablePicker
                      nodes={allNodes}
                      onSelectVariable={(v) => {
                        const currentWith =
                          (node.with as Record<string, unknown>) || {};
                        updateField("with", {
                          ...currentWith,
                          [param.name]: `${currentWith[param.name] || ""}${v}`,
                        });
                      }}
                    />
                  </div>
                  <input
                    type="text"
                    value={String(
                      (node.with as Record<string, unknown>)?.[param.name] ??
                        "",
                    )}
                    onChange={(e) => {
                      const currentWith =
                        (node.with as Record<string, unknown>) || {};
                      updateField("with", {
                        ...currentWith,
                        [param.name]: e.target.value,
                      });
                    }}
                    placeholder={`e.g. {{ trigger.data.${param.name} }}`}
                    className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200 focus:border-cyan-500 focus:outline-none"
                  />
                </div>
              ))}
            </div>
          </>
        )}

        {/* Gate Node fields */}
        {node.type === "gate" && (
          <>
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Approval Channel
              </span>
              <select
                value={node.channel || "inbox"}
                onChange={(e) => updateField("channel", e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                <option value="inbox">
                  Web Inbox (&quot;Waiting you&quot;)
                </option>
                <option value="telegram">Telegram Bot</option>
              </select>
            </div>
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium text-neutral-400">
                  Prompt Question
                </span>
                <VariablePicker
                  nodes={allNodes}
                  onSelectVariable={(v) =>
                    updateField("prompt", `${node.prompt || ""}${v}`)
                  }
                />
              </div>
              <textarea
                rows={3}
                value={node.prompt || ""}
                onChange={(e) => updateField("prompt", e.target.value)}
                placeholder="Approve PR deployment?"
                className="w-full rounded border border-neutral-700 bg-neutral-950 p-2 text-neutral-200 focus:border-pink-500 focus:outline-none"
              />
            </div>
          </>
        )}

        {/* Subflow Node fields */}
        {node.type === "subflow" && (
          <div className="space-y-3">
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Target Workflow ID
              </span>
              <input
                type="text"
                value={node.workflow_id}
                onChange={(e) => updateField("workflow_id", e.target.value)}
                placeholder="e.g. subflow-data-processor"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200 focus:border-teal-500 focus:outline-none"
              />
            </div>
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Version
              </span>
              <input
                type="text"
                value={String(node.version ?? "latest")}
                onChange={(e) =>
                  updateField(
                    "version",
                    e.target.value === "latest"
                      ? "latest"
                      : Number(e.target.value) || "latest",
                  )
                }
                placeholder="latest or number"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200"
              />
            </div>
          </div>
        )}

        {/* Wait Node fields */}
        {node.type === "wait" && (
          <div className="space-y-3">
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Delay Duration (e.g. 10s, 5m, 1h)
              </span>
              <input
                type="text"
                value={node.duration || ""}
                onChange={(e) => updateField("duration", e.target.value)}
                placeholder="e.g. 30s or 5m"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200 focus:border-amber-500 focus:outline-none"
              />
            </div>
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Or Wait Until Timestamp
              </span>
              <input
                type="text"
                value={node.until || ""}
                onChange={(e) => updateField("until", e.target.value)}
                placeholder="e.g. {{ trigger.data.scheduled_at }}"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200"
              />
            </div>
          </div>
        )}

        {/* Loop Node fields */}
        {node.type === "loop" && (
          <div className="space-y-3">
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium text-neutral-400">
                  Iterate Over (Array Expression)
                </span>
                <VariablePicker
                  nodes={allNodes}
                  onSelectVariable={(v) =>
                    updateField("over", `${node.over || ""}${v}`)
                  }
                />
              </div>
              <input
                type="text"
                value={node.over}
                onChange={(e) => updateField("over", e.target.value)}
                placeholder="e.g. trigger.data.items or [1, 2, 3]"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200 focus:border-fuchsia-500 focus:outline-none"
              />
            </div>
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Item Variable Name
              </span>
              <input
                type="text"
                value={node.as}
                onChange={(e) => updateField("as", e.target.value)}
                placeholder="e.g. item"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200"
              />
            </div>
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Max Iterations (Guard)
              </span>
              <input
                type="number"
                value={node.max_iterations || 100}
                onChange={(e) =>
                  updateField("max_iterations", Number(e.target.value))
                }
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-xs text-neutral-200"
              />
            </div>
          </div>
        )}

        {/* Parallel Node fields */}
        {node.type === "parallel" && (
          <div className="space-y-3">
            <div>
              <span className="mb-1 block font-medium text-neutral-400">
                Join Strategy
              </span>
              <select
                value={node.join || "all"}
                onChange={(e) => updateField("join", e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                <option value="all">
                  Join All (Wait for all branches to finish)
                </option>
                <option value="any">
                  Join Any (Continue as soon as any branch finishes)
                </option>
              </select>
            </div>
            <p className="text-[11px] text-neutral-500">
              Executes parallel concurrent branches across multiple worker
              sub-tasks.
            </p>
          </div>
        )}

        {/* End Node fields */}
        {node.type === "end" && (
          <div>
            <span className="mb-1 block font-medium text-neutral-400">
              Termination Status
            </span>
            <select
              value={node.status || "success"}
              onChange={(e) => updateField("status", e.target.value)}
              className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
            >
              <option value="success">Success</option>
              <option value="failed">Failed</option>
              <option value="cancelled">Cancelled</option>
            </select>
          </div>
        )}
      </div>

      {/* Footer Delete */}
      <div className="border-t border-neutral-800 p-3">
        <button
          type="button"
          onClick={() => onDeleteNode(node.id)}
          className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-rose-500/30 bg-rose-500/10 py-2 text-xs font-medium text-rose-400 hover:bg-rose-500/20"
        >
          <Trash2 className="h-3.5 w-3.5" />
          <span>Delete Node</span>
        </button>
      </div>
    </div>
  );
}
