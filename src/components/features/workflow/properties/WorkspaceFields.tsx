import { useId } from "react";
import { useWorkspacesStore } from "../../../../stores/workspaces-store";
import type { WorkflowNode } from "../../../../workflow/core/types";

const inputClass =
  "w-full rounded border border-neutral-700 bg-neutral-950 px-2.5 py-1.5 text-neutral-200 focus-visible:outline-2 focus-visible:outline-sky-500";

export function WorkspaceFields({
  node,
  nodes,
  onChange,
}: {
  node: WorkflowNode;
  nodes: WorkflowNode[];
  onChange: (fields: Record<string, unknown>) => void;
}) {
  const controlId = useId();
  const workspaces = useWorkspacesStore((s) => s.workspaces);
  const error = useWorkspacesStore((s) => s.error);
  if (node.type === "workspace") {
    return (
      <fieldset className="space-y-3">
        <legend className="font-semibold">Repository workspace</legend>
        <label htmlFor="workflow-workspace" className="block">
          Registered workspace
        </label>
        <select
          id="workflow-workspace"
          className={inputClass}
          value={node.workspace_id}
          onChange={(e) => onChange({ workspace_id: e.target.value })}
        >
          <option value="">Select workspace…</option>
          {workspaces.map((w) => (
            <option key={w.id} value={w.id}>
              {w.name} — {w.path}
            </option>
          ))}
        </select>
        {error && (
          <p role="alert" className="text-rose-400">
            {error}
          </p>
        )}
        <label htmlFor="workflow-repository" className="block">
          Expected repository (owner/repo or variable)
        </label>
        <input
          id="workflow-repository"
          className={inputClass}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={node.repository}
          onChange={(e) => onChange({ repository: e.target.value })}
        />
        <label htmlFor="workflow-base" className="block">
          Base branch
        </label>
        <input
          id="workflow-base"
          className={inputClass}
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          value={node.base_branch || ""}
          placeholder="main"
          onChange={(e) => onChange({ base_branch: e.target.value })}
        />
        <p className="text-neutral-400">
          Execution stops if the workspace origin does not match the event
          repository.
        </p>
      </fieldset>
    );
  }
  if (
    node.type !== "worktree" &&
    node.type !== "agent" &&
    node.type !== "action"
  )
    return null;
  const candidates = nodes.filter(
    (n) =>
      n.id !== node.id &&
      (n.type === "workspace" ||
        (node.type !== "worktree" && n.type === "worktree")),
  );
  return (
    <fieldset className="space-y-2">
      <legend className="font-semibold">Working directory</legend>
      <label htmlFor="workflow-workspace-from" className="block">
        Workspace / Worktree node
      </label>
      <select
        id="workflow-workspace-from"
        className={inputClass}
        value={node.workspace_from || ""}
        onChange={(e) =>
          onChange({ workspace_from: e.target.value || undefined })
        }
      >
        <option value="">
          {node.type === "worktree"
            ? "Select Workspace node…"
            : "Backend working directory"}
        </option>
        {candidates.map((n) => (
          <option key={n.id} value={n.id}>
            {n.name || n.id} ({n.type})
          </option>
        ))}
      </select>
      {node.type === "worktree" && (
        <>
          <label htmlFor={`${controlId}-pr`} className="block">
            Existing PR number or variable (optional)
          </label>
          <input
            id={`${controlId}-pr`}
            name="pull_number"
            type="text"
            className={`${inputClass} text-base`}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            aria-describedby={`${controlId}-pr-help`}
            value={node.pull_number || ""}
            onChange={(e) =>
              onChange({ pull_number: e.target.value || undefined })
            }
          />
          <p id={`${controlId}-pr-help`} className="text-neutral-400">
            Leave empty for a new issue branch. An existing PR is checked out at
            its exact head in a separate worktree; updates target that same PR.
          </p>
        </>
      )}
      {node.type === "agent" && (
        <div className="flex min-h-12 items-center gap-2">
          <input
            id={`${controlId}-readonly`}
            name="read_only"
            type="checkbox"
            checked={node.read_only || false}
            onChange={(e) => onChange({ read_only: e.target.checked })}
            className="accent-sky-500 focus-visible:outline-2 focus-visible:outline-sky-500"
          />
          <label htmlFor={`${controlId}-readonly`}>
            Review only (reject checkout changes)
          </label>
        </div>
      )}
      <p className="text-neutral-400">
        The referenced node must execute before this step. Worktree nodes create
        a fresh branch per run.
      </p>
    </fieldset>
  );
}
