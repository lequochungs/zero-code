import { Check, Copy } from "lucide-react";

interface CopyToClipboardButtonProps {
  isHidden: boolean;
  isDisabled: boolean;
  onClick: () => void;
  mode: "copy" | "copied";
}

export function CopyToClipboardButton({
  isHidden,
  isDisabled,
  onClick,
  mode,
}: CopyToClipboardButtonProps) {
  return (
    <button
      hidden={isHidden}
      disabled={isDisabled}
      data-testid="copy-to-clipboard"
      type="button"
      onClick={onClick}
      aria-label={mode === "copy" ? "Copy" : "Copied"}
      className="button-base p-1 cursor-pointer"
    >
      {mode === "copy" && <Copy width={15} height={15} />}
      {mode === "copied" && <Check width={15} height={15} />}
    </button>
  );
}
