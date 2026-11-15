import { useMemo } from "react";
import { toast } from "react-hot-toast";
import { useChatStore } from "./chat-store";
import { useWorkspacesStore } from "./workspaces-store";

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Workspace commands shared by the sidebar and the compact switcher, so both
 * surfaces fail the same way: a toast, never a silent no-op.
 */
export function useWorkspaceActions() {
  const add = useWorkspacesStore((state) => state.add);
  const rename = useWorkspacesStore((state) => state.rename);
  const remove = useWorkspacesStore((state) => state.remove);
  const openAddDialog = useWorkspacesStore((state) => state.openAddDialog);
  const disposeChat = useChatStore((state) => state.dispose);

  return useMemo(
    () => ({
      openAddDialog,
      add: async (input: { path: string; name?: string }) => {
        const workspace = await add(input);
        toast.success(`Added ${workspace.name}`);
        return workspace;
      },
      rename: (id: string, name: string) => {
        rename(id, name).catch((error: unknown) => {
          toast.error(message(error));
        });
      },
      remove: (id: string) => {
        remove(id)
          .then(() => disposeChat(id))
          .catch((error: unknown) => {
            toast.error(message(error));
          });
      },
    }),
    [add, disposeChat, openAddDialog, remove, rename],
  );
}
