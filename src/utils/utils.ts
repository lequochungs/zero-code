import { type ClassValue, clsx } from "clsx";
import { extendTailwindMerge } from "tailwind-merge";

const mergeTailwindClasses = extendTailwindMerge({
  extend: {
    theme: {
      spacing: ["code-inline-x", "code-inline-y", "code-block"],
      radius: ["pill", "composer", "file-action", "facet-control"],
      text: ["4xs", "xs-plus", "sm-plus", "title"],
    },
  },
});

export function cn(...inputs: ClassValue[]) {
  return mergeTailwindClasses(clsx(inputs));
}
