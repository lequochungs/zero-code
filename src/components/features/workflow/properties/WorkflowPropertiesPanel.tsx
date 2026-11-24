import React, { useEffect, useId, useState } from "react";
import { ChevronDown, ChevronUp, Clock, Plus, Trash2, X } from "lucide-react";
import type { WorkflowNode } from "../../../../workflow/core/types";
import {
  CONNECTOR_REGISTRY,
  getAllConnectors,
  isActionExecutable,
} from "../../../../workflow/core/registry";
import { ProviderModelFields } from "./ProviderModelFields";
import { WorkspaceFields } from "./WorkspaceFields";
import { ActionParameters } from "./ActionParameters";
import { ConstValueField } from "./ConstValueField";
import { JsonObjectField } from "./JsonObjectField";
import { VariablePicker } from "./VariablePicker";
import { HttpTriggerSettings } from "./HttpTriggerSettings";

interface WorkflowPropertiesPanelProps {
  node: WorkflowNode | null;
  allNodes: WorkflowNode[];
  workflowId: string;
  dirty: boolean;
  onUpdateNode: (updated: WorkflowNode) => void;
  onDeleteNode: (nodeId: string) => void;
  onClose: () => void;
}

function NodePathEditor({
  owner,
  nodes,
  value,
  onChange,
  label,
  description,
}: {
  owner: WorkflowNode;
  nodes: WorkflowNode[];
  value: string[];
  onChange: (path: string[]) => void;
  label: string;
  description?: string;
}) {
  const id = useId();
  const candidates = nodes.filter(
    (candidate) =>
      candidate.id !== owner.id &&
      candidate.type !== "trigger" &&
      candidate.type !== "gate",
  );
  const unused = candidates.find((candidate) => !value.includes(candidate.id));
  const updateAt = (index: number, nodeId: string) => {
    const next = [...value];
    next[index] = nodeId;
    onChange(next);
  };
  const move = (index: number, offset: number) => {
    const target = index + offset;
    if (target < 0 || target >= value.length) return;
    const next = [...value];
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };
  return (
    <fieldset className="space-y-2 rounded-xl border border-neutral-800 bg-neutral-950/70 p-3">
      <legend className="px-1 text-[11px] font-semibold text-neutral-300">
        {label}
      </legend>
      {description && (
        <p className="text-[10px] leading-relaxed text-neutral-500">
          {description}
        </p>
      )}
      {value.length === 0 && (
        <p className="rounded border border-dashed border-neutral-700 px-2 py-3 text-center text-[10px] text-neutral-500">
          No nodes in this path yet.
        </p>
      )}
      {value.map((nodeId, index) => (
        <div key={`${nodeId}-${index}`} className="flex items-center gap-1.5">
          <span className="w-5 shrink-0 text-center font-mono text-[10px] text-neutral-500">
            {index + 1}
          </span>
          <label htmlFor={`${id}-${index}`} className="sr-only">
            {label} position {index + 1}
          </label>
          <select
            id={`${id}-${index}`}
            value={nodeId}
            onChange={(event) => updateAt(index, event.target.value)}
            className="min-h-9 min-w-0 flex-1 rounded border border-neutral-700 bg-neutral-900 px-2 font-mono text-[11px] text-neutral-200 focus-visible:outline-2 focus-visible:outline-sky-400"
          >
            {!candidates.some((candidate) => candidate.id === nodeId) && (
              <option value={nodeId}>{nodeId} (missing)</option>
            )}
            {candidates.map((candidate) => (
              <option key={candidate.id} value={candidate.id}>
                {candidate.name || candidate.id} · {candidate.type}
              </option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => move(index, -1)}
            disabled={index === 0}
            aria-label={`Move ${label} node ${index + 1} up`}
            className="rounded p-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200 disabled:opacity-30"
          >
            <ChevronUp className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() => move(index, 1)}
            disabled={index === value.length - 1}
            aria-label={`Move ${label} node ${index + 1} down`}
            className="rounded p-1 text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200 disabled:opacity-30"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
          <button
            type="button"
            onClick={() =>
              onChange(value.filter((_, itemIndex) => itemIndex !== index))
            }
            aria-label={`Remove ${label} node ${index + 1}`}
            className="rounded p-1 text-neutral-500 hover:bg-rose-500/10 hover:text-rose-300"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      ))}
      <button
        type="button"
        disabled={!unused}
        onClick={() => unused && onChange([...value, unused.id])}
        className="flex items-center gap-1 rounded bg-neutral-800 px-2 py-1 text-[10px] font-medium text-neutral-300 hover:bg-neutral-700 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Plus className="h-3 w-3" />
        Add node
      </button>
    </fieldset>
  );
}

function ConstVariableEditor({
  name,
  value,
  constNodeId,
  existingNames,
  onChange,
  onRename,
  onRemove,
}: {
  name: string;
  value: unknown;
  constNodeId: string;
  existingNames: string[];
  onChange: (value: unknown) => void;
  onRename: (name: string) => void;
  onRemove: () => void;
}) {
  const id = useId();
  const [nameDraft, setNameDraft] = useState(name);
  const [nameError, setNameError] = useState("");

  useEffect(() => setNameDraft(name), [name]);

  const commitName = () => {
    const next = nameDraft.trim();
    if (!next) {
      setNameError("Variable name is required.");
      setNameDraft(name);
      return;
    }
    if (next !== name && existingNames.includes(next)) {
      setNameError("Another variable already uses this name.");
      return;
    }
    setNameError("");
    if (next !== name) onRename(next);
  };

  return (
    <fieldset className="space-y-3 rounded-xl border border-neutral-800 bg-neutral-950/80 p-3">
      <legend className="sr-only">Constant variable</legend>
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1 space-y-1">
          <label
            htmlFor={`${id}-name`}
            className="block text-[10px] font-medium text-neutral-400"
          >
            Variable name
          </label>
          <input
            id={`${id}-name`}
            type="text"
            value={nameDraft}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-invalid={!!nameError}
            aria-describedby={nameError ? `${id}-name-error` : undefined}
            onChange={(event) => {
              setNameDraft(event.target.value);
              setNameError("");
            }}
            onBlur={commitName}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.currentTarget.blur();
              } else if (event.key === "Escape") {
                setNameDraft(name);
                setNameError("");
                event.currentTarget.blur();
              }
            }}
            placeholder="e.g. threshold"
            className="w-full rounded border border-neutral-700 bg-neutral-900 px-2.5 py-2 font-mono text-xs text-neutral-200 focus-visible:outline-2 focus-visible:outline-sky-400"
          />
          {nameError && (
            <p id={`${id}-name-error`} className="text-[10px] text-rose-300">
              {nameError}
            </p>
          )}
        </div>
        <button
          type="button"
          onClick={onRemove}
          title="Remove variable"
          aria-label={`Remove variable ${name}`}
          className="mt-4 rounded p-1.5 text-neutral-500 hover:bg-rose-500/10 hover:text-rose-300"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>
      <ConstValueField value={value} onChange={onChange} />
      <p className="text-[10px] text-neutral-500">
        Insert later as{" "}
        <code className="break-all font-mono text-sky-400">
          {`{{ nodes.${constNodeId}.output.${name} }}`}
        </code>
      </p>
    </fieldset>
  );
}

export function WorkflowPropertiesPanel({
  node,
  allNodes,
  workflowId,
  dirty,
  onUpdateNode,
  onDeleteNode,
  onClose,
}: WorkflowPropertiesPanelProps) {
  if (!node) return null;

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
    <div className="absolute inset-y-0 right-0 z-30 flex h-full w-[min(100%,23rem)] shrink-0 flex-col border-l border-neutral-800 bg-neutral-900 text-neutral-200 shadow-2xl md:static md:z-auto md:shadow-none">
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
          aria-label="Close node settings"
          className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-200"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Body Form */}
      <div className="flex-1 space-y-5 overflow-x-hidden overflow-y-auto p-4 text-xs [&_input]:min-h-10 [&_select]:min-h-10 [&_textarea]:resize-y [&_input:focus-visible]:outline-2 [&_input:focus-visible]:outline-sky-400 [&_textarea:focus-visible]:outline-2 [&_textarea:focus-visible]:outline-sky-400 [&_select:focus-visible]:outline-2 [&_select:focus-visible]:outline-sky-400">
        {/* Node ID */}
        <div>
          <label
            htmlFor="node-node-id"
            className="mb-1 block font-medium text-neutral-400"
          >
            Node ID
          </label>
          <input
            id="node-node-id"
            type="text"
            value={node.id}
            disabled
            className="w-full rounded border border-neutral-800 bg-neutral-950 px-2.5 py-1.5 font-mono text-neutral-400"
          />
        </div>

        {/* Node Name */}
        <div>
          <label
            htmlFor="node-display-name"
            className="mb-1 block font-medium text-neutral-400"
          >
            Display Name
          </label>
          <input
            id="node-display-name"
            type="text"
            value={node.name || ""}
            onChange={(e) => updateField("name", e.target.value)}
            placeholder="e.g. Filter Bugs Only"
            className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200 focus:border-sky-500 focus:outline-none"
          />
        </div>

        <WorkspaceFields node={node} nodes={allNodes} onChange={updateFields} />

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
                  let index = Object.keys(currentVals).length + 1;
                  let newKey = `var_${index}`;
                  while (
                    Object.prototype.hasOwnProperty.call(currentVals, newKey)
                  ) {
                    index += 1;
                    newKey = `var_${index}`;
                  }
                  updateField("values", { ...currentVals, [newKey]: "" });
                }}
                className="rounded bg-sky-500/10 px-2 py-1 text-[11px] font-semibold text-sky-400 hover:bg-sky-500/20"
              >
                + Add Variable
              </button>
            </div>

            <p className="text-[11px] text-neutral-500 leading-relaxed">
              Define static baseline values, thresholds, or configurations to
              feed into Prompt, Action, Condition, or Code fields.
            </p>

            <div className="space-y-2 pt-1">
              {Object.entries(
                (node.values as Record<string, unknown>) || {},
              ).map(([key, val], idx) => (
                <ConstVariableEditor
                  key={`${node.id}-${idx}`}
                  name={key}
                  value={val}
                  constNodeId={node.id}
                  existingNames={Object.keys(
                    (node.values as Record<string, unknown>) || {},
                  )}
                  onChange={(nextValue) => {
                    const currentVals = {
                      ...((node.values as Record<string, unknown>) || {}),
                    };
                    currentVals[key] = nextValue;
                    updateField("values", currentVals);
                  }}
                  onRename={(nextName) => {
                    const currentVals = {
                      ...((node.values as Record<string, unknown>) || {}),
                    };
                    const entries = Object.entries(currentVals).map(
                      ([entryKey, entryValue]) =>
                        entryKey === key
                          ? [nextName, entryValue]
                          : [entryKey, entryValue],
                    );
                    updateField("values", Object.fromEntries(entries));
                  }}
                  onRemove={() => {
                    const currentVals = {
                      ...((node.values as Record<string, unknown>) || {}),
                    };
                    delete currentVals[key];
                    updateField("values", currentVals);
                  }}
                />
              ))}
            </div>
          </div>
        )}

        {/* Code Node fields */}
        {node.type === "code" && (
          <>
            <div>
              <label
                htmlFor="node-language"
                className="mb-1 block font-medium text-neutral-400"
              >
                Language
              </label>
              <select
                id="node-language"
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
                <label
                  htmlFor="node-code-script"
                  className="font-medium text-neutral-400"
                >
                  Code Script
                </label>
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
                id="node-code-script"
                rows={8}
                value={node.code || ""}
                onChange={(e) => updateField("code", e.target.value)}
                placeholder={`// JavaScript code here...\nconst { trigger } = $input;\nreturn { status: "ok" };`}
                className="w-full rounded border border-neutral-700 bg-neutral-950 p-2 font-mono text-xs text-neutral-200 focus:border-amber-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="node-execution-timeout-ms"
                className="mb-1 block font-medium text-neutral-400"
              >
                Execution Timeout (ms)
              </label>
              <input
                id="node-execution-timeout-ms"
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
              <label
                htmlFor="node-connector"
                className="mb-1 block font-medium text-neutral-400"
              >
                Connector
              </label>
              <select
                id="node-connector"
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
              <label
                htmlFor="node-event"
                className="mb-1 block font-medium text-neutral-400"
              >
                Event
              </label>
              <select
                id="node-event"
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
                <label
                  htmlFor="node-cron-schedule-expression"
                  className="mb-1 block font-medium text-neutral-400"
                >
                  Cron Schedule Expression
                </label>
                <input
                  id="node-cron-schedule-expression"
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
                <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-2.5 text-[11px] leading-relaxed text-emerald-200">
                  <div className="flex items-center gap-1.5 font-medium text-emerald-300 mb-1">
                    <Clock className="h-3.5 w-3.5" />
                    <span>Scheduled Cron Active</span>
                  </div>
                  The backend background scheduler evaluates this cron schedule
                  every minute and triggers runs automatically.
                </div>
              </div>
            )}

            {node.connector === "github" && (
              <div className="space-y-3 pt-2 border-t border-neutral-800">
                <div>
                  <label
                    htmlFor="node-github-repo"
                    className="mb-1 block font-medium text-neutral-400"
                  >
                    GitHub Repository (owner/repo)
                  </label>
                  <input
                    id="node-github-repo"
                    type="text"
                    value={String(
                      (node.with as Record<string, unknown>)?.repo ?? "",
                    )}
                    onChange={(e) => {
                      const currentWith =
                        (node.with as Record<string, unknown>) || {};
                      updateField("with", {
                        ...currentWith,
                        repo: e.target.value.trim(),
                      });
                    }}
                    placeholder="e.g. facebook/react or owner/repo"
                    className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200 focus:border-emerald-500 focus:outline-none"
                  />
                  <p className="mt-1 text-[10px] text-neutral-500">
                    Target repository to monitor. Requires GITHUB_TOKEN or
                    GH_TOKEN on the backend.
                  </p>
                </div>

                {node.event === "issues.labeled" && (
                  <div>
                    <label
                      htmlFor="node-github-label-filter"
                      className="mb-1 block font-medium text-neutral-400"
                    >
                      Label Filter (Optional)
                    </label>
                    <input
                      id="node-github-label-filter"
                      type="text"
                      value={String(
                        (node.with as Record<string, unknown>)?.label ?? "",
                      )}
                      onChange={(e) => {
                        const currentWith =
                          (node.with as Record<string, unknown>) || {};
                        updateField("with", {
                          ...currentWith,
                          label: e.target.value.trim(),
                        });
                      }}
                      placeholder="e.g. bug, agent (leave empty for any label)"
                      className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200 focus:border-emerald-500 focus:outline-none"
                    />
                  </div>
                )}

                <div className="rounded-lg border border-emerald-500/25 bg-emerald-500/10 p-2.5 text-[11px] leading-relaxed text-emerald-200">
                  <div className="flex items-center gap-1.5 font-medium text-emerald-300 mb-1">
                    <Clock className="h-3.5 w-3.5" />
                    <span>Automated Polling Active (60s timer)</span>
                  </div>
                  The backend automatically polls GitHub every 60s for new
                  events matching this repository. No webhooks or public ports
                  required.
                </div>
              </div>
            )}

            {node.connector === "http" && (
              <HttpTriggerSettings workflowId={workflowId} dirty={dirty} />
            )}
            {node.connector !== "http" &&
              node.connector !== "manual" &&
              node.connector !== "cron" &&
              node.connector !== "github" && (
                <div className="space-y-2 pt-2 border-t border-neutral-800">
                  <p className="rounded-lg border border-amber-500/25 bg-amber-500/10 p-2.5 text-[11px] leading-relaxed text-amber-200">
                    This build does not subscribe to the external event. The
                    connector and event define the expected payload for Test Run
                    or POST
                    <code className="mx-1 font-mono">
                      /api/workflows/:id/run
                    </code>
                    until a live event receiver is configured.
                  </p>
                </div>
              )}
          </>
        )}

        {/* Condition Node fields */}
        {node.type === "condition" && (
          <div>
            <div className="mb-1 flex items-center justify-between">
              <label
                htmlFor="node-expression-jsonata"
                className="font-medium text-neutral-400"
              >
                Expression
              </label>
              <VariablePicker
                nodes={allNodes}
                onSelectVariable={(v) =>
                  updateField("expr", `${node.expr || ""} ${v}`.trim())
                }
              />
            </div>
            <textarea
              id="node-expression-jsonata"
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
            <ProviderModelFields
              provider={node.provider}
              model={node.model}
              onChange={(fields) => updateFields(fields)}
            />

            <div>
              <div className="mb-1 flex items-center justify-between">
                <label
                  htmlFor="node-prompt"
                  className="font-medium text-neutral-400"
                >
                  Prompt
                </label>
                <VariablePicker
                  nodes={allNodes}
                  onSelectVariable={(v) =>
                    updateField("prompt", `${node.prompt || ""}${v}`)
                  }
                />
              </div>
              <textarea
                id="node-prompt"
                rows={5}
                value={node.prompt || ""}
                onChange={(e) => updateField("prompt", e.target.value)}
                placeholder="e.g. Hãy tổng hợp các tin tức sau đây thành 3 gạch đầu dòng ngắn gọn:\n{{ trigger.data.news_articles }}"
                className="w-full rounded border border-neutral-700 bg-neutral-950 p-2 text-xs text-neutral-200 focus:border-fuchsia-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="node-system-instructions-optional"
                className="mb-1 block font-medium text-neutral-400"
              >
                System Instructions (Optional)
              </label>
              <textarea
                id="node-system-instructions-optional"
                rows={2}
                value={node.system_prompt || ""}
                onChange={(e) => updateField("system_prompt", e.target.value)}
                placeholder="e.g. Bạn là một trợ lý tổng hợp tin tức súc tích."
                className="w-full rounded border border-neutral-700 bg-neutral-950 p-2 text-xs text-neutral-200 focus:border-neutral-500 focus:outline-none"
              />
            </div>

            <div>
              <label
                htmlFor="llm-temperature"
                className="mb-1 block font-medium text-neutral-400"
              >
                Temperature (optional)
              </label>
              <input
                id="llm-temperature"
                type="number"
                min="0"
                max="2"
                step="0.1"
                value={node.temperature ?? ""}
                onChange={(e) =>
                  updateField(
                    "temperature",
                    e.target.value === "" ? undefined : Number(e.target.value),
                  )
                }
                placeholder="Model default"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-2"
              />
              <p className="mt-1 text-[11px] text-neutral-500">
                Leave empty for models that do not support temperature.
              </p>
            </div>
            <div>
              <label
                htmlFor="node-output-format"
                className="mb-1 block font-medium text-neutral-400"
              >
                Output Format
              </label>
              <select
                id="node-output-format"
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
              <label
                htmlFor="agent-timeout"
                className="mb-1 block font-medium text-neutral-400"
              >
                Time budget (minutes)
              </label>
              <input
                id="agent-timeout"
                type="number"
                min="1"
                step="1"
                value={node.budget?.max_minutes ?? 30}
                onChange={(e) =>
                  updateField("budget", {
                    ...node.budget,
                    max_minutes: Number(e.target.value),
                  })
                }
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-2"
              />
              <p className="mt-1 text-[11px] text-neutral-500">
                Stops this agent step when its time budget is exceeded.
              </p>
            </div>
            <div>
              <label
                htmlFor="node-engine"
                className="mb-1 block font-medium text-neutral-400"
              >
                Agent engine
              </label>
              <select
                id="node-engine"
                value={node.provider || "codex"}
                onChange={(e) => updateField("provider", e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                <option value="codex">Codex (ACP)</option>
                <option value="agy">AGY (ACP)</option>
                <option value="simulate">Simulated (offline)</option>
              </select>
              <p className="mt-1 text-[11px] leading-relaxed text-neutral-500">
                The engine runs the agent. The next field selects the app
                provider and model that engine should use.
              </p>
            </div>
            <ProviderModelFields
              provider={node.llm_provider}
              model={node.model}
              onChange={(fields) =>
                updateFields({
                  ...(fields.provider !== undefined
                    ? { llm_provider: fields.provider }
                    : {}),
                  model: fields.model,
                })
              }
            />

            <p className="text-[11px] leading-relaxed text-neutral-500">
              {node.workspace_from
                ? "The referenced Workspace or Worktree supplies the agent's working directory."
                : "No directory is linked, so the agent starts in the app workspace. Select a Workspace or Worktree above when it needs repository isolation."}
            </p>

            <div>
              <label
                htmlFor="node-computer-use-trycua"
                className="mb-1 block font-medium text-neutral-400"
              >
                Computer Use (TryCua)
              </label>
              <select
                id="node-computer-use-trycua"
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
                <label
                  htmlFor="node-agent-prompt"
                  className="font-medium text-neutral-400"
                >
                  Agent Prompt
                </label>
                <VariablePicker
                  nodes={allNodes}
                  onSelectVariable={(v) =>
                    updateField("prompt", `${node.prompt || ""}${v}`)
                  }
                />
              </div>
              <textarea
                id="node-agent-prompt"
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
              <label
                htmlFor="node-connector"
                className="mb-1 block font-medium text-neutral-400"
              >
                Connector
              </label>
              <select
                id="node-connector"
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
                    <option
                      key={c.id}
                      value={c.id}
                      disabled={
                        !c.actions.some((action) =>
                          isActionExecutable(c.id, action.id),
                        )
                      }
                    >
                      {c.name}
                      {!c.actions.some((action) =>
                        isActionExecutable(c.id, action.id),
                      )
                        ? " — design only on this backend"
                        : ""}
                    </option>
                  ))}
              </select>
            </div>

            <div>
              <label
                htmlFor="node-action"
                className="mb-1 block font-medium text-neutral-400"
              >
                Action
              </label>
              <select
                id="node-action"
                value={node.action}
                onChange={(e) =>
                  updateFields({ action: e.target.value, with: {} })
                }
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                {(CONNECTOR_REGISTRY[node.connector]?.actions || []).map(
                  (act) => (
                    <option
                      key={act.id}
                      value={act.id}
                      disabled={!isActionExecutable(node.connector, act.id)}
                    >
                      {act.name} ({act.id})
                      {!isActionExecutable(node.connector, act.id)
                        ? " — design only on this backend"
                        : ""}
                    </option>
                  ),
                )}
              </select>
            </div>

            <ActionParameters
              node={node}
              nodes={allNodes}
              onChange={(params) => updateField("with", params)}
            />
          </>
        )}

        {/* Gate Node fields */}
        {node.type === "gate" && (
          <>
            <div>
              <label
                htmlFor="node-approval-channel"
                className="mb-1 block font-medium text-neutral-400"
              >
                Approval Channel
              </label>
              <select
                id="node-approval-channel"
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
                <label
                  htmlFor="node-prompt-question"
                  className="font-medium text-neutral-400"
                >
                  Prompt Question
                </label>
                <VariablePicker
                  nodes={allNodes}
                  onSelectVariable={(v) =>
                    updateField("prompt", `${node.prompt || ""}${v}`)
                  }
                />
              </div>
              <textarea
                id="node-prompt-question"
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
              <label
                htmlFor="node-target-workflow-id"
                className="mb-1 block font-medium text-neutral-400"
              >
                Target Workflow ID
              </label>
              <input
                id="node-target-workflow-id"
                type="text"
                value={node.workflow_id}
                onChange={(e) => updateField("workflow_id", e.target.value)}
                placeholder="e.g. subflow-data-processor"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200 focus:border-teal-500 focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="node-version"
                className="mb-1 block font-medium text-neutral-400"
              >
                Version
              </label>
              <input
                id="node-version"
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
            <JsonObjectField
              label="Input payload"
              value={node.with}
              onChange={(inputs) => updateField("with", inputs)}
              description="Rendered payload passed to the child workflow as trigger.data. Version pins the workflow snapshot."
            />
          </div>
        )}

        {/* Wait Node fields */}
        {node.type === "wait" && (
          <div className="space-y-3">
            <p className="text-[11px] leading-relaxed text-neutral-500">
              Set either a relative duration or an absolute ISO-8601 timestamp.
              The run deadline still limits every wait.
            </p>
            <div>
              <label
                htmlFor="node-delay-duration-e-g-10s-5m-1h"
                className="mb-1 block font-medium text-neutral-400"
              >
                Delay Duration (e.g. 10s, 5m, 1h)
              </label>
              <input
                id="node-delay-duration-e-g-10s-5m-1h"
                type="text"
                value={node.duration || ""}
                required={!node.until?.trim()}
                onChange={(e) => updateField("duration", e.target.value)}
                placeholder="e.g. 30s or 5m"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200 focus:border-amber-500 focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="node-or-wait-until-timestamp"
                className="mb-1 block font-medium text-neutral-400"
              >
                Or Wait Until Timestamp
              </label>
              <input
                id="node-or-wait-until-timestamp"
                type="text"
                value={node.until || ""}
                required={!node.duration?.trim()}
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
                <label
                  htmlFor="node-iterate-over-array-expression"
                  className="font-medium text-neutral-400"
                >
                  Iterate Over (Array Expression)
                </label>
                <VariablePicker
                  nodes={allNodes}
                  onSelectVariable={(v) =>
                    updateField("over", `${node.over || ""}${v}`)
                  }
                />
              </div>
              <input
                id="node-iterate-over-array-expression"
                type="text"
                value={node.over}
                onChange={(e) => updateField("over", e.target.value)}
                placeholder="e.g. trigger.data.items or [1, 2, 3]"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200 focus:border-fuchsia-500 focus:outline-none"
              />
            </div>
            <div>
              <label
                htmlFor="node-item-variable-name"
                className="mb-1 block font-medium text-neutral-400"
              >
                Item Variable Name
              </label>
              <input
                id="node-item-variable-name"
                type="text"
                value={node.as}
                onChange={(e) => updateField("as", e.target.value)}
                placeholder="e.g. item"
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 font-mono text-xs text-neutral-200"
              />
            </div>
            <div>
              <label
                htmlFor="node-max-iterations-guard"
                className="mb-1 block font-medium text-neutral-400"
              >
                Max Iterations (Guard)
              </label>
              <input
                id="node-max-iterations-guard"
                type="number"
                value={node.max_iterations || 100}
                onChange={(e) =>
                  updateField("max_iterations", Number(e.target.value))
                }
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-xs text-neutral-200"
              />
            </div>
            <NodePathEditor
              owner={node}
              nodes={allNodes}
              value={node.body}
              onChange={(body) => updateField("body", body)}
              label="Loop body"
              description="Runs these nodes in order for each item. Inside the body, use {{ item }} and {{ loop.index }}."
            />
          </div>
        )}

        {/* Parallel Node fields */}
        {node.type === "parallel" && (
          <div className="space-y-3">
            <div>
              <label
                htmlFor="node-join-strategy"
                className="mb-1 block font-medium text-neutral-400"
              >
                Join Strategy
              </label>
              <select
                id="node-join-strategy"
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
              Each branch runs its node path concurrently from the same input
              snapshot. Join All fails if any branch fails; Join Any continues
              with the first successful branch.
            </p>
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-neutral-300">
                  Branch paths
                </span>
                <button
                  type="button"
                  onClick={() =>
                    updateField("branches", [...node.branches, []])
                  }
                  className="flex items-center gap-1 rounded bg-sky-500/10 px-2 py-1 text-[10px] font-semibold text-sky-300 hover:bg-sky-500/20"
                >
                  <Plus className="h-3 w-3" />
                  Add branch
                </button>
              </div>
              {node.branches.map((branch, index) => (
                <div
                  key={index}
                  className="space-y-1 rounded-xl border border-neutral-800 p-2"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-medium text-neutral-400">
                      Branch {index + 1}
                    </span>
                    <button
                      type="button"
                      disabled={node.branches.length <= 1}
                      onClick={() =>
                        updateField(
                          "branches",
                          node.branches.filter(
                            (_, branchIndex) => branchIndex !== index,
                          ),
                        )
                      }
                      aria-label={`Remove branch ${index + 1}`}
                      className="rounded p-1 text-neutral-500 hover:bg-rose-500/10 hover:text-rose-300 disabled:opacity-30"
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <NodePathEditor
                    owner={node}
                    nodes={allNodes}
                    value={branch}
                    onChange={(path) =>
                      updateField(
                        "branches",
                        node.branches.map((existing, branchIndex) =>
                          branchIndex === index ? path : existing,
                        ),
                      )
                    }
                    label={`Branch ${index + 1} path`}
                  />
                </div>
              ))}
            </div>
          </div>
        )}

        {/* End Node fields */}
        {node.type === "end" && (
          <div className="space-y-4">
            <div>
              <label
                htmlFor="node-termination-status"
                className="mb-1 block font-medium text-neutral-400"
              >
                Termination Status
              </label>
              <select
                id="node-termination-status"
                value={node.status || "success"}
                onChange={(e) => updateField("status", e.target.value)}
                className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
              >
                <option value="success">Success</option>
                <option value="failed">Failed</option>
                <option value="cancelled">Cancelled</option>
              </select>
            </div>
            <JsonObjectField
              label={node.http_response ? "HTTP response body" : "End payload"}
              value={node.output}
              onChange={(output) => updateField("output", output)}
              description="Optional JSON returned by the workflow, including links or result fields."
            />
            <fieldset className="space-y-2 rounded border border-neutral-800 p-2">
              <legend className="px-1 font-medium text-neutral-300">
                HTTP Response
              </legend>
              <div className="flex items-center gap-2">
                <input
                  id="node-http-response"
                  type="checkbox"
                  checked={!!node.http_response}
                  onChange={(event) =>
                    updateField(
                      "http_response",
                      event.target.checked ? {} : undefined,
                    )
                  }
                />
                <label htmlFor="node-http-response">
                  Return this End payload to the HTTP caller
                </label>
              </div>
              {node.http_response && (
                <>
                  <label htmlFor="node-http-status" className="block">
                    HTTP status code
                  </label>
                  <input
                    id="node-http-status"
                    type="number"
                    min={200}
                    max={599}
                    step={1}
                    aria-describedby="node-http-status-help"
                    value={node.http_response.status ?? ""}
                    placeholder={node.status === "failed" ? "500" : "200"}
                    onChange={(event) =>
                      updateField("http_response", {
                        ...node.http_response,
                        status:
                          event.target.value === ""
                            ? undefined
                            : event.target.valueAsNumber,
                      })
                    }
                    className="w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200"
                  />
                  <p
                    id="node-http-status-help"
                    className="text-[11px] text-neutral-400"
                  >
                    Defaults to 200 for Success and 500 for Failed. Use 200–299
                    (except 202) or 400–599. 204 and 205 return no body.
                  </p>
                  <JsonObjectField
                    key={`${node.id}-http-headers`}
                    label="HTTP response headers"
                    value={node.http_response.headers}
                    onChange={(headers) =>
                      updateField("http_response", {
                        ...node.http_response,
                        headers,
                      })
                    }
                    description="Use string values. Allowed: Content-Language, Retry-After, and X-Workflow-* (except X-Workflow-Run-Id)."
                  />
                </>
              )}
            </fieldset>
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
