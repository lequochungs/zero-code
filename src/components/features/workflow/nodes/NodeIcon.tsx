import React from "react";
import {
  Bot,
  FolderGit2,
  GitFork,
  GitBranch,
  Play,
  Zap,
  ShieldCheck,
  CheckCircle2,
  Terminal,
  Globe,
  Webhook,
  Send,
  Sparkles,
  Layers,
  Clock,
  RotateCw,
  Code2,
  SlidersHorizontal,
  Timer,
  Split,
  Brain,
} from "lucide-react";

interface NodeIconProps {
  type: string;
  connector?: string;
  provider?: string;
  className?: string;
}

export function NodeIcon({
  type,
  connector,
  provider,
  className = "h-5 w-5",
}: NodeIconProps) {
  // Connector-specific brand icons
  if (connector === "github") {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 0C5.37 0 0 5.37 0 12c0 5.31 3.435 9.795 8.205 11.385.6.105.825-.255.825-.57 0-.285-.015-1.23-.015-2.235-3.015.555-3.795-.735-4.035-1.41-.135-.345-.72-1.41-1.23-1.695-.42-.225-1.02-.78-.015-.795.945-.015 1.62.87 1.845 1.23 1.08 1.815 2.805 1.305 3.495.99.105-.78.42-1.305.765-1.605-2.67-.3-5.46-1.335-5.46-5.925 0-1.305.465-2.385 1.23-3.225-.12-.3-.54-1.53.12-3.18 0 0 1.005-.315 3.3 1.23.96-.27 1.98-.405 3-.405s2.04.135 3 .405c2.295-1.56 3.3-1.23 3.3-1.23.66 1.65.24 2.88.12 3.18.765.84 1.23 1.905 1.23 3.225 0 4.605-2.805 5.625-5.475 5.925.435.375.81 1.095.81 2.22 0 1.605-.015 2.895-.015 3.3 0 .315.225.69.825.57A12.02 12.02 0 0 0 24 12c0-6.63-5.37-12-12-12z" />
      </svg>
    );
  }

  if (connector === "linear") {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor">
        <path d="M2.5 12a9.5 9.5 0 1 1 19 0 9.5 9.5 0 0 1-19 0zm9.5-7.5a7.5 7.5 0 0 0-7.3 5.8l9.1 9.1a7.5 7.5 0 0 0 5.7-7.4 7.5 7.5 0 0 0-7.5-7.5zm-5.7 9.1 7.2 7.2a7.5 7.5 0 0 0 2-1l-8.2-8.2a7.5 7.5 0 0 0-1 2z" />
      </svg>
    );
  }

  if (connector === "telegram") {
    return (
      <svg className={className} viewBox="0 0 24 24" fill="currentColor">
        <path d="M12 0C5.373 0 0 5.373 0 12s5.373 12 12 12 12-5.373 12-12S18.627 0 12 0zm5.894 8.221-1.97 9.28c-.145.658-.537.818-1.084.508l-3-2.21-1.446 1.394c-.16.16-.295.295-.605.295l.213-3.053 5.56-5.023c.242-.213-.054-.333-.373-.121l-6.871 4.326-2.962-.924c-.643-.204-.657-.643.136-.953l11.57-4.461c.537-.194 1.006.131.832.942z" />
      </svg>
    );
  }

  if (connector === "webhook") {
    return <Webhook className={className} />;
  }

  if (connector === "http") {
    return <Globe className={className} />;
  }

  if (connector === "shell") {
    return <Terminal className={className} />;
  }

  if (connector === "cron") {
    return <Clock className={className} />;
  }

  // Node type icons
  switch (type) {
    case "workspace":
      return <FolderGit2 className={className} />;
    case "worktree":
      return <GitFork className={className} />;
    case "llm":
      return <Brain className={className} />;
    case "wait":
      return <Timer className={className} />;
    case "parallel":
      return <Split className={className} />;
    case "const":
      return <SlidersHorizontal className={className} />;
    case "code":
      return <Code2 className={className} />;
    case "trigger":
      return <Play className={className} />;
    case "condition":
      return <GitBranch className={className} />;
    case "agent":
      if (provider === "codex" || provider === "agy") {
        return <Sparkles className={className} />;
      }
      return <Bot className={className} />;
    case "action":
      return <Zap className={className} />;
    case "gate":
      return <ShieldCheck className={className} />;
    case "loop":
      return <RotateCw className={className} />;
    case "subflow":
      return <Layers className={className} />;
    case "end":
      return <CheckCircle2 className={className} />;
    default:
      return <Send className={className} />;
  }
}
