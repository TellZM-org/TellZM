import { Eye } from "lucide-react";

/** Shown on an item the person may read but not change: their role reaches only what they made. */
export function ViewOnlyNotice({ what }: { what: string }) {
  return (
    <p role="note" className="mb-4 flex items-center gap-2 rounded-md border border-border bg-surface-2 px-3 py-2 text-xs text-text-muted">
      <Eye size={14} aria-hidden="true" />
      You can view this {what}. Your role lets you change only {what}s you made yourself.
    </p>
  );
}
