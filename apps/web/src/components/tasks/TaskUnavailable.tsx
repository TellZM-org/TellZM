"use client";

import Link from "next/link";
import { FileX } from "lucide-react";
import { EmptyState } from "../ui/EmptyState";

/** One text for a deleted, a missing and a closed task: the server does not say which it is (spec 086, FR-007). */
export const TASK_UNAVAILABLE = "This task is not available. It was deleted, or you do not have access to it.";

export function TaskUnavailable({ backHref }: { backHref: string }) {
  return (
    <div role="alert" className="flex h-full items-center justify-center px-6">
      <EmptyState
        icon={<FileX size={40} strokeWidth={1.5} aria-hidden />}
        title="This task is not available"
        description="It was deleted, or you do not have access to it. If you need it, ask the person who gave it to you."
        action={
          <Link href={backHref} className="text-sm text-accent hover:text-accent-hover no-underline">
            Go to My Work
          </Link>
        }
      />
    </div>
  );
}
