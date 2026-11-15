import { type CSSProperties, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FileCode,
  Folder,
  FolderOpen,
} from "lucide-react";
import type { FileTreeNode } from "#/utils/file-tree";
import { cn } from "#/utils/utils";

interface TreeNodeProps {
  node: FileTreeNode;
  depth: number;
  selectedPath: string | null;
  onSelectFile: (path: string) => void;
}

/**
 * One row of the workspace file tree. Directories start collapsed and
 * remember their state locally; selecting a file lifts the path to the
 * workspace panel, which renders it in the preview pane.
 */
export function TreeNode({
  node,
  depth,
  selectedPath,
  onSelectFile,
}: TreeNodeProps) {
  const [isOpen, setIsOpen] = useState(depth === 0);
  const indentPx = 6 + depth * 12;

  if (node.isDirectory) {
    return (
      <li>
        <button
          type="button"
          onClick={() => setIsOpen((previous) => !previous)}
          aria-expanded={isOpen}
          data-testid={`file-tree-dir-${node.path}`}
          style={{ "--file-tree-row-indent": `${indentPx}px` } as CSSProperties}
          className="flex w-full cursor-pointer items-center gap-1.5 py-1 pr-2 pl-(--file-tree-row-indent) text-left text-xs text-neutral-300 hover:bg-neutral-800/70"
        >
          <span
            aria-hidden
            className="inline-flex w-3.5 shrink-0 items-center justify-center text-neutral-500"
          >
            {isOpen ? (
              <ChevronDown className="h-3 w-3" />
            ) : (
              <ChevronRight className="h-3 w-3" />
            )}
          </span>
          {isOpen ? (
            <FolderOpen className="h-3.5 w-3.5 shrink-0 text-amber-300/80" />
          ) : (
            <Folder className="h-3.5 w-3.5 shrink-0 text-amber-300/80" />
          )}
          <span className="truncate">{node.name}</span>
        </button>
        {isOpen && node.children.length > 0 ? (
          <ul>
            {node.children.map((child) => (
              <TreeNode
                key={child.path}
                node={child}
                depth={depth + 1}
                selectedPath={selectedPath}
                onSelectFile={onSelectFile}
              />
            ))}
          </ul>
        ) : null}
      </li>
    );
  }

  const isSelected = selectedPath === node.path;
  return (
    <li>
      <button
        type="button"
        onClick={() => onSelectFile(node.path)}
        data-testid={`file-tree-file-${node.path}`}
        style={
          { "--file-tree-row-indent": `${indentPx + 16}px` } as CSSProperties
        }
        className={cn(
          "flex w-full cursor-pointer items-center gap-1.5 py-1 pr-2 pl-(--file-tree-row-indent) text-left text-xs",
          isSelected
            ? "bg-neutral-800 text-neutral-100"
            : "text-neutral-400 hover:bg-neutral-800/70 hover:text-neutral-200",
        )}
      >
        <FileCode className="h-3.5 w-3.5 shrink-0 text-sky-400/70" />
        <span className="truncate">{node.name}</span>
      </button>
    </li>
  );
}
