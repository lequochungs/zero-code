/** Server-side access to the same app-owned registry used by the Rust backend. */
import {
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  renameSync,
} from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import * as toml from "smol-toml";

interface Model {
  id: string;
  name: string;
  context_window: number | null;
  max_output_tokens: number | null;
  reasoning_levels: string[];
  supports_images: boolean;
}
export interface RegisteredProvider {
  id: string;
  name: string;
  base_url: string;
  api_key: string;
  env_key: string;
  default_model: string;
  models: Model[];
  catalog: { models?: unknown[] } | null;
}
export function providerDataDir() {
  return path.resolve(process.env.ZC_DATA_DIR || ".zero-code");
}
export function registeredProvider(id?: string): RegisteredProvider | null {
  if (id === "native") return null;
  const file = path.join(providerDataDir(), "providers.json");
  if (!existsSync(file)) {
    if (id && id !== "default") throw new Error(`Unknown LLM provider: ${id}`);
    return null;
  }
  const registry = JSON.parse(readFileSync(file, "utf8")) as {
    default_provider: string | null;
    providers: RegisteredProvider[];
  };
  const selected = id && id !== "default" ? id : registry.default_provider;
  if (!selected) return null;
  const provider = registry.providers.find((p) => p.id === selected);
  if (!provider) throw new Error(`Unknown LLM provider: ${selected}`);
  return provider;
}
export function providerKey(provider: RegisteredProvider) {
  if (provider.api_key) return provider.api_key;
  if (!provider.env_key) return "";
  const value = process.env[provider.env_key];
  if (!value)
    throw new Error(`Missing environment variable ${provider.env_key}`);
  return value;
}
function privateWrite(file: string, content: string) {
  mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, content, { mode: 0o600, flag: "wx" });
  renameSync(temp, file);
}
export function providerEngineEnv(
  engine: string,
  id?: string,
  model?: string,
): Record<string, string> {
  const provider = registeredProvider(id);
  if (!provider) return {};
  if (!/^[a-zA-Z0-9_-]+$/.test(provider.id))
    throw new Error("Invalid provider ID");
  const selected = model || provider.default_model;
  // AGY serves every Gemini Flash level from one `gemini-3.8-flash` model and
  // takes the level from `thought_level`; the catalogue names it in the id.
  const alias = engine === "agy" && selected === "gemini-3.8-flash";
  const concrete = alias
    ? provider.models.find((m) => m.id.startsWith("gemini-3.8-flash"))
    : undefined;
  if (!alias && !provider.models.some((m) => m.id === selected))
    throw new Error(`Model ${selected} is absent from provider catalog`);
  // A tier must name a concrete catalogue entry, never the folded alias.
  const selectedModel = concrete?.id ?? selected;
  const key = providerKey(provider);
  const dir = path.join(providerDataDir(), "provider-runtime", provider.id);
  if (engine === "agy") {
    const models = provider.models.map((m) => {
      if (!m.context_window || !m.max_output_tokens)
        throw new Error(
          `${m.id} needs context and output token limits for AGY`,
        );
      return {
        modelId: m.id,
        displayName: m.name,
        maxTokens: m.context_window,
        maxOutputTokens: Math.min(
          m.max_output_tokens,
          Math.floor(m.context_window / 4),
        ),
        supportsThinking: m.reasoning_levels.length > 0,
        supportsImages: m.supports_images,
      };
    });
    // The adapter resolves `gemini-3.8-flash` itself, but it needs the token
    // limits it is not allowed to guess.
    if (concrete) {
      const context = concrete.context_window ?? 1048576;
      const output = concrete.max_output_tokens ?? 65536;
      models.push({
        modelId: "gemini-3.8-flash",
        displayName: "Gemini 3.8 Flash",
        maxTokens: context,
        maxOutputTokens: Math.min(output, Math.floor(context / 4)),
        supportsThinking: true,
        supportsImages: concrete.supports_images,
      });
    }
    const file = path.join(dir, "admin_settings.json");
    privateWrite(file, JSON.stringify({ models: { list: models } }));

    const gatewayModels = provider.models.map((m) => m.id);
    if (alias) gatewayModels.push("gemini-3.8-flash");

    return {
      ANTIGRAVITY_ADMIN_SETTINGS_PATH: file,
      AGY_LLM_GATEWAY_URL: provider.base_url.replace(/\/v1\/?$/, ""),
      AGY_LLM_GATEWAY_WIRE_PROTOCOL: "openai",
      AGY_LLM_GATEWAY_API_KEY: key,
      AGY_LLM_GATEWAY_MODELS: gatewayModels.join(","),
      AGY_LLM_GATEWAY_TIER_PRO: selectedModel,
      AGY_LLM_GATEWAY_TIER_FLASH: selectedModel,
      AGY_LLM_GATEWAY_TIER_FLASH_LITE: selectedModel,
    };
  }
  const home = path.join(dir, "codex");
  const catalog = path.join(home, "models.json");
  if (provider.catalog?.models)
    privateWrite(catalog, JSON.stringify(provider.catalog));
  const config = {
    web_search: "disabled",
    model: selected,
    model_provider: "zero_code",
    ...(provider.catalog?.models ? { model_catalog_json: catalog } : {}),
    model_providers: {
      zero_code: {
        name: provider.name,
        base_url: provider.base_url,
        ...(key ? { env_key: "ZC_PROVIDER_API_KEY" } : {}),
        wire_api: "responses",
        requires_openai_auth: false,
      },
    },
  };
  // CODEX_CONFIG is a supported codex-acp override. Write TOML too so model/list sees it at startup.
  const { stringify } = toml;
  privateWrite(
    path.join(home, "config.toml"),
    stringify({ ...config, model: provider.default_model }),
  );
  return {
    CODEX_HOME: home,
    ZC_PROVIDER_API_KEY: key,
    CODEX_CONFIG: JSON.stringify(config),
    MODEL_PROVIDER: "zero_code",
  };
}
