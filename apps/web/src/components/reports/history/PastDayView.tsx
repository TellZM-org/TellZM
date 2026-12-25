"use client";

import Link from "next/link";
import { History } from "lucide-react";
import { ApiError } from "../../../lib/api-client";
import { useReportDay } from "../../../hooks/useReportHistory";
import { ReportGrid } from "../ReportGrid";
import { WidgetRenderer } from "../WidgetRenderer";
import { formatDay } from "./days";
import { Loaded } from "./HistoryDialog";

type Props = { reportId: string; day: string; todayHref: string };

/** The report as it was saved on one day. It never touches the store of the live report and its editor. */
export function PastDayView({ reportId, day, todayHref }: Props) {
  const saved = useReportDay(reportId, day);
  // A wrong date in the address and a day without a snapshot are the same to the reader.
  const unknown = saved.error instanceof ApiError && (saved.error.status === 404 || saved.error.status === 400);

  if (unknown) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center gap-2 text-sm text-text-muted">
        <p role="alert">Nothing was saved on this day.</p>
        <Link href={todayHref} className="text-accent hover:underline">Back to today</Link>
      </div>
    );
  }

  return (
    <>
      <div role="status" className="flex flex-wrap items-center gap-2 border-b border-warning/40 bg-warning/10 px-4 py-2 text-sm text-text">
        <History size={14} aria-hidden />
        <span>
          You see the report as it was saved on <strong>{saved.data ? formatDay(saved.data.day) : "a past day"}</strong>
          {saved.data && ` (${new Date(saved.data.savedAt).toLocaleTimeString(undefined, { timeZone: saved.data.timeZone, timeStyle: "short" })}, ${saved.data.timeZone})`}.
        </span>
        <Link href={todayHref} className="font-medium text-accent hover:underline">Back to today</Link>
      </div>
      <Loaded query={saved}>
        {saved.data && (
          <ReportGrid
            items={saved.data.tiles.map((tile) => ({ i: tile.widgetId, ...tile.layout, tile }))}
            renderItem={({ tile }) => (
              <>
                <WidgetRenderer
                  widgetId={tile.widgetId}
                  widgetType={tile.widgetType}
                  title={tile.title}
                  isConfigured
                  isLoading={false}
                  onConfigure={() => {}}
                  goal={tile.goal}
                  {...(tile.status === "ok"
                    ? { dataResult: { widgetId: tile.widgetId, status: "ok" as const, data: tile.data } }
                    : { dataResult: undefined, savedState: tile.status })}
                />
                {tile.removed && (
                  <span className="absolute right-2 top-1.5 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-text-muted">
                    No longer in the report
                  </span>
                )}
              </>
            )}
          />
        )}
      </Loaded>
    </>
  );
}
