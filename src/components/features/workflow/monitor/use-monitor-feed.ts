import { useEffect, useMemo, useRef, useState } from "react";
import {
  fetchMonitorSnapshot,
  openMonitorStream,
  type MonitorFilters,
  type MonitorSnapshot,
} from "#/workflow/client/api";

export interface MonitorFeed {
  snapshot: MonitorSnapshot | null;
  /** `live` while the SSE socket pushes, `reconnecting` when it dropped. */
  connection: "connecting" | "live" | "reconnecting" | "polling";
  error: string | null;
  /** Local clock, re-rendered every second so live durations keep ticking. */
  now: number;
  refresh: () => void;
}

/**
 * One subscription for the whole monitor page. The SSE stream carries a full
 * snapshot each tick, which keeps the table and the detail pane consistent
 * without per-row requests; if the socket cannot be opened (proxy, auth) we
 * fall back to polling so the page still works.
 */
export function useMonitorFeed(filters: MonitorFilters): MonitorFeed {
  const [snapshot, setSnapshot] = useState<MonitorSnapshot | null>(null);
  const [connection, setConnection] =
    useState<MonitorFeed["connection"]>("connecting");
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const [nonce, setNonce] = useState(0);
  const filtersKey = useMemo(
    () =>
      `${filters.workflowId ?? ""}|${filters.status ?? ""}|${filters.limit ?? ""}`,
    [filters.workflowId, filters.status, filters.limit],
  );

  // Tick the clock so "running for 12s" grows without waiting for a snapshot.
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    let disposed = false;
    let polling: number | undefined;
    setError(null);
    setConnection("connecting");

    const pull = () => {
      fetchMonitorSnapshot(filters)
        .then((data) => {
          if (disposed) return;
          setSnapshot(data);
          setConnection((current) =>
            current === "live" ? current : "polling",
          );
        })
        .catch((err: unknown) => {
          if (!disposed)
            setError(err instanceof Error ? err.message : String(err));
        });
    };

    const startPolling = () => {
      if (polling) return;
      pull();
      polling = window.setInterval(pull, 2000);
    };

    pull();
    let closeStream: (() => void) | undefined;
    try {
      closeStream = openMonitorStream(filters, {
        onSnapshot: (data) => {
          if (disposed) return;
          setSnapshot(data);
          setError(null);
          if (polling) {
            window.clearInterval(polling);
            polling = undefined;
          }
        },
        onStateChange: (state) => {
          if (disposed) return;
          setConnection(state);
          setSnapshot((current) => {
            if (!current) startPolling();
            return current;
          });
        },
      });
    } catch {
      startPolling();
    }

    return () => {
      disposed = true;
      closeStream?.();
      if (polling) window.clearInterval(polling);
    };
    // `filters` is represented by its serialised key.
  }, [filtersKey, nonce]);

  const refresh = () => setNonce((value) => value + 1);

  return { snapshot, connection, error, now, refresh };
}

/**
 * Keeps one run's live counters meaningful between snapshots: a step started
 * at `startedAt` has been running for `Date.now() - startedAt`, independent of
 * the tick that delivered it.
 */
export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => {
    timer.current = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => window.clearInterval(timer.current);
  }, [intervalMs]);
  return now;
}
