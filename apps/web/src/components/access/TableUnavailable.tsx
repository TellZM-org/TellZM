"use client";

import { Database } from "lucide-react";
import { EmptyState } from "../ui/EmptyState";

/** A data table that is closed to the person, deleted, or never there: the server does not say which. */
export function TableUnavailable() {
  return (
    <div role="alert" className="flex h-full items-center justify-center px-6">
      <EmptyState
        icon={<Database size={40} strokeWidth={1.5} aria-hidden />}
        title="This table is not available"
        description="It does not exist, or you do not have access to it. Guests see no data tables. If you need its content, ask an admin of the workspace."
      />
    </div>
  );
}
