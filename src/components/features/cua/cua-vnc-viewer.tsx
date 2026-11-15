import React, { useCallback, useEffect, useRef, useState } from "react";
import type RFB from "@novnc/novnc";
import {
  AlertCircle,
  Clipboard,
  Maximize2,
  Minimize2,
  Monitor,
  RefreshCw,
  Terminal,
} from "lucide-react";
import { toast } from "react-hot-toast";
import { cn } from "#/utils/utils";

export interface CuaVncViewerProps {
  viewerUrl?: string;
  className?: string;
}

interface RfbDisconnectDetail {
  clean?: boolean;
}

interface RfbSecurityFailureDetail {
  reason?: string;
}

export function parseVncConfig(viewerUrl?: string) {
  if (!viewerUrl) {
    const proto =
      typeof window !== "undefined" && window.location.protocol === "https:"
        ? "wss:"
        : "ws:";
    const host =
      typeof window !== "undefined" ? window.location.host : "localhost";
    return {
      wsUrl: `${proto}//${host}/cua-vnc/websockify`,
      password: null,
    };
  }

  try {
    const baseOrigin =
      typeof window !== "undefined"
        ? window.location.origin
        : "http://localhost";
    const url = new URL(viewerUrl, baseOrigin);
    const hashStr = url.hash.replace(/^#/, "");
    const params = new URLSearchParams(hashStr || url.search);
    const password = params.get("password") || null;
    const pathParam = params.get("path");

    let wsUrl: string;
    if (pathParam) {
      const cleanPath = pathParam.replace(/^\/+/, "");
      const proto =
        typeof window !== "undefined" && window.location.protocol === "https:"
          ? "wss:"
          : "ws:";
      const host =
        typeof window !== "undefined" ? window.location.host : url.host;
      wsUrl = `${proto}//${host}/${cleanPath}`;
    } else if (url.hostname === "127.0.0.1" || url.hostname === "localhost") {
      wsUrl = `ws://${url.host}/websockify`;
    } else {
      const proto =
        typeof window !== "undefined" && window.location.protocol === "https:"
          ? "wss:"
          : "ws:";
      const host =
        typeof window !== "undefined" ? window.location.host : url.host;
      wsUrl = `${proto}//${host}/cua-vnc/websockify`;
    }

    return { wsUrl, password };
  } catch {
    const proto =
      typeof window !== "undefined" && window.location.protocol === "https:"
        ? "wss:"
        : "ws:";
    const host =
      typeof window !== "undefined" ? window.location.host : "localhost";
    return {
      wsUrl: `${proto}//${host}/cua-vnc/websockify`,
      password: null,
    };
  }
}

type VncStatus = "connecting" | "connected" | "disconnected" | "error";

export function CuaVncViewer({ viewerUrl, className }: CuaVncViewerProps) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rfbRef = useRef<RFB | null>(null);

  const [status, setStatus] = useState<VncStatus>("connecting");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [reconnectCount, setReconnectCount] = useState(0);

  const connectVnc = useCallback(() => {
    if (typeof window === "undefined" || !containerRef.current) return () => {};

    setStatus("connecting");
    setErrorMessage(null);

    let cancelled = false;
    let localRfb: RFB | null = null;

    void import("@novnc/novnc")
      .then((mod) => {
        if (cancelled || !containerRef.current) return;
        const RFBClass = mod.default;
        const { wsUrl, password } = parseVncConfig(viewerUrl);

        try {
          // Clear any leftover DOM children before RFB attaches
          containerRef.current.innerHTML = "";

          const rfb = new RFBClass(containerRef.current, wsUrl, {
            credentials: password ? { password } : undefined,
            wsProtocols: ["binary"],
          });

          rfb.scaleViewport = true;
          rfb.resizeSession = false;
          rfb.focusOnClick = true;
          rfb.clipViewport = false;
          rfb.background = "#050505";

          rfb.addEventListener("connect", () => {
            if (cancelled) return;
            setStatus("connected");
            setErrorMessage(null);
          });

          rfb.addEventListener("disconnect", (e: Event) => {
            if (cancelled) return;
            setStatus("disconnected");
            const custom = e as CustomEvent<RfbDisconnectDetail>;
            const reason = custom?.detail?.clean
              ? "Session ended."
              : "Connection closed unexpectedly.";
            setErrorMessage(reason);
          });

          rfb.addEventListener("securityfailure", (e: Event) => {
            if (cancelled) return;
            setStatus("error");
            const custom = e as CustomEvent<RfbSecurityFailureDetail>;
            setErrorMessage(
              `Security handshake failed: ${custom?.detail?.reason || "Authentication error"}`,
            );
          });

          rfb.addEventListener("credentialsrequired", () => {
            if (password) {
              rfb.sendCredentials({ password });
            } else {
              setStatus("error");
              setErrorMessage("VNC password is required.");
            }
          });

          localRfb = rfb;
          rfbRef.current = rfb;
        } catch (err) {
          if (cancelled) return;
          setStatus("error");
          setErrorMessage(err instanceof Error ? err.message : String(err));
        }
      })
      .catch((err) => {
        if (cancelled) return;
        setStatus("error");
        setErrorMessage(
          `Failed to load RFB client: ${err instanceof Error ? err.message : String(err)}`,
        );
      });

    return () => {
      cancelled = true;
      if (localRfb) {
        try {
          localRfb.disconnect();
        } catch {
          // Ignore disconnection errors during unmount
        }
      }
      rfbRef.current = null;
    };
  }, [viewerUrl]);

  useEffect(() => {
    const cleanup = connectVnc();
    return () => {
      cleanup();
    };
  }, [connectVnc, reconnectCount]);

  const handleReconnect = () => {
    setReconnectCount((c) => c + 1);
  };

  const handleSendCtrlAltDel = () => {
    if (rfbRef.current && status === "connected") {
      rfbRef.current.sendCtrlAltDel();
      toast.success("Sent Ctrl+Alt+Del to desktop");
    }
  };

  const handlePasteClipboard = async () => {
    if (!rfbRef.current || status !== "connected") return;
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        rfbRef.current.clipboardPasteFrom(text);
        toast.success("Pasted clipboard to remote desktop");
      } else {
        toast("Clipboard is empty");
      }
    } catch {
      toast.error("Clipboard access denied by browser");
    }
  };

  const handleToggleFullscreen = async () => {
    if (!containerRef.current) return;
    try {
      if (!document.fullscreenElement) {
        await containerRef.current.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch {
      // Ignore fullscreen failure
    }
  };

  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener("fullscreenchange", onFsChange);
    return () => document.removeEventListener("fullscreenchange", onFsChange);
  }, []);

  return (
    <div
      className={cn(
        "relative flex h-full w-full flex-1 flex-col overflow-hidden bg-neutral-950 select-none",
        className,
      )}
    >
      {/* Canvas Mount Container */}
      <div
        ref={containerRef}
        className="flex h-full w-full flex-1 items-center justify-center overflow-hidden outline-none [&_canvas]:max-h-full [&_canvas]:max-w-full [&_canvas]:object-contain"
      />

      {/* Floating Status & Action Controls (Top-Right) */}
      <div className="absolute top-2 right-2 flex items-center gap-1.5 rounded-lg border border-neutral-800/80 bg-neutral-900/85 p-1 text-[11px] backdrop-blur-sm shadow-md">
        <span className="flex items-center gap-1 px-1.5 font-mono text-[10px]">
          <span
            className={cn(
              "h-2 w-2 rounded-full",
              status === "connected" &&
                "bg-emerald-400 shadow-xs shadow-emerald-400/50",
              status === "connecting" && "animate-pulse bg-amber-400",
              (status === "disconnected" || status === "error") &&
                "bg-rose-400",
            )}
          />
          <span className="text-neutral-300">
            {status === "connected"
              ? "Live"
              : status === "connecting"
                ? "Connecting…"
                : status === "disconnected"
                  ? "Disconnected"
                  : "Error"}
          </span>
        </span>

        <button
          type="button"
          onClick={handleSendCtrlAltDel}
          disabled={status !== "connected"}
          title="Send Ctrl+Alt+Del"
          className="cursor-pointer rounded px-1.5 py-0.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100 disabled:opacity-40"
        >
          <Terminal className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={() => void handlePasteClipboard()}
          disabled={status !== "connected"}
          title="Paste local clipboard to desktop"
          className="cursor-pointer rounded px-1.5 py-0.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100 disabled:opacity-40"
        >
          <Clipboard className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          onClick={handleReconnect}
          title="Reconnect RFB session"
          className="cursor-pointer rounded px-1.5 py-0.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
        >
          <RefreshCw
            className={cn(
              "h-3.5 w-3.5",
              status === "connecting" && "animate-spin",
            )}
          />
        </button>

        <button
          type="button"
          onClick={() => void handleToggleFullscreen()}
          title={isFullscreen ? "Exit Fullscreen" : "Fullscreen"}
          className="cursor-pointer rounded px-1.5 py-0.5 text-neutral-400 hover:bg-neutral-800 hover:text-neutral-100"
        >
          {isFullscreen ? (
            <Minimize2 className="h-3.5 w-3.5" />
          ) : (
            <Maximize2 className="h-3.5 w-3.5" />
          )}
        </button>
      </div>

      {/* Disconnected / Error Overlay */}
      {(status === "disconnected" || status === "error") && (
        <div className="absolute inset-0 flex flex-col items-center justify-center bg-neutral-950/80 backdrop-blur-xs p-4 text-center">
          <div className="flex h-12 w-12 items-center justify-center rounded-2xl border border-neutral-800 bg-neutral-900 mb-3">
            {status === "error" ? (
              <AlertCircle className="h-6 w-6 text-rose-400" />
            ) : (
              <Monitor className="h-6 w-6 text-neutral-400" />
            )}
          </div>
          <h4 className="text-sm font-semibold text-neutral-100 mb-1">
            {status === "error"
              ? "Connection Error"
              : "VNC Session Disconnected"}
          </h4>
          <p className="max-w-sm text-xs text-neutral-400 mb-4">
            {errorMessage || "The remote desktop connection closed."}
          </p>
          <button
            type="button"
            onClick={handleReconnect}
            className="flex cursor-pointer items-center gap-1.5 rounded-lg bg-emerald-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-emerald-500 shadow-md"
          >
            <RefreshCw className="h-3.5 w-3.5" />
            <span>Reconnect VNC</span>
          </button>
        </div>
      )}

      {/* Initial Connecting Overlay */}
      {status === "connecting" && (
        <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center bg-neutral-950/60 p-4 text-center">
          <RefreshCw className="h-6 w-6 animate-spin text-emerald-400 mb-2" />
          <p className="text-xs text-neutral-300">
            Establishing RFB WebSocket stream…
          </p>
        </div>
      )}
    </div>
  );
}
export default CuaVncViewer;
