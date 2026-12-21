"use client";

import { useRouter, useParams } from "next/navigation";
import type { CalendarEntry } from "@axon/shared-types";

/**
 * Multi-day range bar — used for events with both startDate and endDate.
 * Renders inside a single day cell representing one segment of the bar.
 *
 * `position` controls visual continuation cues:
 *   - "single" : chip with rounded ends
 *   - "start"  : rounded left, flat right
 *   - "middle" : flat both ends
 *   - "end"    : flat left, rounded right
 */
export function RangeBar({
  entry,
  position,
  onCalendarEventClick,
}: {
  entry: CalendarEntry;
  position: "single" | "start" | "middle" | "end";
  onCalendarEventClick?: (entry: CalendarEntry) => void;
}) {
  const router = useRouter();
  const params = useParams<{ workspaceSlug: string }>();
  const slug = params?.workspaceSlug;

  const radius =
    position === "single"
      ? "rounded"
      : position === "start"
        ? "rounded-l rounded-r-none"
        : position === "end"
          ? "rounded-r rounded-l-none"
          : "rounded-none";

  const onClick = (ev: React.MouseEvent) => {
    // Stop the click from bubbling up to the day-cell, which would
    // otherwise open the "create event on this date" dialog.
    ev.stopPropagation();
    if (entry.kind === "calendar_event") {
      onCalendarEventClick?.(entry);
      return;
    }
    if (!entry.link || !slug) return;
    const href = entry.link.startsWith("/") ? `/${slug}${entry.link}` : entry.link;
    router.push(href);
  };

  return (
    <button
      type="button"
      onClick={onClick}
      title={`${entry.title} (${entry.startDate}${entry.endDate ? ` → ${entry.endDate}` : ""})`}
      className={`block w-full truncate text-left text-xs leading-tight px-1.5 py-0.5 hover:opacity-80 transition-opacity ${radius}`}
      style={{
        backgroundColor: `${entry.color}55`,
        color: "var(--color-text)",
        borderTop: `1px solid ${entry.color}`,
        borderBottom: `1px solid ${entry.color}`,
        ...(position === "start" || position === "single" ? { borderLeft: `3px solid ${entry.color}` } : {}),
        ...(position === "end" || position === "single" ? { borderRight: `1px solid ${entry.color}` } : {}),
      }}
    >
      {/* Only render the title on the start segment (and single-day bars) */}
      {(position === "start" || position === "single") && (
        <span className="font-medium">{entry.title}</span>
      )}
    </button>
  );
}
