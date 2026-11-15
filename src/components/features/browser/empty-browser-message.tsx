import { IoIosGlobe } from "react-icons/io";

export function EmptyBrowserMessage() {
  return (
    <div className="flex h-full w-full flex-col items-center justify-center gap-4 p-10 text-center">
      <div className="shrink-0 text-neutral-500 [&_svg]:size-10" aria-hidden>
        <IoIosGlobe />
      </div>
      <p className="max-w-sm text-center text-sm font-normal leading-5 text-neutral-400">
        No page loaded
      </p>
    </div>
  );
}
