import { cn } from "#/utils/utils";

export interface LoadingSpinnerProps {
  className?: string;
}

export function LoadingSpinner({ className }: LoadingSpinnerProps) {
  return (
    <div
      className={cn(
        "animate-spin rounded-full border-2 border-transparent border-t-neutral-300",
        className,
      )}
      role="status"
      aria-label="Loading"
    />
  );
}
