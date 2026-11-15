import type { ReactNode } from "react";
import { cn } from "#/utils/utils";

export interface SegmentedToggleOption<T extends string> {
  value: T;
  label: string;
  icon?: ReactNode;
}

interface SegmentedToggleProps<T extends string> {
  options: SegmentedToggleOption<T>[];
  value: T;
  onChange: (value: T) => void;
  ariaLabel: string;
}

/** Two-or-three way switch used for the Rich / Source preview modes. */
export function SegmentedToggle<T extends string>({
  options,
  value,
  onChange,
  ariaLabel,
}: SegmentedToggleProps<T>) {
  return (
    <div
      role="tablist"
      aria-label={ariaLabel}
      className="flex items-center gap-0.5 rounded-md border border-neutral-800 bg-neutral-900 p-0.5"
    >
      {options.map((option) => (
        <button
          key={option.value}
          type="button"
          role="tab"
          aria-selected={value === option.value}
          onClick={() => onChange(option.value)}
          className={cn(
            "flex cursor-pointer items-center gap-1 rounded px-1.5 py-0.5 text-[10px] transition-colors",
            value === option.value
              ? "bg-neutral-800 text-neutral-100"
              : "text-neutral-500 hover:text-neutral-200",
          )}
        >
          {option.icon}
          {option.label}
        </button>
      ))}
    </div>
  );
}
