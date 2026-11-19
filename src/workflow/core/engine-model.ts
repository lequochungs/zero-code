/**
 * The app catalogue and the ACP engines name models differently.
 *
 * AGY exposes one `gemini-3.8-flash` model and takes the reasoning level from
 * its `thought_level` option, while the app catalogue lists each level as its
 * own model id. Codex takes the ids verbatim, so only AGY folds them.
 */
const AGY_LEVELS: Record<string, string> = {
  "gemini-3.8-flash-medium": "medium",
  "gemini-3.8-flash-high": "high",
};

export const AGY_GEMINI_FLASH = "gemini-3.8-flash";

export interface EngineModel {
  /** The id the engine accepts. */
  model: string;
  /** A reasoning level AGY needs separately; absent for other engines. */
  level?: string;
}

/** Fold one catalogue id into what the selected engine accepts. */
export function engineModel(engine: string, model: string): EngineModel {
  if (engine !== "agy") return { model };
  const level = AGY_LEVELS[model];
  return level ? { model: AGY_GEMINI_FLASH, level } : { model };
}

/**
 * The picker entry for a catalogue model: the level variants collapse into the
 * single model AGY advertises, keeping the first one's description.
 */
export function isAgyGeminiVariant(model: string): boolean {
  return model in AGY_LEVELS;
}
