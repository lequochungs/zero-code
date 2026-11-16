import { useState } from "react";
import {
  ChevronDown,
  CircleAlert,
  CornerDownRight,
  FileText,
  Sparkles,
} from "lucide-react";
import { cn } from "#/utils/utils";
import { MarkdownRenderer } from "../markdown/markdown-renderer";
import type { ChatEntry } from "#/stores/chat-store";
import { ImageLightbox } from "./image-lightbox";

export interface ChatMessageProps {
  entry: ChatEntry;
  /** True for the agent bubble that is still receiving chunks. */
  streaming?: boolean;
  workspaceId?: string;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * One entry of the conversation. Positioning is the turn's job; this only
 * decides how a message, a thought, a tool call or an error looks.
 */
export function ChatMessage({
  entry,
  streaming,
  workspaceId,
}: ChatMessageProps) {
  const [thoughtOpen, setThoughtOpen] = useState(false);

  // Tool calls get their own expandable row; this component handles prose.
  if (entry.kind === "tool") return null;

  if (entry.kind === "user") {
    const attachments = entry.attachments ?? [];
    return (
      <div className="flex justify-end" data-testid="chat-user-message">
        <div className="flex max-w-[85%] min-w-0 flex-col items-end gap-1">
          {entry.steering ? (
            <span className="flex items-center gap-1 text-[10px] text-amber-300/80">
              <CornerDownRight className="h-2.5 w-2.5" aria-hidden />
              Steered mid-turn
            </span>
          ) : null}
          <div className="max-w-full rounded-2xl rounded-br-md border border-sky-500/25 bg-sky-500/10 px-4 py-2.5 text-sm leading-6 break-words whitespace-pre-wrap text-sky-50">
            {attachments.length > 0 ? (
              <ul
                className="mb-2 flex flex-wrap justify-end gap-2"
                aria-label="Attached files"
              >
                {attachments.map((attachment) => (
                  <li key={attachment.id}>
                    {attachment.previewUrl ? (
                      <ImageLightbox
                        src={attachment.previewUrl}
                        alt={attachment.name}
                        width={192}
                        height={128}
                        buttonClassName="rounded-lg border border-white/10"
                        imageClassName="h-28 w-40 bg-black/20 object-contain"
                      />
                    ) : (
                      <span className="flex max-w-56 items-center gap-2 rounded-lg border border-white/10 bg-neutral-950/25 px-2.5 py-1.5">
                        <FileText
                          className="h-3.5 w-3.5 shrink-0 text-sky-200"
                          aria-hidden
                        />
                        <span className="min-w-0 text-left">
                          <span className="block truncate text-[11px] font-medium text-sky-50">
                            {attachment.name}
                          </span>
                          <span className="block text-[9px] text-sky-200/60">
                            {formatSize(attachment.size)}
                          </span>
                        </span>
                      </span>
                    )}
                  </li>
                ))}
              </ul>
            ) : null}
            {entry.text ? entry.text : null}
          </div>
        </div>
      </div>
    );
  }

  if (entry.kind === "agent") {
    if (
      entry.text.startsWith("Warning: This session was recorded with model ") ||
      (entry.text.includes("This session was recorded with model ") &&
        entry.text.includes("Consider switching back to"))
    ) {
      return null;
    }
    return (
      <div
        className="min-w-0 text-sm leading-6 text-neutral-100"
        data-testid="chat-agent-message"
      >
        <MarkdownRenderer
          content={entry.text}
          workspaceId={workspaceId}
          includeStandard
          includeHeadings
          streaming={streaming}
        />
        {streaming ? (
          <span className="ml-0.5 inline-block h-4 w-[2px] translate-y-0.5 animate-pulse bg-emerald-400" />
        ) : null}
      </div>
    );
  }

  if (entry.kind === "thought") {
    const preview = entry.text.trim().split("\n")[0]?.slice(0, 90) ?? "";
    return (
      <div>
        <button
          type="button"
          onClick={() => setThoughtOpen((open) => !open)}
          className="flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border border-neutral-800/80 bg-neutral-900/60 px-2.5 py-1 text-[11px] text-neutral-500 hover:text-neutral-300"
          aria-expanded={thoughtOpen}
        >
          <Sparkles className="h-3 w-3 shrink-0" aria-hidden />
          <span className="truncate">{preview || "Thinking"}</span>
          <ChevronDown
            className={cn(
              "h-3 w-3 shrink-0 transition-transform",
              thoughtOpen && "rotate-180",
            )}
            aria-hidden
          />
        </button>
        {thoughtOpen ? (
          <p className="mt-1.5 max-w-[85%] border-l border-neutral-800 pl-3 text-xs leading-5 break-words whitespace-pre-wrap text-neutral-500 italic">
            {entry.text}
          </p>
        ) : null}
      </div>
    );
  }

  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-rose-500/25 bg-rose-500/5 px-3 py-2 text-xs leading-5 text-rose-200"
      data-testid="chat-error"
    >
      <CircleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" aria-hidden />
      <span className="break-words whitespace-pre-wrap">{entry.text}</span>
    </div>
  );
}
