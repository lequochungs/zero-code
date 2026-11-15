import React, { useEffect, useState } from "react";
import { Link } from "react-router";
import {
  Check,
  X,
  Clock,
  ShieldAlert,
  ArrowLeft,
  Inbox,
  MessageSquare,
} from "lucide-react";
import {
  fetchPendingGates,
  resolveGate,
  type GateItem,
} from "../workflow/client/api";

export default function InboxPage() {
  const [gates, setGates] = useState<GateItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const [comments, setComments] = useState<Record<string, string>>({});

  const load = () => {
    setLoading(true);
    fetchPendingGates()
      .then(setGates)
      .catch(console.error)
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    load();
  }, []);

  const handleResolve = async (gateId: string, approved: boolean) => {
    try {
      setResolvingId(gateId);
      const comment = comments[gateId];
      await resolveGate(gateId, approved, comment);
      load();
    } catch (err: unknown) {
      alert(err instanceof Error ? err.message : String(err));
    } finally {
      setResolvingId(null);
    }
  };

  return (
    <div className="flex h-full w-full flex-col bg-neutral-950 text-neutral-100 p-4 overflow-y-auto sm:p-6 md:p-8">
      {/* Header */}
      <div className="flex items-center justify-between pb-6 border-b border-neutral-800">
        <div>
          <div className="flex items-center gap-3">
            <Link
              to="/workflows"
              className="text-xs text-neutral-400 hover:text-neutral-200"
            >
              <ArrowLeft className="h-4 w-4" />
            </Link>
            <h1 className="text-xl font-bold tracking-tight text-white sm:text-2xl">
              Inbox (Approvals)
            </h1>
          </div>
          <p className="ml-7 mt-1 text-xs text-neutral-400 sm:text-sm">
            Human-in-the-loop gates waiting for your review and approval
          </p>
        </div>
      </div>

      {/* Content */}
      <div className="pt-6 max-w-4xl">
        {loading ? (
          <div className="py-24 text-center text-sm text-neutral-500">
            Loading pending gates...
          </div>
        ) : gates.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-24 rounded-2xl border border-dashed border-neutral-800">
            <Inbox className="h-10 w-10 text-neutral-600 mb-3" />
            <h3 className="text-base font-semibold text-neutral-300">
              All clear! No gates waiting
            </h3>
            <p className="text-xs text-neutral-500 mt-1 text-center max-w-sm">
              When an agent or automated workflow reaches an approval gate, it
              will appear here for your confirmation.
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {gates.map((g) => (
              <div
                key={g.id}
                className="rounded-2xl border border-pink-500/30 bg-neutral-900/80 p-4 shadow-xl sm:p-6"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="flex h-6 w-6 items-center justify-center rounded-lg bg-pink-500/20 text-pink-400">
                      <ShieldAlert className="h-4 w-4" />
                    </span>
                    <span className="font-mono text-xs font-semibold text-pink-400">
                      Gate Node: {g.node_id}
                    </span>
                  </div>
                  <span className="rounded bg-neutral-800 px-2 py-0.5 font-mono text-[11px] text-neutral-400">
                    Run ID: {g.run_id}
                  </span>
                </div>

                <div className="mt-4 text-base font-medium text-neutral-100">
                  {g.prompt || "Approval required to proceed"}
                </div>

                {g.respond_by && (
                  <div className="mt-2 flex items-center gap-1.5 text-xs text-amber-400">
                    <Clock className="h-3.5 w-3.5" />
                    <span>
                      Expires: {new Date(g.respond_by).toLocaleString()}
                    </span>
                  </div>
                )}

                {/* Comment box */}
                <div className="mt-4">
                  <div className="flex items-center gap-1.5 text-[11px] text-neutral-400 mb-1">
                    <MessageSquare className="h-3 w-3" />
                    <span>Feedback / Comment (optional)</span>
                  </div>
                  <input
                    type="text"
                    value={comments[g.id] || ""}
                    onChange={(e) =>
                      setComments({ ...comments, [g.id]: e.target.value })
                    }
                    placeholder="e.g. Looks good, approved for deployment"
                    className="w-full rounded-xl border border-neutral-800 bg-neutral-950 px-3 py-2 text-xs text-neutral-200 focus:border-sky-500 focus:outline-none"
                  />
                </div>

                {/* Actions */}
                <div className="mt-5 flex items-center justify-end gap-3 border-t border-neutral-800/80 pt-4">
                  <button
                    type="button"
                    disabled={resolvingId !== null}
                    onClick={() => handleResolve(g.id, false)}
                    className="flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-4 py-2 text-xs font-medium text-rose-400 hover:bg-rose-500/20 disabled:opacity-50"
                  >
                    <X className="h-4 w-4" />
                    <span>Reject</span>
                  </button>
                  <button
                    type="button"
                    disabled={resolvingId !== null}
                    onClick={() => handleResolve(g.id, true)}
                    className="flex items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2 text-xs font-semibold text-white shadow-md hover:bg-emerald-500 disabled:opacity-50"
                  >
                    <Check className="h-4 w-4" />
                    <span>Approve</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
