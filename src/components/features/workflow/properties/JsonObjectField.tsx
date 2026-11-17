import { useId, useState } from "react";

export function JsonObjectField({
  label,
  value,
  onChange,
  description,
  optional = true,
}: {
  label: string;
  value: Record<string, unknown> | undefined;
  onChange: (value: Record<string, unknown> | undefined) => void;
  description?: string;
  optional?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState(() =>
    value ? JSON.stringify(value, null, 2) : "",
  );
  const [touched, setTouched] = useState(false);
  let error = "";
  if (draft.trim()) {
    try {
      const parsed = JSON.parse(draft);
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        error = "Enter a JSON object enclosed in { and }.";
      }
    } catch {
      error = 'Enter valid JSON, for example {"result": "ok"}.';
    }
  } else if (!optional) {
    error = `${label} is required.`;
  }
  const showError = touched && !!error;
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block font-medium text-neutral-400">
        {label}{" "}
        {!optional && (
          <span className="text-sky-400" aria-hidden="true">
            *
          </span>
        )}
      </label>
      <textarea
        id={id}
        rows={4}
        value={draft}
        spellCheck={false}
        aria-invalid={showError}
        aria-describedby={`${id}-help`}
        placeholder={'{\n  "result": "ok"\n}'}
        onChange={(event) => {
          const next = event.target.value;
          setDraft(next);
          setTouched(false);
          if (!next.trim()) {
            onChange(undefined);
            return;
          }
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
            // Keep the last valid value while the user is still typing.
          }
        }}
        onBlur={() => setTouched(true)}
        className="w-full resize-y rounded border border-neutral-700 bg-neutral-950 p-2 font-mono text-xs leading-relaxed text-neutral-200 focus-visible:outline-2 focus-visible:outline-sky-400"
      />
      <p
        id={`${id}-help`}
        className={`text-[11px] leading-relaxed ${showError ? "text-rose-300" : "text-neutral-500"}`}
      >
        {showError
          ? error
          : description ||
            "Optional JSON object. Variables such as {{ nodes.check.output }} are allowed."}
      </p>
    </div>
  );
}
