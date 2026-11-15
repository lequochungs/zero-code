import { Link } from "react-router";
import { AlertCircle } from "lucide-react";

export default function NotFoundRoute() {
  return (
    <div
      data-testid="not-found-screen"
      className="flex h-full flex-col items-center justify-center px-6 py-20 text-center"
    >
      <AlertCircle className="size-12 text-neutral-600" aria-hidden />
      <h1 className="mt-4 text-sm font-medium text-neutral-100">
        Page not found
      </h1>
      <p className="mt-2 text-sm text-neutral-400">
        The page you are looking for does not exist.
      </p>
      <Link
        to="/workflows"
        className="mt-6 rounded-md border border-neutral-700 px-3 py-1.5 text-sm text-neutral-200 hover:bg-neutral-800"
      >
        Back to workflows
      </Link>
    </div>
  );
}
