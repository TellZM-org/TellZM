"use client";

import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { useDataTableApi } from "../../hooks/useDataTableApis";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import { useMe } from "../../hooks/useWorkspace";
import { ApiManagePanel } from "./ApiManagePanel";

type ManageApiDialogProps = {
  /** The endpoint to manage, or null when closed. */
  apiId: string | null;
  onOpenChange: (open: boolean) => void;
};

/**
 * Hosts the ApiManagePanel (edit config, multiple API keys, usage) in a modal.
 * Fetches the full endpoint DTO by id and the current user (to decide which
 * owner-only affordances to show — the server independently enforces
 * owner-or-admin on every mutation).
 */
export function ManageApiDialog({ apiId, onOpenChange }: ManageApiDialogProps) {
  const { data: api, isLoading, isError } = useDataTableApi(apiId ?? undefined);
  const { data: me } = useMe();
  const { administrator } = useMyCapabilities(api?.workspaceId);
  const mayManage = administrator || me === undefined || me.id === api?.createdBy.id;

  return (
    <Dialog.Root open={apiId != null} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/50 z-40" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-2xl bg-surface border border-border rounded-xl shadow-xl z-50 p-6 max-h-[85vh] overflow-y-auto">
          <div className="flex items-center justify-between mb-4">
            <Dialog.Title className="text-lg font-semibold text-text">
              Manage endpoint
            </Dialog.Title>
            <Dialog.Close asChild>
              <button
                className="p-1 rounded hover:bg-surface-2 text-text-muted hover:text-text transition-colors"
                aria-label="Close"
              >
                <X size={18} />
              </button>
            </Dialog.Close>
          </div>

          {isLoading && <p className="text-sm text-text-muted">Loading endpoint…</p>}
          {isError && (
            <p className="text-sm text-danger">Couldn&apos;t load this endpoint.</p>
          )}
          {api && (
            <ApiManagePanel
              api={api}
              currentUserId={me?.id}
              refusal={mayManage ? undefined : "Only the person who made it, an owner or an admin can change it."}
              mayTakeOver={administrator && me?.id !== api.createdBy.id}
              onDeleted={() => onOpenChange(false)}
            />
          )}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
