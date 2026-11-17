import { useEffect, useState } from "react";

export interface ProviderModel {
  id: string;
  name: string;
  context_window: number | null;
  max_output_tokens: number | null;
  reasoning_levels: string[];
  supports_images: boolean;
}
export interface LLMProvider {
  id: string;
  name: string;
  base_url: string;
  catalog_url: string | null;
  env_key: string;
  has_api_key: boolean;
  default_model: string;
  models: ProviderModel[];
}
export interface ProviderList {
  default_provider: string | null;
  providers: LLMProvider[];
}
export async function providerRequest(
  path = "",
  body?: unknown,
  method = "POST",
): Promise<ProviderList> {
  const response = await fetch(
    `/api/providers${path}`,
    body === undefined && method !== "DELETE"
      ? {}
      : {
          method,
          headers: { "Content-Type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        },
  );
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Provider request failed");
  return result as ProviderList;
}
export function useProviders() {
  const [data, setData] = useState<ProviderList>({
    default_provider: null,
    providers: [],
  });
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    void providerRequest()
      .then((value) => {
        if (active) setData(value);
      })
      .catch((e: unknown) => {
        if (active)
          setError(e instanceof Error ? e.message : "Cannot load providers");
      });
    return () => {
      active = false;
    };
  }, []);
  return { ...data, error, setData };
}
