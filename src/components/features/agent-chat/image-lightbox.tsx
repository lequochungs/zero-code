import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import { cn } from "#/utils/utils";

interface ImageLightboxProps {
  src: string;
  alt: string;
  width: number;
  height: number;
  buttonClassName?: string;
  imageClassName?: string;
}

/**
 * A thumbnail button backed by the native modal dialog. The dialog supplies
 * focus containment, Esc/back dismissal and focus restoration; closedby adds
 * light dismiss where supported, with a pointer-position fallback elsewhere.
 */
export function ImageLightbox({
  src,
  alt,
  width,
  height,
  buttonClassName,
  imageClassName,
}: ImageLightboxProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    dialog.setAttribute("closedby", "any");

    if ("closedBy" in HTMLDialogElement.prototype) return;

    let pressedOutside = false;
    const outside = (event: PointerEvent) => {
      const rect = dialog.getBoundingClientRect();
      return (
        event.clientX < rect.left ||
        event.clientX > rect.right ||
        event.clientY < rect.top ||
        event.clientY > rect.bottom
      );
    };
    const pointerDown = (event: PointerEvent) => {
      pressedOutside = outside(event);
    };
    const pointerUp = (event: PointerEvent) => {
      if (pressedOutside && outside(event)) dialog.close();
      pressedOutside = false;
    };

    dialog.addEventListener("pointerdown", pointerDown);
    dialog.addEventListener("pointerup", pointerUp);
    return () => {
      dialog.removeEventListener("pointerdown", pointerDown);
      dialog.removeEventListener("pointerup", pointerUp);
    };
  }, []);

  return (
    <>
      <button
        type="button"
        onClick={() => {
          const dialog = dialogRef.current;
          if (dialog && !dialog.open) dialog.showModal();
        }}
        aria-label={`View ${alt} larger`}
        title={`View ${alt} larger`}
        className={cn(
          "cursor-zoom-in overflow-hidden focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300",
          buttonClassName,
        )}
      >
        <img
          src={src}
          alt=""
          width={width}
          height={height}
          className={imageClassName}
        />
      </button>

      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        className="m-auto w-auto max-w-[calc(100vw-2rem)] border-0 bg-transparent p-0 text-neutral-100 backdrop:bg-black/85 backdrop:backdrop-blur-sm [&:modal]:overscroll-contain"
      >
        <div className="overflow-hidden rounded-2xl border border-neutral-700 bg-neutral-950 shadow-2xl">
          <header className="flex h-11 items-center gap-3 border-b border-neutral-800 px-3">
            <h2
              id={titleId}
              className="min-w-0 flex-1 truncate text-xs font-medium text-neutral-200"
            >
              {alt}
            </h2>
            <button
              type="button"
              onClick={() => dialogRef.current?.close()}
              aria-label="Close image preview"
              title="Close image preview"
              className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
            >
              <X className="h-4 w-4" aria-hidden />
            </button>
          </header>
          <div className="flex max-h-[calc(100vh-5rem)] max-w-[calc(100vw-2rem)] items-center justify-center overflow-auto bg-black/45 p-2">
            <img
              src={src}
              alt={alt}
              width={1600}
              height={1200}
              className="block h-auto max-h-[calc(100vh-7rem)] max-w-[calc(100vw-3rem)] object-contain"
            />
          </div>
        </div>
      </dialog>
    </>
  );
}
