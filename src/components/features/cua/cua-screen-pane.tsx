import React, { useCallback, useEffect, useState } from "react";
import {
  Camera,
  Download,
  ExternalLink,
  Monitor,
  Play,
  RefreshCw,
  RotateCcw,
  Square,
} from "lucide-react";
import { toast } from "react-hot-toast";
import { fetchCuaFrame, fetchCuaStatus, runCuaAction } from "#/api/cua";
import type {
  CuaContainerStatus,
  CuaDesktop,
  CuaLifecycleAction,
} from "#/workflow/core/cua-protocol";
import { cn } from "#/utils/utils";

const CuaVncViewer = React.lazy(() => import("./cua-vnc-viewer"));

export interface CuaScreenPaneProps {
  workspacePath?: string;
  className?: string;
}

type ViewMode = "vnc" | "frame";

export function CuaScreenPane({
  workspacePath,
  className,
}: CuaScreenPaneProps) {
  const [desktop, setDesktop] = useState<CuaDesktop>("primary");
  return (
    <CuaDesktopPane
      key={desktop}
      desktop={desktop}
      onDesktopChange={setDesktop}
      workspacePath={workspacePath}
      className={className}
    />
  );
}

function CuaDesktopPane({
  workspacePath,
  className,
  desktop,
  onDesktopChange,
}: CuaScreenPaneProps & {
  desktop: CuaDesktop;
  onDesktopChange: (desktop: CuaDesktop) => void;
}) {
  const desktopSelectorId = React.useId();
  const [status, setStatus] = useState<CuaContainerStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<CuaLifecycleAction | null>(null);
  const [viewMode, setViewMode] = useState<ViewMode>("vnc");
  const [frameDataUrl, setFrameDataUrl] = useState<string | null>(null);
  const [frameCapturedAt, setFrameCapturedAt] = useState<string | null>(null);
  const [autoStream, setAutoStream] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(
    async (probe = true) => {
      try {
        setError(null);
        const res = await fetchCuaStatus(probe, desktop);
        setStatus(res.status);
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [desktop],
  );

  const refreshFrame = useCallback(async () => {
    try {
      const frame = await fetchCuaFrame(desktop);
      setFrameDataUrl(`data:image/${frame.format};base64,${frame.png}`);
      setFrameCapturedAt(frame.capturedAt);
    } catch {
      // Ignore transient frame poll errors while desktop is booting
    }
  }, [desktop]);

  useEffect(() => {
    void loadStatus(true);
  }, [loadStatus]);

  useEffect(() => {
    if (!status || status.container !== "running") return undefined;
    if (viewMode === "frame" && autoStream) {
      void refreshFrame();
      const timer = setInterval(() => {
        void refreshFrame();
      }, 2500);
      return () => clearInterval(timer);
    }
    return undefined;
  }, [autoStream, refreshFrame, status, viewMode]);

  const handleAction = async (action: CuaLifecycleAction) => {
    setBusyAction(action);
    setError(null);
    try {
      const res = await runCuaAction(
        action,
        desktop === "primary" ? workspacePath : undefined,
        desktop,
      );
      setStatus(res.status);
      if (action === "pull") {
        toast.success("TryCua desktop image prepared");
      } else if (action === "run" || action === "start") {
        toast.success("TryCua Desktop VM started");
        void refreshFrame();
      } else if (action === "stop") {
        toast.success("TryCua Desktop VM stopped");
        setFrameDataUrl(null);
      } else if (action === "remove") {
        toast.success("TryCua Desktop VM removed");
        setFrameDataUrl(null);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      setError(msg);
      toast.error(msg);
    } finally {
      setBusyAction(null);
    }
  };

  const isRunning = status?.container === "running";
  const hasImage = status?.image === true;

  return (
    <div
      className={cn(
        "flex min-h-0 flex-1 flex-col bg-neutral-950 text-neutral-200",
        className,
      )}
    >
      {/* Top Control Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-neutral-800 px-3 py-2 text-xs">
        <div className="flex items-center gap-2">
          <Monitor className="h-3.5 w-3.5 text-emerald-400" aria-hidden />
          <label
            htmlFor={desktopSelectorId}
            className="font-medium text-neutral-100"
          >
            TryCua desktop
          </label>
          <select
            id={desktopSelectorId}
            value={desktop}
            disabled={busyAction !== null}
            onChange={(event) =>
              onDesktopChange(
                event.target.value === "secondary" ? "secondary" : "primary",
              )
            }
            className="rounded border border-neutral-600 bg-neutral-900 px-2 py-1 text-neutral-100"
          >
            <option value="primary">Desktop 1</option>
            <option value="secondary">Desktop 2</option>
          </select>
          <span
            className={cn(
              "rounded-full px-2 py-0.5 font-mono text-[10px]",
              status?.ready
                ? "bg-emerald-500/15 text-emerald-300"
                : isRunning
                  ? "bg-amber-500/15 text-amber-300"
                  : "bg-neutral-800 text-neutral-400",
            )}
          >
            {status?.ready
              ? "Ready (MCP active)"
              : isRunning
                ? "Booting :1"
                : (status?.container ?? "offline")}
          </span>
        </div>

        <div className="flex items-center gap-1.5">
          {isRunning && (
            <div className="flex items-center rounded border border-neutral-800 bg-neutral-900 p-0.5 text-[10px]">
              <button
                type="button"
                onClick={() => setViewMode("vnc")}
                className={cn(
                  "cursor-pointer rounded px-2 py-0.5",
                  viewMode === "vnc"
                    ? "bg-neutral-800 text-white"
                    : "text-neutral-400 hover:text-neutral-200",
                )}
              >
                Interactive VNC
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode("frame");
                  void refreshFrame();
                }}
                className={cn(
                  "cursor-pointer rounded px-2 py-0.5",
                  viewMode === "frame"
                    ? "bg-neutral-800 text-white"
                    : "text-neutral-400 hover:text-neutral-200",
                )}
              >
                CUA Frame Stream
              </button>
            </div>
          )}

          {!hasImage && status?.daemonUp && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleAction("pull")}
              className="flex cursor-pointer items-center gap-1 rounded bg-sky-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-sky-500 disabled:opacity-50"
            >
              <Download className="h-3 w-3" />
              <span>
                {busyAction === "pull" ? "Building Image…" : "Prepare Image"}
              </span>
            </button>
          )}

          {hasImage && !isRunning && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                void handleAction(
                  status?.container === "stopped" ? "start" : "run",
                )
              }
              className="flex cursor-pointer items-center gap-1 rounded bg-emerald-600 px-2.5 py-1 text-[11px] font-medium text-white hover:bg-emerald-500 disabled:opacity-50"
            >
              <Play className="h-3 w-3" />
              <span>
                {busyAction === "run" || busyAction === "start"
                  ? "Starting…"
                  : "Start Desktop VM"}
              </span>
            </button>
          )}

          {isRunning && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleAction("stop")}
              className="flex cursor-pointer items-center gap-1 rounded border border-neutral-700 bg-neutral-800 px-2 py-1 text-[11px] text-neutral-200 hover:bg-neutral-700 disabled:opacity-50"
            >
              <Square className="h-3 w-3" />
              <span>{busyAction === "stop" ? "Stopping…" : "Stop"}</span>
            </button>
          )}

          {status?.container && status.container !== "missing" && (
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleAction("remove")}
              title="Remove container"
              className="cursor-pointer rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-rose-300 disabled:opacity-50"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </button>
          )}

          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => {
              void loadStatus(true);
              if (isRunning && viewMode === "frame") void refreshFrame();
            }}
            title="Refresh CUA status"
            className="cursor-pointer rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
          >
            <RefreshCw
              className={cn("h-3.5 w-3.5", loading && "animate-spin")}
            />
          </button>

          {desktop === "primary" && isRunning && status?.viewerUrl && (
            <a
              href={status.viewerUrl}
              target="_blank"
              rel="noreferrer"
              title="Open desktop in a new browser tab"
              className="rounded p-1 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
            >
              <ExternalLink className="h-3.5 w-3.5" />
            </a>
          )}
        </div>
      </div>

      {/* Main Viewport */}
      <div className="relative flex min-h-0 flex-1 flex-col items-center justify-center overflow-hidden bg-neutral-950">
        {error && (
          <div className="w-full border-b border-rose-500/30 bg-rose-500/10 px-3 py-2 text-[11px] text-rose-300">
            {error}
          </div>
        )}

        {!isRunning ? (
          <div className="max-w-md space-y-3 p-6 text-center">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl border border-neutral-800 bg-neutral-900">
              <Monitor className="h-6 w-6 text-emerald-400" />
            </div>
            <h3 className="text-sm font-semibold text-neutral-100">
              Isolated TryCua Linux XFCE Desktop
            </h3>
            <p className="text-xs leading-relaxed text-neutral-400">
              {status?.problem ??
                "Run an isolated Linux XFCE desktop container with TryCua (`cua-driver` MCP). When running, ACP agents in Chat and Workflow Canvas automatically gain full mouse, keyboard, and screen vision tools."}
            </p>
            <div className="rounded-lg border border-neutral-800 bg-neutral-900/70 p-3 text-left font-mono text-[10px] text-neutral-400 space-y-1">
              <div>
                Runtime:{" "}
                <span className="text-neutral-200">
                  {status?.runtime ?? "not detected"}{" "}
                  {status?.daemonUp ? "(daemon up)" : "(daemon offline)"}
                </span>
              </div>
              <div>
                Base image:{" "}
                <span className="text-neutral-200">
                  docker.io/trycua/xfce-cua (Driver{" "}
                  {status?.driverVersion ?? "0.37.0"})
                </span>
              </div>
              <div>
                Container:{" "}
                <span className="text-neutral-200">
                  {status?.containerName ??
                    (desktop === "primary"
                      ? "zero-code-computer"
                      : "zero-code-computer-2")}{" "}
                  ({status?.container ?? "missing"})
                </span>
              </div>
            </div>
            <div className="flex justify-center gap-2 pt-1">
              {!hasImage ? (
                <button
                  type="button"
                  disabled={!status?.daemonUp || busyAction !== null}
                  onClick={() => void handleAction("pull")}
                  className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-sky-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-sky-500 disabled:opacity-50"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>
                    {busyAction === "pull"
                      ? "Building TryCua Image…"
                      : "1. Prepare TryCua Image"}
                  </span>
                </button>
              ) : (
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void handleAction(
                      status?.container === "stopped" ? "start" : "run",
                    )
                  }
                  className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 disabled:opacity-50"
                >
                  <Play className="h-3.5 w-3.5" />
                  <span>
                    {busyAction ? "Starting VM…" : "Start Desktop VM"}
                  </span>
                </button>
              )}
            </div>
          </div>
        ) : viewMode === "vnc" && status?.viewerUrl ? (
          <React.Suspense
            fallback={
              <div className="flex h-full w-full items-center justify-center bg-neutral-950 text-neutral-400">
                <RefreshCw className="h-6 w-6 animate-spin text-emerald-400" />
              </div>
            }
          >
            <CuaVncViewer
              viewerUrl={status.viewerUrl}
              className="h-full w-full flex-1"
            />
          </React.Suspense>
        ) : (
          <div className="flex h-full w-full flex-col">
            <div className="flex items-center justify-between border-b border-neutral-800/80 bg-neutral-900/50 px-3 py-1.5 text-[11px] text-neutral-400">
              <span>
                {frameCapturedAt
                  ? `Last frame: ${new Date(frameCapturedAt).toLocaleTimeString()}`
                  : "Capturing desktop frame from cua-driver…"}
              </span>
              <div className="flex items-center gap-2">
                <label className="flex cursor-pointer items-center gap-1 text-[10px]">
                  <input
                    type="checkbox"
                    checked={autoStream}
                    onChange={(e) => setAutoStream(e.target.checked)}
                    className="rounded border-neutral-700 bg-neutral-900"
                  />
                  Auto-refresh (2.5s)
                </label>
                <button
                  type="button"
                  onClick={() => void refreshFrame()}
                  className="flex cursor-pointer items-center gap-1 rounded bg-neutral-800 px-2 py-0.5 text-[10px] text-neutral-200 hover:bg-neutral-700"
                >
                  <Camera className="h-3 w-3" />
                  Snap Now
                </button>
              </div>
            </div>
            <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-black p-2">
              {frameDataUrl ? (
                <img
                  src={frameDataUrl}
                  alt="TryCua Desktop Screenshot"
                  className="max-h-full max-w-full rounded border border-neutral-800 object-contain shadow-2xl"
                />
              ) : (
                <p className="text-xs text-neutral-500">
                  Waiting for Cua Driver frame on display :1…
                </p>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
