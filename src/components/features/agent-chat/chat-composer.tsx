import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { ArrowUp, FileText, Loader2, Paperclip, Square, X } from "lucide-react";
import type { AgentPromptAttachment } from "#/workflow/core/agent-protocol";
import { prepareAttachments } from "#/utils/chat-attachments";
import { cn } from "#/utils/utils";
import { ImageLightbox } from "./image-lightbox";

export interface ChatComposerProps {
  controls?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onStop: () => void;
  running: boolean;
  disabled?: boolean;
  placeholder?: string;
  attachments: AgentPromptAttachment[];
  onAddAttachments: (attachments: AgentPromptAttachment[]) => void;
  onRemoveAttachment: (attachmentId: string) => void;
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function imagePreview(attachment: AgentPromptAttachment): string | undefined {
  if (attachment.kind !== "image" || !attachment.data) return undefined;
  return `data:${attachment.mimeType};base64,${attachment.data}`;
}

/**
 * Composer for the agent chat: auto-growing textarea, Enter to send, file
 * attachments, and images pasted straight from the clipboard.
 *
 * One button, two meanings: while the agent works it is Stop until the box has
 * content, then it turns into Send (the message becomes a steer).
 */
export function ChatComposer({
  controls,
  value,
  onChange,
  onSubmit,
  onStop,
  running,
  disabled,
  placeholder,
  attachments,
  onAddAttachments,
  onRemoveAttachment,
}: ChatComposerProps) {
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [reading, setReading] = useState(false);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const helpId = useId();

  // Grow with the content, capped so the transcript keeps most of the height.
  useEffect(() => {
    const node = textareaRef.current;
    if (!node) return;
    node.style.height = "auto";
    node.style.height = `${Math.min(node.scrollHeight, 200)}px`;
  }, [value]);

  const hasText = value.trim().length > 0;
  const hasContent = hasText || attachments.length > 0;
  const canSend = !disabled && !reading && hasContent;
  const showStop = running && !hasContent;

  const addFiles = async (files: File[]) => {
    if (files.length === 0 || disabled) return;
    setReading(true);
    setAttachmentError(null);
    const result = await prepareAttachments(files, attachments);
    if (result.attachments.length > 0) {
      onAddAttachments(result.attachments);
    }
    setAttachmentError(result.error);
    setReading(false);
  };

  return (
    <div className="border-t border-neutral-800/80 bg-neutral-950/80 px-3 pt-3 pb-3 backdrop-blur sm:px-4">
      <form
        ref={formRef}
        aria-label="Message the agent"
        onSubmit={(event) => {
          event.preventDefault();
          if (canSend) onSubmit();
        }}
        onDragOver={(event) => {
          if (disabled) return;
          if (!Array.from(event.dataTransfer.types).includes("Files")) return;
          event.preventDefault();
          event.dataTransfer.dropEffect = "copy";
          setDragging(true);
        }}
        onDragLeave={(event) => {
          const next = event.relatedTarget;
          if (!(next instanceof Node) || !event.currentTarget.contains(next)) {
            setDragging(false);
          }
        }}
        onDrop={(event) => {
          if (disabled) return;
          const files = Array.from(event.dataTransfer.files);
          if (files.length === 0) return;
          event.preventDefault();
          setDragging(false);
          void addFiles(files);
        }}
        aria-busy={reading}
        className="@container/composer mx-auto w-full max-w-3xl"
      >
        <div
          className={cn(
            "rounded-2xl border bg-neutral-900/70 transition-colors",
            "border-neutral-800 focus-within:border-emerald-500/50 focus-within:bg-neutral-900",
            dragging && "border-emerald-500/60 bg-emerald-500/5",
            disabled && "opacity-60",
          )}
        >
          {attachments.length > 0 ? (
            <ul
              aria-label="Attached files"
              className="flex flex-wrap gap-1.5 px-3 pt-2.5"
            >
              {attachments.map((attachment) => {
                const preview = imagePreview(attachment);
                return (
                  <li
                    key={attachment.id}
                    className="flex min-w-0 max-w-full items-center gap-2 rounded-lg border border-neutral-700/70 bg-neutral-950/70 py-1 pr-1 pl-1.5"
                  >
                    {preview ? (
                      <ImageLightbox
                        src={preview}
                        alt={attachment.name}
                        width={32}
                        height={32}
                        buttonClassName="shrink-0 rounded-md"
                        imageClassName="h-8 w-8 object-cover"
                      />
                    ) : (
                      <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md bg-neutral-800 text-neutral-400">
                        <FileText className="h-3.5 w-3.5" aria-hidden />
                      </span>
                    )}
                    <span className="min-w-0">
                      <span className="block max-w-44 truncate text-[11px] font-medium text-neutral-200">
                        {attachment.name}
                      </span>
                      <span className="block text-[9px] text-neutral-500">
                        {formatSize(attachment.size)}
                      </span>
                    </span>
                    <button
                      type="button"
                      onClick={() => onRemoveAttachment(attachment.id)}
                      aria-label={`Remove ${attachment.name}`}
                      title={`Remove ${attachment.name}`}
                      className="flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-neutral-500 hover:bg-neutral-800 hover:text-neutral-200"
                    >
                      <X className="h-3 w-3" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}

          <input
            ref={fileInputRef}
            type="file"
            multiple
            tabIndex={-1}
            aria-label="Choose files to attach"
            className="sr-only"
            onChange={(event) => {
              const files = Array.from(event.target.files ?? []);
              event.target.value = "";
              void addFiles(files);
            }}
          />
          <textarea
            ref={textareaRef}
            value={value}
            onChange={(event) => onChange(event.target.value)}
            onPaste={(event) => {
              const files = Array.from(event.clipboardData.files);
              if (files.length === 0) return;
              event.preventDefault();
              void addFiles(files);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Enter" || event.shiftKey) return;
              event.preventDefault();
              // IME conversion uses Enter to confirm a candidate; Safari can
              // clear isComposing before this handler sees that keystroke.
              if (event.nativeEvent.isComposing || event.keyCode === 229) {
                return;
              }
              if (canSend) formRef.current?.requestSubmit();
            }}
            rows={1}
            disabled={disabled}
            placeholder={placeholder}
            aria-label="Message the agent"
            aria-describedby={attachmentError ? helpId : undefined}
            className="block max-h-[200px] min-h-[48px] w-full resize-none bg-transparent px-4 pt-3 pb-1 text-base leading-6 text-neutral-100 placeholder:text-neutral-600 focus:outline-none sm:text-sm"
          />

          <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 px-2 pb-2">
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              disabled={disabled || reading}
              title="Attach files or images"
              aria-label="Attach files or images"
              aria-describedby={attachmentError ? helpId : undefined}
              className="flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-xl text-neutral-500 transition-colors hover:bg-neutral-800 hover:text-neutral-200 disabled:cursor-not-allowed disabled:opacity-40"
            >
              {reading ? (
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden />
              ) : (
                <Paperclip className="h-4 w-4" aria-hidden />
              )}
            </button>

            <div className="flex min-w-0 items-center gap-1.5">{controls}</div>
            {showStop ? (
              <button
                type="button"
                onClick={onStop}
                title="Stop the agent"
                className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full bg-rose-500/90 text-white transition-colors hover:bg-rose-500"
                aria-label="Stop the agent"
              >
                <Square className="h-3.5 w-3.5" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={!canSend}
                title={
                  running
                    ? "Send this to the running turn"
                    : "Send message (Enter)"
                }
                className={cn(
                  "flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full transition-colors disabled:cursor-not-allowed disabled:bg-neutral-800 disabled:text-neutral-600",
                  running
                    ? "bg-amber-400 text-neutral-950 hover:bg-amber-300"
                    : "bg-emerald-500 text-neutral-950 hover:bg-emerald-400",
                )}
                aria-label="Send message"
              >
                <ArrowUp className="h-4 w-4" />
              </button>
            )}
          </div>
        </div>

        {attachmentError ? (
          <p
            id={helpId}
            className="mt-1.5 px-1 text-[10px] text-rose-300"
            role="alert"
          >
            {attachmentError}
          </p>
        ) : null}
        {reading ? (
          <span role="status" className="sr-only">
            Reading attachments…
          </span>
        ) : null}
      </form>
    </div>
  );
}
