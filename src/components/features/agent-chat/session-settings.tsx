import { useEffect, useRef, useState } from "react";
import { Check, ChevronDown, Cpu, Loader2, Search } from "lucide-react";
import type {
  AgentConfigOption,
  AgentModelOption,
} from "#/workflow/core/agent-protocol";
import { cn } from "#/utils/utils";
import { engineModel } from "#/workflow/core/engine-model";

export interface SessionSettingsProps {
  /** Settings the agent advertised for this session. */
  options: AgentConfigOption[];
  /** Current selection by option id. */
  config: Record<string, string>;
  /** Model×effort pairs; reasoning levels differ per model. */
  models?: AgentModelOption[];
  /** True while the agent is being asked which models it offers. */
  loading?: boolean;
  /** Active provider id (e.g. "codex", "agy"). */
  provider?: string;
  modelChoices?: { value: string; name: string; description?: string }[];
  modelSelection?: string;
  modelLabel?: string;
  onChange: (configId: string, value: string) => void;
  /** Forget a value the new model no longer supports. */
  onClear: (configId: string) => void;
}

/** ACP marks these with a `category`, which is more stable than an id. */
function isModel(option: AgentConfigOption): boolean {
  return option.category === "model";
}

function isEffort(option: AgentConfigOption): boolean {
  return option.category === "thought_level";
}

/** ACP's approval + sandbox preset (`read-only`, `agent`, …). */
function isMode(option: AgentConfigOption): boolean {
  return option.category === "mode";
}

function selected(
  option: AgentConfigOption,
  config: Record<string, string>,
): string {
  const value = config[option.id];
  if (value && option.options.some((choice) => choice.value === value)) {
    return value;
  }
  return typeof option.currentValue === "string" ? option.currentValue : "";
}

/** The reasoning levels one model accepts, in the agent's own order. */
function effortsFor(models: AgentModelOption[], model: string): string[] {
  const levels: string[] = [];
  const modelLower = model.toLowerCase();
  for (const entry of models) {
    // 1. Bracket syntax: gpt-6.1-sol[high] (Codex)
    const bracketMatch = /^(.*)\[([^\]]+)\]$/.exec(entry.modelId);
    if (bracketMatch) {
      const base = bracketMatch[1].toLowerCase();
      const effort = bracketMatch[2].toLowerCase();
      if (base === modelLower && !levels.includes(effort)) {
        levels.push(effort);
      }
      continue;
    }
    // 2. Dash syntax in name or modelId: claude-sonnet-5-5-high (AGY)
    const idOrName = entry.name?.includes("(")
      ? entry.modelId
      : entry.name || entry.modelId;
    const dashMatch = /^(.*)-(minimal|low|medium|high|xhigh|max|ultra)$/i.exec(
      idOrName,
    );
    if (dashMatch) {
      const base = dashMatch[1].toLowerCase();
      const effort = dashMatch[2].toLowerCase();
      if (
        (base === modelLower ||
          entry.name.toLowerCase().startsWith(modelLower)) &&
        !levels.includes(effort)
      ) {
        levels.push(effort);
      }
      continue;
    }
    // 3. Parentheses syntax in name: Gemini 3.8 Flash (High) (AGY)
    const parenMatch =
      /^(.*)\s*\((minimal|low|medium|high|xhigh|max|ultra)\)$/i.exec(
        entry.name,
      );
    if (parenMatch) {
      const effort = parenMatch[2].toLowerCase();
      if (
        entry.modelId.toLowerCase().startsWith(modelLower) &&
        !levels.includes(effort)
      ) {
        levels.push(effort);
      }
    }
  }
  return levels;
}

/** Short, consistent chip labels; the agent's own names can be terse. */
const EFFORT_LABELS: Record<string, string> = {
  none: "None",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
  ultra: "Ultra",
};

function labelFor(
  option: AgentConfigOption | undefined,
  config: Record<string, string>,
): string {
  if (!option) return "";
  const value = selected(option, config);
  return option.options.find((choice) => choice.value === value)?.name ?? value;
}

/**
 * Model picker plus the session's permission preset: one click opens a
 * searchable list, another picks the model. No nested selects — the list is
 * the control, and picking writes through to the live session immediately.
 *
 * Choices come from the app-managed provider catalogue or the agent's ACP
 * `configOptions`, so this stays in step with the active engine.
 */
export function SessionSettings({
  options,
  config,
  models: catalog = [],
  loading = false,
  provider,
  modelChoices,
  modelSelection,
  modelLabel,
  onChange,
  onClear,
}: SessionSettingsProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const modelOption = options.find(isModel);
  const effortOption = options.find(isEffort);
  const modeOption = options.find(isMode);
  const models = modelChoices ?? modelOption?.options ?? [];
  const currentModel = modelOption ? selected(modelOption, config) : "";
  const pickerModel = modelSelection ?? currentModel;
  const currentEffort = effortOption ? selected(effortOption, config) : "";
  const currentMode = modeOption ? selected(modeOption, config) : "";
  // AGY starts with --dangerously-skip-permissions. Its ACP catalogue still
  // says "Default", even though permission checks are disabled process-wide.
  const agyTurbo = provider === "agy";
  const modeLabel = agyTurbo ? "Turbo" : labelFor(modeOption, config);
  const modeDescription =
    modeOption?.options.find((choice) => choice.value === currentMode)
      ?.description ??
    modeOption?.description ??
    "";

  // Not every model can be tuned: claude/gemini ship with a fixed level and
  // the agent removes `reasoning_effort` entirely, deepseek only offers
  // low/high/max. The catalogue lists the real pairs, so use it.
  const efforts =
    catalog.length > 0
      ? effortsFor(catalog, currentModel)
      : (effortOption?.options.map((choice) => choice.value) ?? []);
  const reasoningAvailable = efforts.length > 0;
  const effortId =
    effortOption?.id ??
    (provider === "agy" ? "thought_level" : "reasoning_effort");
  const currentEffortName = reasoningAvailable
    ? (EFFORT_LABELS[currentEffort] ?? currentEffort)
    : "";

  // Keep the latest values reachable when the panel opens, without making the
  // open effect re-run on every streamed config update.
  const latest = useRef({ models, currentModel: pickerModel });
  latest.current = { models, currentModel: pickerModel };

  const needle = query.trim().toLowerCase();
  const visible = needle
    ? models.filter((choice) => {
        const text =
          `${choice.name} ${choice.value} ${choice.description ?? ""}`.toLowerCase();
        return needle.split(/\s+/).every((term) => text.includes(term));
      })
    : models;

  useEffect(() => {
    if (!open) {
      return undefined;
    }
    setQuery("");
    const index = latest.current.models.findIndex(
      (choice) => choice.value === latest.current.currentModel,
    );
    setActive(index >= 0 ? index : 0);
    const timer = setTimeout(() => searchRef.current?.focus(), 20);
    return () => clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  useEffect(() => {
    if (!open) return;
    listRef.current
      ?.querySelector<HTMLElement>(`[data-index="${active}"]`)
      ?.scrollIntoView({ block: "nearest" });
  }, [active, open]);

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (event: MouseEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  const pick = (value: string) => {
    const folded = engineModel(provider ?? "", value);
    const modelValue = folded.model;
    if (!modelValue || !modelOption) return;
    onChange(modelOption.id, modelValue);
    if (folded.level) {
      // AGY reads the level from the model id, so carry it to its own option.
      onChange(effortId, folded.level);
      return;
    }
    const next = catalog.length > 0 ? effortsFor(catalog, modelValue) : [];
    if (catalog.length === 0) return;
    if (next.length === 0) {
      // Fixed-level model: drop the stale effort instead of sending it.
      if (currentEffort) onClear(effortId);
      return;
    }
    if (!next.includes(currentEffort)) {
      const preferred =
        ["medium", "high", "low", "xhigh", "max", "none"].find((level) =>
          next.includes(level),
        ) ?? next[0];
      onChange(effortId, preferred);
    }
  };

  const onPanelKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown") {
      event.preventDefault();
      setActive((index) => Math.min(visible.length - 1, index + 1));
      return;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setActive((index) => Math.max(0, index - 1));
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      const choice = visible[active];
      if (choice) pick(choice.value);
    }
  };

  if (!models.length && !modelOption && !effortOption && !modeOption) {
    // Nothing to pick yet: show that we are looking, else stay invisible.
    if (!loading) return null;
    return (
      <span
        title="Looking up the settings this agent offers…"
        className="flex items-center gap-1.5 rounded-md border border-neutral-800 bg-neutral-900/60 px-2 py-1 text-[11px] text-neutral-500"
      >
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
        Settings
      </span>
    );
  }

  const modelName = modelLabel ?? labelFor(modelOption, config);

  return (
    <div ref={containerRef} className="relative min-w-0 max-w-52 flex-1">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`Agent settings: ${modelName}${currentEffortName ? `, ${currentEffortName} reasoning` : ""}${modeLabel ? `, ${modeLabel} permissions` : ""}`}
        title={`${modelName} · ${[currentEffortName, modeLabel].filter(Boolean).join(" · ")}`}
        className="flex h-7 w-full min-w-0 cursor-pointer items-center gap-1.5 rounded-md border border-neutral-800 bg-neutral-900/60 px-2 text-[11px] text-neutral-300 hover:border-neutral-700 hover:text-neutral-100 focus-visible:outline-2 focus-visible:outline-emerald-400"
      >
        <Cpu
          className="hidden h-3.5 w-3.5 shrink-0 text-neutral-400 @[24rem]/composer:block"
          aria-hidden
        />
        <span className="min-w-0 flex-1 truncate text-left">
          {modelName || modeLabel || "Settings"}
        </span>
        <ChevronDown
          className={cn(
            "h-3 w-3 shrink-0 text-neutral-500 transition-transform",
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>

      {open ? (
        <div
          role="dialog"
          aria-label="Agent settings"
          className="absolute bottom-full left-0 z-40 mb-2 w-80 max-w-[calc(100vw-5rem)] overflow-hidden rounded-xl border border-neutral-800 bg-neutral-950 shadow-2xl"
        >
          {agyTurbo ? (
            <div className="border-b border-neutral-800/80 px-2.5 py-2">
              <p className="text-[10px] font-semibold text-amber-300">Turbo</p>
              <p className="mt-1.5 text-[10px] leading-snug text-neutral-500">
                Tools run without approval prompts.
              </p>
            </div>
          ) : modeOption ? (
            <div className="border-b border-neutral-800/80 px-2.5 py-2">
              <p className="mb-1.5 text-[10px] font-semibold tracking-wide text-neutral-500 uppercase">
                Permissions
              </p>
              <div
                role="radiogroup"
                aria-label="Permission mode"
                className="grid grid-cols-2 gap-1"
              >
                {modeOption.options.map((choice) => {
                  const isCurrent = choice.value === currentMode;
                  return (
                    <button
                      key={choice.value}
                      type="button"
                      role="radio"
                      aria-checked={isCurrent}
                      title={choice.description ?? choice.name}
                      onClick={() => onChange(modeOption.id, choice.value)}
                      className={cn(
                        "cursor-pointer rounded-md border px-1.5 py-1 text-[10px]",
                        isCurrent
                          ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                          : "border-neutral-800 text-neutral-400 hover:border-neutral-700 hover:text-neutral-200",
                      )}
                    >
                      {choice.name}
                    </button>
                  );
                })}
              </div>
              {modeDescription ? (
                <p className="mt-1.5 text-[10px] leading-snug text-neutral-500">
                  {modeDescription}
                </p>
              ) : null}
            </div>
          ) : null}

          {models.length > 0 ? (
            <>
              <div className="flex items-center gap-1.5 border-b border-neutral-800/80 px-2.5 py-2">
                <Search
                  className="h-3 w-3 shrink-0 text-neutral-600"
                  aria-hidden
                />
                <input
                  ref={searchRef}
                  value={query}
                  onChange={(event) => setQuery(event.target.value)}
                  onKeyDown={onPanelKeyDown}
                  aria-label="Search models"
                  placeholder="Search models"
                  spellCheck={false}
                  autoCapitalize="none"
                  autoCorrect="off"
                  className="min-w-0 flex-1 rounded bg-transparent text-[11px] text-neutral-200 placeholder:text-neutral-600 focus-visible:outline-2 focus-visible:outline-emerald-400"
                />
              </div>

              <div
                ref={listRef}
                role="listbox"
                aria-label="Models"
                className="max-h-64 overflow-y-auto py-1"
              >
                {visible.length === 0 ? (
                  <p className="px-2.5 py-3 text-[11px] text-neutral-500">
                    No model matches “{query.trim()}”.
                  </p>
                ) : (
                  visible.map((choice, index) => {
                    const isCurrent = choice.value === pickerModel;
                    return (
                      <button
                        key={choice.value}
                        type="button"
                        role="option"
                        aria-selected={isCurrent}
                        data-index={index}
                        onMouseEnter={() => setActive(index)}
                        onClick={() => pick(choice.value)}
                        className={cn(
                          "flex w-full cursor-pointer items-center gap-2 px-2.5 py-1.5 text-left",
                          index === active && "bg-neutral-800/70",
                        )}
                      >
                        <span className="min-w-0 flex-1">
                          <span
                            className={cn(
                              "block truncate text-xs",
                              isCurrent
                                ? "font-medium text-emerald-200"
                                : "text-neutral-200",
                            )}
                          >
                            {choice.name}
                          </span>
                          {choice.description ? (
                            <span className="block truncate text-[10px] text-neutral-500">
                              {choice.description}
                            </span>
                          ) : null}
                        </span>
                        {isCurrent ? (
                          <Check
                            className="h-3.5 w-3.5 shrink-0 text-emerald-400"
                            aria-hidden
                          />
                        ) : null}
                      </button>
                    );
                  })
                )}
              </div>
            </>
          ) : null}

          {reasoningAvailable ? (
            <div className="border-t border-neutral-800/80 px-2.5 py-2">
              <p className="mb-1.5 text-[10px] font-semibold tracking-wide text-neutral-500 uppercase">
                Reasoning
              </p>
              <div
                role="radiogroup"
                aria-label="Reasoning effort"
                className="flex gap-1"
              >
                {efforts.map((value) => {
                  const isCurrent = value === currentEffort;
                  return (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={isCurrent}
                      onClick={() => onChange(effortId, value)}
                      className={cn(
                        "flex-1 cursor-pointer rounded-md border px-1.5 py-1 text-[10px] capitalize",
                        isCurrent
                          ? "border-emerald-500/50 bg-emerald-500/15 text-emerald-200"
                          : "border-neutral-800 text-neutral-400 hover:border-neutral-700 hover:text-neutral-200",
                      )}
                    >
                      {EFFORT_LABELS[value] ?? value}
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null}

          {!reasoningAvailable && modelOption && catalog.length > 0 ? (
            <p className="border-t border-neutral-800/80 px-2.5 py-2 text-[10px] text-neutral-500">
              This model ships with a fixed reasoning level.
            </p>
          ) : null}

          <p className="border-t border-neutral-800/80 px-2.5 py-1.5 text-[10px] text-neutral-600">
            Applies from the next turn · ↑↓ then Enter
          </p>
        </div>
      ) : null}
    </div>
  );
}
