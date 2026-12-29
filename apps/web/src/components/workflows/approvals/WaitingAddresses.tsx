"use client";

import type { WaitingAddress } from "../../../hooks/useWorkflow";
import { useConfirmAddress } from "../../../hooks/useWorkflowApprovals";

/** Above the canvas: somebody changed an address to which this workflow sends, and nothing goes there yet. */
export function WaitingAddresses({ workflowId, addresses }: { workflowId: string; addresses: readonly WaitingAddress[] }) {
  const confirm = useConfirmAddress(workflowId);
  if (addresses.length === 0) return null;
  return (
    <ul aria-label="Addresses that wait" className="border-b border-border bg-warning/10 px-6 py-2 text-sm text-text">
      {addresses.map(({ endpointId, name, url }) => (
        <li key={endpointId} className="flex flex-wrap items-center justify-between gap-3 py-1">
          <p className="min-w-0 break-all">
            Somebody changed the address of <strong>{name}</strong>
            {url === null ? "." : <> to <code className="font-mono text-xs">{url}</code>.</>} This workflow sends nothing there until its
            owner or an admin confirms it.
          </p>
          {url !== null && (
            <button
              type="button"
              disabled={confirm.isPending}
              onClick={() => confirm.mutate({ endpointId, url })}
              className="font-medium text-accent hover:text-accent-hover disabled:opacity-50"
            >
              Confirm this address
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}
