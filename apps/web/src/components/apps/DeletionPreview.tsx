"use client";

import type { AppDeletionPreview } from "@axon/shared-types";
import type { UseQueryResult } from "@tanstack/react-query";
import { errorText } from "../../lib/api-client";
import { keptGroups, partLines, type NameOf } from "../../lib/closed-app-parts";

/** Before an app or one of its records is deleted: what goes with it, and what stays and why (spec 088). */
export function DeletionPreview({ preview, nameOf }: { preview: UseQueryResult<AppDeletionPreview>; nameOf: NameOf }) {
  const { data, error } = preview;
  if (error) {
    return <p role="alert" className="mb-2 text-xs text-danger">{errorText(error, "Could not check what would be deleted. Try again.")}</p>;
  }
  if (!data) return <p role="status" className="mb-2 text-xs text-text-muted">Checking what would be deleted…</p>;
  const deleted = partLines(data.deleted, nameOf);
  const kept = keptGroups(data.kept, nameOf);
  return (
    <div role="status" className="mb-3 space-y-2 text-xs text-text">
      {deleted.length === 0 ? <p>Nothing else is deleted with it.</p> : (
        <div>
          <p className="font-medium">Deleted with it:</p>
          <Lines lines={deleted} />
        </div>
      )}
      {kept.map(({ reason, lines }) => (
        <div key={reason}>
          <p className="font-medium">{reason}</p>
          <Lines lines={lines} />
        </div>
      ))}
    </div>
  );
}

function Lines({ lines }: { lines: string[] }) {
  return (
    <ul className="list-disc pl-4">
      {lines.map((line) => <li key={line}>{line}</li>)}
    </ul>
  );
}
