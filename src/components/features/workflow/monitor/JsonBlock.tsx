import { useMemo, useState } from "react";
import { Check, Copy, Maximize2, Minimize2 } from "lucide-react";
import { cn } from "#/utils/utils";

function preview(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (Array.isArray(value)) return `[${value.length}]`;
  if (typeof value === "object") {
    const keys = Object.keys(value as Record<string, unknown>);
    return keys.length === 0
      ? "{}"
      : `{ ${keys.slice(0, 4).join(", ")}${keys.length > 4 ? ", …" : ""} }`;
  }
  if (typeof value === "string")
    return value.length > 60 ? `"${value.slice(0, 60)}…"` : `"${value}"`;
  return String(value);
}

export function JsonBlock({
  value,
  label,
  defaultOpen = false,
  tone = "neutral",
  maxHeight = 320,
  emptyLabel = "no data",
}: {
  value: unknown;
  label: string;
  defaultOpen?: boolean;
  tone?: "neutral" | "error" | "success";
  maxHeight?: number;
  emptyLabel?: string;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [copied, setCopied] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const text = useMemo(() => {
    try {
      return JSON.stringify(value ?? null, null, 2);
    } catch {
      return String(value);
    }
  }, [value]);
  const isEmpty =
    value === null ||
    value === undefined ||
    (typeof value === "object" &&
      !Array.isArray(value) &&
      Object.keys(value as Record<string, unknown>).length === 0);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1200);
    } catch {
      // Clipboard is unavailable without a secure context; the text is visible.
    }
  };

  return (
    <div
      className={cn(
        "overflow-hidden rounded-lg border bg-neutral-950/60",
        tone === "error"
          ? "border-rose-500/30"
          : tone === "success"
            ? "border-emerald-500/25"
            : "border-neutral-800/80",
      )}
    >
      <div className="flex items-center gap-1.5 px-2 py-1.5">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          <span className="text-[10px] text-neutral-600">
            {open ? "▾" : "▸"}
          </span>
          <span className="shrink-0 text-[10px] font-semibold tracking-wide text-neutral-400 uppercase">
            {label}
          </span>
          <span className="min-w-0 truncate font-mono text-[10px] text-neutral-600">
            {isEmpty ? emptyLabel : preview(value)}
          </span>
        </button>
        <button
          type="button"
          onClick={copy}
          title="Copy JSON"
          className="rounded p-1 text-neutral-600 hover:bg-neutral-800 hover:text-neutral-300"
        >
          {copied ? (
            <Check className="h-3 w-3 text-emerald-400" />
          ) : (
            <Copy className="h-3 w-3" />
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            setExpanded((value) => !value);
            setOpen(true);
          }}
          title={expanded ? "Collapse height" : "Expand height"}
          className="rounded p-1 text-neutral-600 hover:bg-neutral-800 hover:text-neutral-300"
        >
          {expanded ? (
            <Minimize2 className="h-3 w-3" />
          ) : (
            <Maximize2 className="h-3 w-3" />
          )}
        </button>
      </div>
      {open ? (
        <pre
          style={{ maxHeight: expanded ? "none" : maxHeight }}
          className="scrollbar-thin overflow-auto border-t border-neutral-800/70 bg-black/40 px-2.5 py-2 font-mono text-[11px] leading-relaxed break-all whitespace-pre-wrap text-neutral-300"
        >
          {text}
        </pre>
      ) : null}
    </div>
  );
}
