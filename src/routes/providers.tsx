import { useState } from "react";
import { Link } from "react-router";
import {
  providerRequest,
  useProviders,
  type LLMProvider,
} from "#/api/providers";

const blank = {
  id: "",
  name: "",
  base_url: "https://llm.boltpixel.com/v1",
  catalog_url: "",
  env_key: "",
  default_model: "gpt-6.1-terra",
  api_key: "",
};
const control =
  "min-h-12 w-full rounded-lg border border-neutral-700 bg-neutral-950 px-3 text-sm text-neutral-100 focus-visible:outline-2 focus-visible:outline-emerald-400";
const button =
  "min-h-12 rounded-lg border border-neutral-700 px-4 text-sm text-neutral-200 hover:bg-neutral-800 focus-visible:outline-2 focus-visible:outline-emerald-400 disabled:opacity-40";
export default function ProvidersPage() {
  const { providers, default_provider, error, setData } = useProviders();
  const [form, setForm] = useState(blank);
  const [makeDefault, setMakeDefault] = useState(true);
  const [clearKey, setClearKey] = useState(false);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [failed, setFailed] = useState(false);
  async function perform(action: () => Promise<void>) {
    setBusy(true);
    setStatus("");
    setFailed(false);
    try {
      await action();
    } catch (e) {
      setFailed(true);
      setStatus(e instanceof Error ? e.message : "Request failed");
    } finally {
      setBusy(false);
    }
  }
  function edit(p: LLMProvider) {
    setForm({
      id: p.id,
      name: p.name,
      base_url: p.base_url,
      catalog_url: p.catalog_url ?? "",
      env_key: p.env_key,
      default_model: p.default_model,
      api_key: "",
    });
    setClearKey(false);
    setMakeDefault(p.id === default_provider);
    setStatus("");
  }
  return (
    <main className="flex-1 overflow-y-auto bg-neutral-950 p-4 text-neutral-200 sm:p-8">
      <div className="mx-auto max-w-4xl space-y-6">
        <header>
          <h1 className="text-2xl font-semibold">LLM providers</h1>
          <p className="mt-2 text-sm text-neutral-400">
            Configure credentials and models once for Codex, AGY and workflow
            LLM nodes. Changes apply to new agent sessions.
          </p>
        </header>
        <div
          role="status"
          aria-live="polite"
          className={
            failed || error
              ? "text-sm text-rose-300"
              : "text-sm text-emerald-300"
          }
        >
          {status || error}
        </div>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            disabled={busy}
            className={button}
            onClick={() =>
              void perform(async () => {
                setData(await providerRequest("/import-codex", {}));
                setStatus(
                  "Imported local Codex provider and synced its models.",
                );
              })
            }
          >
            Import from local Codex
          </button>
          <button
            type="button"
            className={button}
            disabled={busy}
            onClick={() => {
              setForm(blank);
              setClearKey(false);
              setMakeDefault(providers.length === 0);
            }}
          >
            Add provider
          </button>
        </div>
        <p className="text-xs text-neutral-500">
          Import reads the backend host’s Codex config and reuses its
          environment key reference. API keys stay on the backend.
        </p>
        {providers.map((p) => (
          <section
            key={p.id}
            className="rounded-xl border border-neutral-800 bg-neutral-900/40 p-4"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-medium">
                  {p.name}{" "}
                  {p.id === default_provider && (
                    <span className="ml-2 text-xs text-emerald-400">
                      Default
                    </span>
                  )}
                </h2>
                <p className="break-all text-xs text-neutral-400">
                  {p.base_url}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() => edit(p)}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className={button}
                  disabled={busy}
                  onClick={() =>
                    void perform(async () => {
                      setData(await providerRequest(`/${p.id}/sync`, {}));
                      setStatus(`Synced ${p.name} models.`);
                    })
                  }
                >
                  Sync models
                </button>
                {p.id !== default_provider && (
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() =>
                      void perform(async () => {
                        setData(
                          await providerRequest(
                            `/${p.id}`,
                            undefined,
                            "DELETE",
                          ),
                        );
                        setStatus(`Removed ${p.name}.`);
                      })
                    }
                  >
                    Remove
                  </button>
                )}
              </div>
            </div>
            <p className="mt-3 text-xs text-neutral-400">
              Default model: {p.default_model} ·{" "}
              {p.has_api_key
                ? "Credential available"
                : "No credential configured"}{" "}
              · {p.models.length} models
            </p>
            {p.models.length > 0 && (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <caption className="sr-only">
                    {p.name} model capabilities
                  </caption>
                  <thead className="text-neutral-500">
                    <tr>
                      <th scope="col" className="pb-2">
                        Model
                      </th>
                      <th scope="col">Context</th>
                      <th scope="col">Max output</th>
                      <th scope="col">AGY</th>
                    </tr>
                  </thead>
                  <tbody>
                    {p.models.map((m) => (
                      <tr key={m.id} className="border-t border-neutral-800">
                        <th scope="row" className="py-2 pr-4 font-normal">
                          {m.name}
                          <span className="block text-neutral-500">{m.id}</span>
                        </th>
                        <td>
                          {m.context_window?.toLocaleString() ?? "Unknown"}
                        </td>
                        <td>
                          {m.max_output_tokens?.toLocaleString() ?? "Unknown"}
                        </td>
                        <td>
                          {m.context_window && m.max_output_tokens
                            ? "Ready"
                            : "Needs token limits"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        ))}
        <form
          method="post"
          onSubmit={(event) => {
            event.preventDefault();
            void perform(async () => {
              const saved = await providerRequest("", {
                ...form,
                catalog_url: form.catalog_url || null,
                make_default: makeDefault,
                clear_api_key: clearKey,
              });
              setData(saved);
              setClearKey(false);
              setStatus("Provider saved; syncing models…");
              setForm((current) => ({ ...current, api_key: "" }));
              const p = form.id
                ? saved.providers.find((p) => p.id === form.id)
                : saved.providers.find(
                    (p) => p.base_url === form.base_url && p.name === form.name,
                  );
              if (p) {
                setForm((current) => ({ ...current, id: p.id }));
                setData(await providerRequest(`/${p.id}/sync`, {}));
              }
              setStatus("Provider saved and models synced.");
            });
          }}
          className="space-y-4 rounded-xl border border-neutral-800 p-5"
        >
          <h2 className="font-semibold">
            {form.id ? "Edit provider" : "Add provider"}
          </h2>
          {(
            [
              {
                key: "name",
                label: "Name",
                type: "text",
                required: true,
                placeholder: "BoltPixel",
              },
              {
                key: "base_url",
                label: "API base URL (including /v1)",
                type: "url",
                required: true,
              },
              {
                key: "catalog_url",
                label: "Catalog URL (optional; auto-detect by default)",
                type: "url",
              },
              {
                key: "default_model",
                label: "Default model ID",
                type: "text",
                required: true,
              },
              {
                key: "env_key",
                label: "API key environment variable (optional)",
                type: "text",
                placeholder: "PAWS_API_KEY",
              },
              {
                key: "api_key",
                label: form.id
                  ? "Replace API key (leave blank to keep)"
                  : "API key (optional if using an environment variable)",
                type: "password",
              },
            ] as const
          ).map((field) => (
            <div key={field.key}>
              <label
                htmlFor={`provider-${field.key}`}
                className="mb-2 block text-sm text-neutral-400"
              >
                {field.label}
              </label>
              <input
                id={`provider-${field.key}`}
                name={field.key}
                type={field.type}
                required={"required" in field && field.required}
                placeholder={
                  "placeholder" in field ? field.placeholder : undefined
                }
                value={form[field.key]}
                disabled={busy}
                autoComplete={
                  field.type === "password" ? "new-password" : "off"
                }
                autoCapitalize="none"
                spellCheck={false}
                className={control}
                onChange={(event) => {
                  setForm({ ...form, [field.key]: event.target.value });
                  setStatus("");
                }}
              />
            </div>
          ))}
          {form.id && (
            <label className="flex min-h-12 items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={clearKey}
                disabled={busy}
                onChange={(e) => setClearKey(e.target.checked)}
              />
              Clear saved API key (use the environment variable or no
              authentication)
            </label>
          )}
          <label className="flex min-h-12 items-center gap-3 text-sm">
            <input
              type="checkbox"
              checked={makeDefault}
              disabled={busy}
              onChange={(e) => setMakeDefault(e.target.checked)}
            />
            Use as the default LLM provider
          </label>
          <p className="text-xs text-neutral-500">
            AGY requires context and output limits in the catalog. Its runtime
            output budget is capped at a quarter of the context window to leave
            room for input.
          </p>
          <button
            type="submit"
            disabled={busy}
            className={`${button} bg-emerald-500/15 text-emerald-300`}
          >
            {busy ? "Working…" : "Save and sync models"}
          </button>
          <Link to="/chat" className="ml-4 text-sm text-neutral-400 underline">
            Back to chat
          </Link>
        </form>
      </div>
    </main>
  );
}
