import { useId, useState } from "react";

type ConstValueType = "text" | "number" | "boolean" | "json";

function inferType(value: unknown): ConstValueType {
  if (typeof value === "number") return "number";
  if (typeof value === "boolean") return "boolean";
  if (value && typeof value === "object") return "json";
  return "text";
}

export function ConstValueField({
  value,
  onChange,
}: {
  value: unknown;
  onChange: (value: unknown) => void;
}) {
  const id = useId();
  const [type, setType] = useState<ConstValueType>(() => inferType(value));
  const [jsonDraft, setJsonDraft] = useState(() =>
    value && typeof value === "object"
      ? JSON.stringify(value, null, 2)
      : '{\n  "key": "value"\n}',
  );
  const [numberDraft, setNumberDraft] = useState(() =>
    typeof value === "number" ? String(value) : "",
  );
  const [touched, setTouched] = useState(false);
  let error = "";
  if (type === "json" && touched) {
    try {
      const parsed = JSON.parse(jsonDraft);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        error = "Enter a JSON object.";
      }
    } catch {
      error = "Enter valid JSON.";
    }
  }
  if (type === "number" && touched) {
    if (!numberDraft.trim()) error = "Enter a number.";
    else if (!Number.isFinite(Number(numberDraft)))
      error = "Enter a valid number.";
  }
  const control =
    "min-h-9 w-full rounded border border-neutral-700 bg-neutral-900 px-2 py-1 font-mono text-xs text-neutral-200 focus-visible:outline-2 focus-visible:outline-sky-400";
  return (
    <div className="space-y-1.5">
      <label
        htmlFor={`${id}-type`}
        className="block text-[10px] text-neutral-400"
      >
        Value type
      </label>
      <select
        id={`${id}-type`}
        value={type}
        onChange={(event) => {
          const next = event.target.value as ConstValueType;
          setType(next);
          setTouched(false);
          if (next === "text") {
            onChange("");
          } else if (next === "number") {
            setNumberDraft("0");
            onChange(0);
          } else if (next === "boolean") {
            onChange(false);
          } else {
            setJsonDraft('{\n  "key": "value"\n}');
            onChange({ key: "value" });
          }
        }}
        className={control}
      >
        <option value="text">Text</option>
        <option value="number">Number</option>
        <option value="boolean">Boolean</option>
        <option value="json">JSON object</option>
      </select>
      <label
        htmlFor={`${id}-value`}
        className="block text-[10px] text-neutral-400"
      >
        Value
      </label>
      {type === "boolean" ? (
        <select
          id={`${id}-value`}
          value={String(Boolean(value))}
          onChange={(event) => onChange(event.target.value === "true")}
          className={control}
        >
          <option value="false">No</option>
          <option value="true">Yes</option>
        </select>
      ) : type === "json" ? (
        <textarea
          id={`${id}-value`}
          rows={4}
          value={jsonDraft}
          spellCheck={false}
          aria-invalid={!!error}
          aria-describedby={`${id}-help`}
          onChange={(event) => {
            const next = event.target.value;
            setJsonDraft(next);
            setTouched(false);
            try {
              const parsed = JSON.parse(next);
              if (
                parsed &&
                typeof parsed === "object" &&
                !Array.isArray(parsed)
              ) {
                onChange(parsed);
              }
            } catch {
              // Preserve the last valid value while editing.
            }
          }}
          onBlur={() => setTouched(true)}
          className={`${control} resize-y leading-relaxed`}
        />
      ) : (
        <input
          id={`${id}-value`}
          value={type === "number" ? numberDraft : String(value ?? "")}
          inputMode={type === "number" ? "decimal" : undefined}
          aria-invalid={touched && !!error}
          aria-describedby={`${id}-help`}
          onBlur={() => setTouched(true)}
          onChange={(event) => {
            const next = event.target.value;
            setTouched(false);
            if (type === "number") {
              setNumberDraft(next);
              onChange(
                next.trim() && Number.isFinite(Number(next))
                  ? Number(next)
                  : next,
              );
            } else {
              onChange(next);
            }
          }}
          className={control}
        />
      )}
      <p
        id={`${id}-help`}
        className={`text-[10px] ${error ? "text-rose-300" : "text-neutral-500"}`}
      >
        {error ||
          (type === "json"
            ? "The value is exposed as structured data."
            : "Use Insert Var in downstream fields to reference this value.")}
      </p>
    </div>
  );
}
