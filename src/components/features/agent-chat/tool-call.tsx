import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronRight,
  Copy,
  FileText,
  Globe,
  Loader2,
  Pencil,
  Search,
  Sparkles,
  SquareTerminal,
  Trash2,
  Wrench,
  X,
} from "lucide-react";
import type { ChatEntry } from "#/stores/chat-store";
import { cn } from "#/utils/utils";
import { ImageLightbox } from "./image-lightbox";

type ToolEntry = Extract<ChatEntry, { kind: "tool" }>;

const KIND_ICONS: Record<string, typeof Wrench> = {
  execute: SquareTerminal,
  read: FileText,
  edit: Pencil,
  delete: Trash2,
  move: FileText,
  search: Search,
  fetch: Globe,
  think: Sparkles,
};

function formatDuration(ms: number): string {
  if (ms < 1000) return "<1s";
  if (ms < 60_000) return `${(ms / 1000).toFixed(1)}s`;
  const minutes = Math.floor(ms / 60_000);
  const seconds = Math.round((ms % 60_000) / 1000);
  return `${minutes}m ${String(seconds).padStart(2, "0")}s`;
}

function durationOf(entry: ToolEntry): string | null {
  const end = entry.endedAt;
  if (!end) return null;
  return formatDuration(Math.max(0, end - entry.startedAt));
}

function tailLines(text: string | undefined, count: number): string {
  if (!text) return "";
  const lines = text.replace(/\s+$/, "").split("\n");
  return lines.slice(-count).join("\n");
}

function isRunning(status: string): boolean {
  return status === "pending" || status === "in_progress";
}

/** Short, human name for a file path: the workspace-relative tail. */
function shortPath(path: string): string {
  const parts = path.split("/").filter(Boolean);
  return parts.length > 2 ? `…/${parts.slice(-2).join("/")}` : path;
}

export function ToolCallRow({ entry }: { entry: ToolEntry }) {
  const [open, setOpen] = useState(false);
  const running = isRunning(entry.status);
  const failed = entry.status === "failed" || (entry.exitCode ?? 0) !== 0;
  const Icon = KIND_ICONS[entry.kindLabel ?? ""] ?? Wrench;
  const label = entry.command ?? entry.title;
  const duration = durationOf(entry);
  const preview = running
    ? tailLines(entry.output, 2)
    : failed
      ? tailLines(entry.output, 3)
      : "";
  const hasDetail = Boolean(
    entry.output ||
    entry.command ||
    entry.diffs?.length ||
    entry.paths?.length ||
    entry.rawInput ||
    entry.rawOutput,
  );

  return (
    <li className="group" data-testid="chat-tool-call">
      <button
        type="button"
        onClick={() => hasDetail && setOpen((value) => !value)}
        aria-expanded={hasDetail ? open : undefined}
        className={cn(
          "flex w-full items-center gap-2 px-2.5 py-1 text-left text-[11px]",
          hasDetail
            ? "cursor-pointer hover:bg-neutral-800/50"
            : "cursor-default",
        )}
      >
        <Icon className="h-3 w-3 shrink-0 text-neutral-500" aria-hidden />
        <span
          className={cn(
            "min-w-0 flex-1 truncate font-mono",
            failed ? "text-rose-300" : "text-neutral-300",
          )}
          title={label}
        >
          {label}
        </span>
        {entry.kindLabel ? (
          <span className="hidden shrink-0 rounded bg-neutral-800/70 px-1.5 py-0.5 text-[9px] tracking-wide text-neutral-500 uppercase sm:inline">
            {entry.kindLabel}
          </span>
        ) : null}
        {duration ? (
          <span className="shrink-0 font-mono text-[10px] text-neutral-600">
            {duration}
          </span>
        ) : null}
        {running ? (
          <Loader2
            className="h-3 w-3 shrink-0 animate-spin text-amber-300"
            aria-hidden
          />
        ) : failed ? (
          <X className="h-3 w-3 shrink-0 text-rose-400" aria-hidden />
        ) : (
          <Check className="h-3 w-3 shrink-0 text-emerald-400" aria-hidden />
        )}
        {hasDetail ? (
          <ChevronRight
            className={cn(
              "h-3 w-3 shrink-0 text-neutral-600 transition-transform",
              open && "rotate-90",
            )}
            aria-hidden
          />
        ) : null}
      </button>

      {preview && !open ? (
        <pre className="mx-2.5 mb-1 max-h-8 overflow-hidden font-mono text-[10px] leading-4 whitespace-pre-wrap text-neutral-500 opacity-80">
          {preview}
        </pre>
      ) : null}

      {entry.images?.length ? (
        <div
          className="mx-2.5 mb-2 flex flex-wrap gap-2"
          data-testid="tool-call-images"
        >
          {entry.images.map((image, idx) => (
            <ImageLightbox
              key={`${entry.id}-img-${idx}`}
              src={image.dataUrl}
              alt={`${label} (${idx + 1})`}
              width={480}
              height={320}
              buttonClassName="rounded-lg border border-neutral-800 bg-neutral-950/60"
              imageClassName="max-h-64 w-auto object-contain"
            />
          ))}
        </div>
      ) : null}

      {open ? (
        <div
          data-testid="tool-call-detail"
          className="mx-2.5 mb-1.5 rounded-md border border-neutral-800/80 bg-neutral-950/60"
        >
          {entry.command ? (
            <div className="border-b border-neutral-800/60 px-2 py-1.5">
              <p className="flex items-start gap-1.5 font-mono text-[11px] leading-4 text-neutral-200">
                <span className="shrink-0 text-emerald-400">$</span>
                <span className="min-w-0 break-all whitespace-pre-wrap">
                  {entry.command}
                </span>
              </p>
              {entry.cwd ? (
                <p className="mt-0.5 truncate pl-3 font-mono text-[10px] text-neutral-600">
                  {shortPath(entry.cwd)}
                </p>
              ) : null}
            </div>
          ) : entry.rawInput ? (
            <div className="border-b border-neutral-800/60 px-2 py-1.5">
              <pre className="max-h-32 overflow-auto font-mono text-[10px] leading-4 whitespace-pre-wrap text-neutral-500">
                {JSON.stringify(entry.rawInput, null, 2)}
              </pre>
            </div>
          ) : null}

          {entry.diffs?.length ? (
            <div className="border-b border-neutral-800/60">
              {entry.diffs.map((diff) => (
                <div key={diff.path} className="px-2 py-1.5">
                  <p className="truncate font-mono text-[10px] text-neutral-500">
                    {shortPath(diff.path)}
                  </p>
                  <pre className="mt-1 max-h-40 overflow-auto font-mono text-[10px] leading-4">
                    {(diff.oldText ?? "")
                      .split("\n")
                      .filter(Boolean)
                      .map((line, index) => (
                        <div key={`old-${index}`} className="text-rose-400/80">
                          - {line}
                        </div>
                      ))}
                    {(diff.newText ?? "")
                      .split("\n")
                      .filter(Boolean)
                      .map((line, index) => (
                        <div
                          key={`new-${index}`}
                          className="text-emerald-400/80"
                        >
                          + {line}
                        </div>
                      ))}
                  </pre>
                </div>
              ))}
            </div>
          ) : null}

          {entry.output ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => {
                  void navigator.clipboard?.writeText(entry.output ?? "");
                }}
                aria-label="Copy output"
                title="Copy output"
                className="absolute top-1 right-1 cursor-pointer rounded p-0.5 text-neutral-600 hover:bg-neutral-800 hover:text-neutral-300"
              >
                <Copy className="h-3 w-3" />
              </button>
              <pre className="max-h-56 overflow-auto px-2 py-1.5 pr-6 font-mono text-[10px] leading-4 whitespace-pre-wrap text-neutral-400">
                {entry.output}
              </pre>
            </div>
          ) : null}

          {entry.paths?.length ? (
            <div className="flex flex-wrap gap-1 px-2 py-1.5">
              {entry.paths.map((path) => (
                <span
                  key={path}
                  title={path}
                  className="max-w-full truncate rounded bg-neutral-900 px-1.5 py-0.5 font-mono text-[10px] text-neutral-400"
                >
                  {shortPath(path)}
                </span>
              ))}
            </div>
          ) : null}

          {!entry.command && !entry.output && !entry.diffs?.length ? (
            <pre className="max-h-40 overflow-auto px-2 py-1.5 font-mono text-[10px] leading-4 whitespace-pre-wrap text-neutral-500">
              {JSON.stringify(entry.rawInput ?? entry.rawOutput ?? {}, null, 2)}
            </pre>
          ) : null}

          {typeof entry.exitCode === "number" ? (
            <p
              className={cn(
                "border-t border-neutral-800/60 px-2 py-1 font-mono text-[10px]",
                entry.exitCode === 0 ? "text-neutral-600" : "text-rose-400",
              )}
            >
              exit {entry.exitCode}
            </p>
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/**
 * High-focus spotlight card for the active running tool.
 * Displays live elapsed time, clear command/target, and real-time streaming output ticker.
 */
export function ActiveToolSpotlight({ entry }: { entry: ToolEntry }) {
  const running = isRunning(entry.status);
  const failed = entry.status === "failed" || (entry.exitCode ?? 0) !== 0;
  const Icon = KIND_ICONS[entry.kindLabel ?? ""] ?? Wrench;
  const label = entry.command ?? entry.title;
  const terminalScrollRef = useRef<HTMLDivElement>(null);

  // Live duration ticker while running
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    const interval = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(interval);
  }, [running]);

  const elapsedMs = running
    ? Math.max(0, now - entry.startedAt)
    : entry.endedAt
      ? Math.max(0, entry.endedAt - entry.startedAt)
      : 0;
  const durationText = formatDuration(elapsedMs);

  // Auto-scroll the live output terminal to the bottom as delta streams in
  useEffect(() => {
    const el = terminalScrollRef.current;
    if (!el) return;
    el.scrollTop = el.scrollHeight;
  }, [entry.output]);

  const recentLines = entry.output ? tailLines(entry.output, 6) : "";

  return (
    <div
      data-testid="active-tool-spotlight"
      className={cn(
        "relative overflow-hidden rounded-xl border transition-all duration-300",
        running
          ? "border-amber-500/40 bg-neutral-950/90 shadow-[0_4px_20px_-4px_rgba(245,158,11,0.2)] animate-glow-amber"
          : failed
            ? "border-rose-500/30 bg-neutral-950/80"
            : "border-neutral-800 bg-neutral-950/60",
      )}
    >
      {/* Header bar */}
      <div className="flex items-center gap-2 border-b border-neutral-800/80 bg-neutral-900/40 px-3 py-2 text-xs">
        <span
          className={cn(
            "flex h-5 w-5 shrink-0 items-center justify-center rounded-md border",
            running
              ? "border-amber-500/30 bg-amber-500/10 text-amber-300"
              : failed
                ? "border-rose-500/30 bg-rose-500/10 text-rose-300"
                : "border-emerald-500/30 bg-emerald-500/10 text-emerald-300",
          )}
        >
          <Icon className="h-3 w-3" aria-hidden />
        </span>

        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span
              className="truncate font-mono text-[11px] font-medium text-neutral-200"
              title={label}
            >
              {label}
            </span>
            {entry.kindLabel ? (
              <span className="shrink-0 rounded bg-neutral-800 px-1.5 py-0.2 text-[9px] font-semibold tracking-wider text-neutral-400 uppercase">
                {entry.kindLabel}
              </span>
            ) : null}
          </div>
          {entry.cwd ? (
            <p className="truncate font-mono text-[10px] text-neutral-500">
              in {shortPath(entry.cwd)}
            </p>
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {running ? (
            <span className="flex items-center gap-1.5 rounded-full border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[10px] font-medium text-amber-200">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-amber-400" />
              <span>{durationText}</span>
            </span>
          ) : (
            <span className="font-mono text-[10px] text-neutral-500">
              {durationText}
            </span>
          )}
        </div>
      </div>

      {/* Streaming Terminal Delta Ticker */}
      <div className="p-2.5">
        {entry.output ? (
          <div
            ref={terminalScrollRef}
            className="max-h-36 overflow-y-auto rounded-lg border border-neutral-800/80 bg-black/60 p-2 font-mono text-[10.5px] leading-4.5 text-neutral-300 shadow-inner"
          >
            <pre className="whitespace-pre-wrap break-all">
              {recentLines}
              {running ? (
                <span className="inline-block h-3 w-1.5 translate-y-0.5 bg-amber-400 animate-cursor-blink ml-0.5" />
              ) : null}
            </pre>
          </div>
        ) : running ? (
          <div className="flex items-center gap-2 rounded-lg border border-neutral-800/60 bg-neutral-900/30 px-3 py-2 text-[11px] text-neutral-400">
            <Loader2 className="h-3 w-3 animate-spin text-amber-400" />
            <span className="italic">Running tool, waiting for output…</span>
          </div>
        ) : null}

        {/* Visual attachments / images if returned */}
        {entry.images?.length ? (
          <div className="mt-2 flex flex-wrap gap-2">
            {entry.images.map((image, idx) => (
              <ImageLightbox
                key={`${entry.id}-active-img-${idx}`}
                src={image.dataUrl}
                alt={`${label} (${idx + 1})`}
                width={480}
                height={320}
                buttonClassName="rounded-lg border border-neutral-800 bg-neutral-950/60"
                imageClassName="max-h-56 w-auto object-contain"
              />
            ))}
          </div>
        ) : null}
      </div>
    </div>
  );
}
