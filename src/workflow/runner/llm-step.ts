import type { LLMNode } from "../core/types.ts";
import { registeredProvider, providerKey } from "./provider-registry.ts";

export interface LLMStepResult {
  text: string;
  data?: unknown;
  model: string;
  provider: string;
}
export async function executeLLMStep(
  node: LLMNode,
  renderedPrompt: string,
  renderedSystemPrompt?: string,
): Promise<LLMStepResult> {
  const provider = registeredProvider(node.provider);
  if (!provider) throw new Error("Configure an LLM provider in Settings first");
  const model = node.model || provider.default_model;
  const metadata = provider.models.find((m) => m.id === model);
  if (!metadata)
    throw new Error(`Unknown model ${model}; sync provider catalog`);
  const key = providerKey(provider);
  const messages = [
    ...(renderedSystemPrompt
      ? [{ role: "system", content: renderedSystemPrompt }]
      : []),
    { role: "user", content: renderedPrompt },
  ];
  const response = await fetch(`${provider.base_url}/chat/completions`, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(120_000),
    headers: {
      "Content-Type": "application/json",
      "User-Agent": "ZeroCode/0.1",
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify({
      model,
      messages,
      max_tokens: Math.min(metadata.max_output_tokens || 4096, 8192),
      ...(node.temperature !== undefined
        ? { temperature: node.temperature }
        : {}),
      ...(node.output_format === "json"
        ? { response_format: { type: "json_object" } }
        : {}),
    }),
  });
  if (!response.ok)
    throw new Error(`LLM provider returned HTTP ${response.status}`);
  const body = (await response.json()) as {
    choices?: Array<{ finish_reason?: string; message?: { content?: string } }>;
  };
  const choice = body.choices?.[0];
  if (choice?.finish_reason === "length")
    throw new Error("LLM output was truncated");
  const text = choice?.message?.content;
  if (!text) throw new Error("LLM returned no text");
  return {
    text,
    ...(node.output_format === "json"
      ? { data: JSON.parse(text) as unknown }
      : {}),
    model,
    provider: provider.id,
  };
}
