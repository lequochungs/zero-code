import { useId, useState } from "react";
import type { ActionNode, WorkflowNode } from "../../../../workflow/core/types";
import {
  CONNECTOR_REGISTRY,
  type ConnectorParam,
} from "../../../../workflow/core/registry";
import { VariablePicker } from "./VariablePicker";

const control =
  "min-h-10 w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 py-2 text-xs text-neutral-200 focus-visible:outline-2 focus-visible:outline-sky-400";

function ParameterField({
  param,
  value,
  nodes,
  onChange,
}: {
  param: ConnectorParam;
  value: unknown;
  nodes: WorkflowNode[];
  onChange: (value: unknown) => void;
}) {
  const id = useId();
  const [touched, setTouched] = useState(false);
  const [draft, setDraft] = useState(() =>
    typeof value === "object"
      ? JSON.stringify(value, null, 2)
      : String(value ?? ""),
  );
  const text = param.type === "json" ? draft : String(value ?? "");
  const empty = value === undefined || value === null || text.trim() === "";
  let error = param.required && empty ? `${param.label} is required.` : "";
  if (!empty && param.type === "json") {
    try {
      JSON.parse(text);
    } catch {
      error = 'Enter valid JSON, for example {"key": "value"}.';
    }
  }
  if (
    !empty &&
    param.type === "number" &&
    !text.includes("{{") &&
    !Number.isFinite(Number(text))
  ) {
    error = "Enter a number or insert a variable.";
  }
  const showError = touched && !!error;
  const update = (next: string) => {
    setTouched(false);
    if (param.type === "json") {
      setDraft(next);
      try {
        onChange(JSON.parse(next));
      } catch {
        onChange(next);
      }
    } else {
      onChange(
        param.type === "number" && next.trim() && Number.isFinite(Number(next))
          ? Number(next)
          : next,
      );
    }
  };
  const props = {
    id,
    required: param.required,
    className: control,
    "aria-invalid": showError,
    "aria-describedby": `${id}-help`,
    onBlur: () => setTouched(true),
  };
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="font-medium text-neutral-300">
          {param.label}
          {param.required && (
            <span className="ml-1 text-sky-400" aria-hidden="true">
              *
            </span>
          )}
        </label>
        {param.type !== "boolean" && param.type !== "select" && (
          <VariablePicker
            nodes={nodes}
            onSelectVariable={(v) => update(`${text}${v}`)}
          />
        )}
      </div>
      {param.type === "boolean" || param.type === "select" ? (
        <select
          {...props}
          value={String(value ?? (param.type === "boolean" ? false : ""))}
          onChange={(e) =>
            onChange(
              param.type === "boolean"
                ? e.target.value === "true"
                : e.target.value,
            )
          }
        >
          {param.type === "boolean" ? (
            <>
              <option value="false">No</option>
              <option value="true">Yes</option>
            </>
          ) : (
            <>
              {!param.default && <option value="">Select…</option>}
              {param.options?.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </>
          )}
        </select>
      ) : param.type === "json" ||
        ["command", "body", "text", "prompt", "message"].includes(
          param.name,
        ) ? (
        <textarea
          {...props}
          rows={param.type === "json" ? 4 : 3}
          value={text}
          spellCheck={false}
          onChange={(e) => update(e.target.value)}
          className={`${control} resize-y font-mono leading-relaxed`}
          placeholder={param.type === "json" ? '{"key": "value"}' : undefined}
        />
      ) : (
        <input
          {...props}
          type="text"
          value={text}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          onChange={(e) => update(e.target.value)}
          inputMode={param.type === "number" ? "decimal" : undefined}
        />
      )}
      <p
        id={`${id}-help`}
        className={`text-[11px] leading-relaxed ${showError ? "text-rose-300" : "text-neutral-500"}`}
      >
        {showError
          ? error
          : param.description ||
            (param.type === "json"
              ? "JSON object. Insert variables inside quoted values."
              : param.required
                ? "Required · accepts variables"
                : "Optional")}
      </p>
    </div>
  );
}

export function ActionParameters({
  node,
  nodes,
  onChange,
}: {
  node: ActionNode;
  nodes: WorkflowNode[];
  onChange: (params: Record<string, unknown>) => void;
}) {
  const action = CONNECTOR_REGISTRY[node.connector]?.actions.find(
    (a) => a.id === node.action,
  );
  return (
    <fieldset className="space-y-4 border-t border-neutral-800 pt-4">
      <legend className="text-xs font-semibold text-neutral-200">
        Action parameters
      </legend>
      <p className="text-[11px] leading-relaxed text-neutral-400">
        {action?.description} Fields marked * are required.
      </p>
      {action?.params.map((param) => (
        <ParameterField
          key={`${node.id}-${node.connector}-${node.action}-${param.name}`}
          param={param}
          value={node.with?.[param.name] ?? param.default}
          nodes={nodes}
          onChange={(value) => onChange({ ...node.with, [param.name]: value })}
        />
      ))}
    </fieldset>
  );
}
