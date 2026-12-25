"use client";

import { useState } from "react";
import { CartesianGrid, Line, LineChart, ReferenceLine, Tooltip, XAxis, YAxis } from "recharts";
import type { ReportScheduleState, ReportTileHistory } from "@axon/shared-types";
import { useReportSchedule, useTileHistory } from "../../../hooks/useReportHistory";
import { ChartBox } from "../widgets/ChartBox";
import { dayMs, daysAgo, formatDay, lineOf } from "./days";
import { HistoryDialog, Loaded } from "./HistoryDialog";

const PERIODS = [
  { label: "30 days", days: 30 },
  { label: "90 days", days: 90 },
  { label: "Everything", days: null },
] as const;

const MARK_TEXT: Record<ReportTileHistory["marks"][number]["kind"], string> = {
  settings: "The settings of this tile changed. From here on it measures something else.",
  access: "The access of another person is used from here on. The figure can include other projects.",
};

const POINT_TEXT: Record<Exclude<ReportTileHistory["points"][number]["status"], "ok">, string> = {
  hidden: "Hidden",
  not_saved: "Not saved",
  error: "Not calculated",
};

type Props = { reportId: string; widgetId: string; title: string; onClose: () => void };

export function TileHistoryPanel({ reportId, widgetId, title, onClose }: Props) {
  const [days, setDays] = useState<number | null>(30);
  const history = useTileHistory(reportId, widgetId, days === null ? null : daysAgo(days));
  const { data: schedule } = useReportSchedule(reportId);

  return (
    <HistoryDialog title={title} description="The saved values of this figure." wide onClose={onClose}>
      <div role="group" aria-label="Period" className="mb-3 flex gap-1">
        {PERIODS.map((period) => (
          <button
            key={period.label}
            type="button"
            aria-pressed={days === period.days}
            onClick={() => setDays(period.days)}
            className={`rounded-md border px-3 py-1 text-xs ${days === period.days ? "border-accent bg-accent/10 text-text" : "border-border text-text-muted hover:text-text"}`}
          >
            {period.label}
          </button>
        ))}
      </div>
      <Loaded query={history}>
        {history.data && (history.data.points.length > 0
          ? <History history={history.data} />
          : <Nothing schedule={schedule} wholeHistory={days === null} />)}
      </Loaded>
    </HistoryDialog>
  );
}

function Nothing({ schedule, wholeHistory }: { schedule: ReportScheduleState | undefined; wholeHistory: boolean }) {
  let text = "Nothing was saved in this period.";
  if (schedule?.on && schedule.nextAt) {
    text = Date.parse(schedule.nextAt) <= Date.now()
      ? "Nothing is saved yet. The first figures come in a few minutes."
      : `${wholeHistory ? "Nothing is saved yet." : text} The next figures are saved on ${new Date(schedule.nextAt).toLocaleDateString(undefined, { timeZone: schedule.timeZone, dateStyle: "medium" })}.`;
  } else if (schedule) {
    text += " Saving is not running: a person who may edit this report can start it with “Save history”.";
  }
  return <p className="py-10 text-center text-sm text-text-muted">{text}</p>;
}

function History({ history }: { history: ReportTileHistory }) {
  const hidden = history.points.filter((point) => point.status === "hidden").length;
  return (
    <div className="space-y-3">
      <div className="h-[280px]" aria-hidden>
        <ChartBox>
          <LineChart data={lineOf(history.points)}>
            <CartesianGrid strokeDasharray="3 3" stroke="var(--color-border)" />
            <XAxis
              dataKey="at"
              type="number"
              scale="time"
              domain={["dataMin", "dataMax"]}
              tick={{ fill: "var(--color-text-muted)", fontSize: 11 }}
              stroke="var(--color-border)"
              tickFormatter={(at: number) => formatDay(at, "short")}
            />
            <YAxis tick={{ fill: "var(--color-text-muted)", fontSize: 11 }} stroke="var(--color-border)" width={48} />
            <Tooltip
              contentStyle={{ backgroundColor: "var(--color-surface)", border: "1px solid var(--color-border)", borderRadius: 6, fontSize: 12 }}
              labelFormatter={(at: number) => formatDay(at)}
              formatter={(value: number) => [value.toLocaleString(), history.title]}
            />
            {history.marks.map((mark, index) => (
              <ReferenceLine
                key={`${mark.day}-${mark.kind}`}
                x={dayMs(mark.day)}
                stroke="var(--color-warning)"
                strokeDasharray="4 3"
                label={{ value: String(index + 1), fill: "var(--color-warning)", fontSize: 11, position: "insideTop" }}
              />
            ))}
            <Line
              dataKey="value"
              type="linear"
              stroke="var(--color-accent)"
              strokeWidth={2}
              dot={{ r: 2.5, fill: "var(--color-accent)" }}
              connectNulls={false}
              isAnimationActive={false}
            />
          </LineChart>
        </ChartBox>
      </div>
      {history.marks.length > 0 && (
        <ol className="list-decimal space-y-1 pl-5 text-xs text-text-muted">
          {history.marks.map((mark) => (
            <li key={`${mark.day}-${mark.kind}`}><span className="text-text">{formatDay(mark.day)}</span>: {MARK_TEXT[mark.kind]}</li>
          ))}
        </ol>
      )}
      {hidden > 0 && (
        <p className="text-xs text-text-muted">
          {hidden === 1 ? "1 day is" : `${hidden} days are`} hidden, because the figure includes a project you do not have access to.
        </p>
      )}
      <details className="text-xs">
        <summary className="cursor-pointer text-text-muted hover:text-text">Show the values as a table</summary>
        <div className="mt-2 max-h-60 overflow-y-auto rounded-md border border-border">
          <table className="w-full text-left">
            <thead className="sticky top-0 bg-surface-2 text-text-muted">
              <tr><th scope="col" className="px-3 py-1.5 font-medium">Day</th><th scope="col" className="px-3 py-1.5 text-right font-medium">Value</th></tr>
            </thead>
            <tbody>
              {[...history.points].reverse().map((point) => (
                <tr key={point.day} className="border-t border-border">
                  <td className="px-3 py-1.5">{formatDay(point.day)}</td>
                  <td className="px-3 py-1.5 text-right tabular-nums">
                    {point.status === "ok" ? (point.value?.toLocaleString() ?? "No value") : POINT_TEXT[point.status]}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </details>
      <p className="text-xs text-text-muted">Days without a point were not saved. Values are kept for {history.keptForYears} years.</p>
    </div>
  );
}
