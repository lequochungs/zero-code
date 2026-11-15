import React from "react";
import type { MermaidConfig } from "mermaid";
import { cn } from "#/utils/utils";

interface MermaidDiagramProps {
  /** The Mermaid source from a ```mermaid fenced code block. */
  source: string;
  /** Shown instead of the diagram when the source is invalid. */
  fallback: React.ReactNode;
  className?: string;
}

type RenderState =
  | { status: "pending" }
  | { status: "rendered"; svg: string }
  | { status: "invalid" };

let nextDiagramId = 0;

// Rendered SVGs by color theme and source. Rendering is deterministic for a
// given pair, so a remount (navigating back, a re-rendered chat message)
// shows the diagram at once instead of loading Mermaid and laying it out again.
const MAX_CACHED_DIAGRAMS = 50;
const svgCache = new Map<string, string>();

function remember(key: string, svg: string) {
  svgCache.delete(key);
  svgCache.set(key, svg);
  if (svgCache.size > MAX_CACHED_DIAGRAMS) {
    svgCache.delete(svgCache.keys().next().value!);
  }
}

function initialState(key: string): RenderState {
  const svg = svgCache.get(key);
  return svg === undefined
    ? { status: "pending" }
    : { status: "rendered", svg };
}

/** Dark diagram palette matching the app's surface tokens. */
const MERMAID_THEME_VARIABLES: NonNullable<MermaidConfig["themeVariables"]> = {
  darkMode: true,
  fontFamily: "Outfit, ui-sans-serif, system-ui, sans-serif",
  fontSize: "13px",
  background: "#0a0a0a",
  primaryColor: "#171717",
  primaryBorderColor: "#262626",
  primaryTextColor: "#fafafa",
  secondaryColor: "#171717",
  secondaryBorderColor: "#262626",
  secondaryTextColor: "#fafafa",
  tertiaryColor: "#171717",
  tertiaryBorderColor: "#262626",
  tertiaryTextColor: "#fafafa",
  mainBkg: "#171717",
  nodeBorder: "#262626",
  nodeTextColor: "#fafafa",
  textColor: "#fafafa",
  lineColor: "#737373",
  edgeLabelBackground: "#0a0a0a",
  clusterBkg: "#0a0a0a",
  clusterBorder: "#262626",
  titleColor: "#fafafa",
};

// Rounded nodes and lighter edge labels, matching the card corners elsewhere.
const THEME_CSS = `
  .node rect, .node polygon, .node circle, .node path { stroke-width: 1px; }
  .node rect { rx: 8px; ry: 8px; }
  .edgeLabel, .edgeLabel p { font-size: 12px; }
`;

/**
 * Renders a ```mermaid fenced code block as a diagram.
 *
 * Mermaid is large, so it is imported on the first diagram rather than with
 * the app. The source is untrusted (chat replies, automation descriptions,
 * catalog entries), so it renders with `securityLevel: "strict"`: Mermaid
 * sanitizes labels and disables click handlers. Colors and font come from the
 * active Canvas theme. While the first render is in flight a placeholder
 * holds the space; invalid source, including a streamed block that is not
 * finished yet, shows the fallback instead.
 */
export function MermaidDiagram({
  source,
  fallback,
  className,
}: MermaidDiagramProps) {
  const key = `dark\n${source}`;
  const hostRef = React.useRef<HTMLDivElement>(null);
  const [state, setState] = React.useState<RenderState>(() =>
    initialState(key),
  );

  React.useEffect(() => {
    const cached = svgCache.get(key);
    if (cached !== undefined) {
      setState({ status: "rendered", svg: cached });
      return undefined;
    }

    let cancelled = false;

    (async () => {
      const { default: mermaid } = await import("mermaid");
      mermaid.initialize({
        startOnLoad: false,
        securityLevel: "strict",
        theme: "base",
        themeVariables: MERMAID_THEME_VARIABLES,
        themeCSS: THEME_CSS,
        // Tighter than Mermaid's defaults so a small diagram fits a panel or
        // dialog at full text size; the wider wrap keeps short labels on one
        // line instead of growing each node to two.
        flowchart: {
          curve: "basis",
          padding: 10,
          nodeSpacing: 32,
          rankSpacing: 28,
          wrappingWidth: 260,
        },
      });
      // `parse` first: `render` on invalid source leaves an error graphic
      // in the document body.
      const isValid = await mermaid.parse(source, { suppressErrors: true });
      if (!isValid) {
        if (!cancelled) setState({ status: "invalid" });
        return;
      }
      nextDiagramId += 1;
      const { svg } = await mermaid.render(`mermaid-${nextDiagramId}`, source);
      remember(key, svg);
      if (!cancelled) setState({ status: "rendered", svg });
    })().catch(() => {
      if (!cancelled) setState({ status: "invalid" });
    });

    return () => {
      cancelled = true;
    };
  }, [key, source]);

  if (state.status === "invalid") {
    return fallback;
  }

  if (state.status === "pending") {
    return (
      <div
        ref={hostRef}
        data-testid="mermaid-diagram-pending"
        aria-busy
        className={cn(
          "h-40 animate-pulse rounded-lg border border-border bg-surface-raised/40",
          className,
        )}
      />
    );
  }

  return (
    <div
      ref={hostRef}
      data-testid="mermaid-diagram"
      // Cap the height so a tall diagram scales down (the SVG keeps its
      // aspect ratio) instead of filling the page.
      className={cn(
        "flex justify-center overflow-x-auto rounded-lg border border-border bg-surface p-4 [&_svg]:max-h-96",
        className,
      )}
      // The SVG comes from Mermaid in strict mode, which sanitizes it.
      dangerouslySetInnerHTML={{ __html: state.svg }}
    />
  );
}
