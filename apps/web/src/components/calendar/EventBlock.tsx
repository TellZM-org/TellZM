"use client";

import { useRouter } from "next/navigation";
import { useParams } from "next/navigation";
import type { CalendarEntry } from "@axon/shared-types";

const KIND_LABEL: Record<CalendarEntry["kind"], string> = {
  task: "Task",
  project: "Project",
  routine_run: "Routine",
  form_instance: "Process",
  page: "Page",
  calendar_event: "Event",
};

const KIND_GLYPH: Record<CalendarEntry["kind"], string> = {
  task: "✓",
  project: "▢",
  routine_run: "↻",
  form_instance: "⇨",
  page: "◫",
  calendar_event: "◆",
};

export function EventBlock({
  entry,
  onCalendarEventClick,
}: {
  entry: CalendarEntry;
  onCalendarEventClick?: (entry: CalendarEntry) => void;
}) {
  const router = useRouter();
  const params = useParams<{ workspaceSlug: string }>();
  const slug = params?.workspaceSlug;

  const onClick = (ev: React.MouseEvent) => {
    // Stop the click from bubbling up to the day-cell, which would
    // otherwise open the "create event on this date" dialog.
    ev.stopPropagation();
    if (entry.kind === "calendar_event") {
      onCalendarEventClick?.(entry);
      return;
    }
    if (!entry.link || !slug) return;
    // Source links from the API are app-relative without the workspace slug prefix.
    const href = entry.link.startsWith("/") ? `/${slug}${entry.link}` : entry.link;
    router.push(href);
  };

  return (
    <button
      type="button"
      onClick={onClick}
      title={`${KIND_LABEL[entry.kind]} — ${entry.title}`}
      className="block w-full truncate text-left text-xs leading-tight rounded px-1.5 py-0.5 hover:opacity-80 transition-opacity"
      style={{
        backgroundColor: `${entry.color}30`,
        borderLeft: `3px solid ${entry.color}`,
        color: "var(--color-text)",
      }}
    >
      <span className="mr-1 opacity-60">{KIND_GLYPH[entry.kind]}</span>
      {entry.title}
    </button>
  );
}
