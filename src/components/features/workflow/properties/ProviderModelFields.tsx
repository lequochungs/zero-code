import { Link } from "react-router";
import { useId } from "react";
import { useProviders } from "#/api/providers";

export function ProviderModelFields({
  provider,
  model,
  onChange,
}: {
  provider?: string;
  model?: string;
  onChange: (fields: { provider?: string; model?: string }) => void;
}) {
  const id = useId();
  const { providers, default_provider, error } = useProviders();
  const selected = providers.find(
    (p) =>
      p.id ===
      (provider === "default" || !provider ? default_provider : provider),
  );
  const control =
    "min-h-10 w-full min-w-0 truncate rounded-lg border border-neutral-700 bg-neutral-950 px-2.5 text-xs text-neutral-200 focus-visible:outline-2 focus-visible:outline-emerald-400";
  const choices = providers.flatMap((p) => [
    {
      value: JSON.stringify([p.id, ""]),
      provider: p.id,
      model: undefined,
      label: `${p.name} · Default (${p.default_model})`,
    },
    ...p.models.map((m) => ({
      value: JSON.stringify([p.id, m.id]),
      provider: p.id,
      model: m.id,
      label: `${p.name} · ${m.name}`,
    })),
  ]);
  const value =
    !provider || provider === "default"
      ? model
        ? JSON.stringify(["default", model])
        : ""
      : JSON.stringify([provider, model ?? ""]);
  return (
    <div className="space-y-3">
      <label htmlFor={id} className="block space-y-1">
        <span className="text-neutral-400">Model</span>
        <select
          id={id}
          aria-describedby={`${id}-help`}
          className={control}
          value={value}
          onChange={(e) => {
            const choice = choices.find((c) => c.value === e.target.value);
            onChange({
              provider: choice?.provider ?? "default",
              model: choice?.model,
            });
          }}
        >
          <option value="">
            App default
            {selected ? ` · ${selected.name} · ${selected.default_model}` : ""}
          </option>
          {value && !choices.some((c) => c.value === value) && (
            <option value={value}>
              {selected?.name ?? provider ?? "App default"} ·{" "}
              {model ?? "Default"}
              {!selected ? " (unavailable)" : ""}
            </option>
          )}
          {choices.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      <p
        id={`${id}-help`}
        className="text-[11px] leading-relaxed text-neutral-500"
      >
        Provider and model are shown together. The selected engine above uses
        this app-managed model connection.
      </p>
      {error && (
        <p role="status" className="text-rose-300">
          {error}
        </p>
      )}
      <Link
        to="/settings/providers"
        className="text-xs text-emerald-400 underline"
      >
        Manage providers and model catalogs
      </Link>
    </div>
  );
}
