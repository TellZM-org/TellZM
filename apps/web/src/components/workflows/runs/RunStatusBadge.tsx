"use client";

import { AlertCircle } from "lucide-react";
import type { workflowV2 } from "@axon/shared-types";
import { RUN_STATUS_LABEL, RUN_STATUS_TONE } from "./labels";

/** A run's outcome as a coloured badge. The words carry the meaning; the colour only repeats them. */
export function RunStatusBadge({ status }: { status: workflowV2.RunListStatus }) {
  return (
    <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-xs font-medium ${RUN_STATUS_TONE[status]}`}>
      {status === "FAILED" && <AlertCircle size={10} aria-hidden />}
      {RUN_STATUS_LABEL[status]}
    </span>
  );
}
