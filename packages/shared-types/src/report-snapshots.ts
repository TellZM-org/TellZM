import { z } from "zod";
import { isValidTimeZone } from "./workflow/schedule.js";
import type { WidgetType } from "./reports.js";

// Saved figures of reports (spec 084).

/** How long saved figures are kept, on every plan and in every edition. */
export const REPORT_SNAPSHOT_YEARS = 2;

export const REPORT_SCHEDULE_FREQUENCIES = ["daily", "weekly"] as const;
export type ReportScheduleFrequency = (typeof REPORT_SCHEDULE_FREQUENCIES)[number];

const TimeZone = z.string().min(1).max(64).refine(isValidTimeZone, "Unknown time zone");

export const PutReportScheduleSchema = z.object({
  frequency: z.enum(REPORT_SCHEDULE_FREQUENCIES),
  timeZone: TimeZone,
});
export type PutReportScheduleInput = z.infer<typeof PutReportScheduleSchema>;

/** The zone counts only while saving is off; otherwise the report has its own. */
export const SaveReportNowSchema = z.object({ timeZone: TimeZone.optional() });

const IsoDay = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date, YYYY-MM-DD")
  .refine((day) => !Number.isNaN(Date.parse(day)), "Unknown date");

export const ReportSnapshotDaysQuerySchema = z.object({
  before: IsoDay.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(30),
});
export type ReportSnapshotDaysQuery = z.infer<typeof ReportSnapshotDaysQuerySchema>;

export const ReportTileHistoryQuerySchema = z.object({
  from: IsoDay.optional(),
  to: IsoDay.optional(),
});
export type ReportTileHistoryQuery = z.infer<typeof ReportTileHistoryQuerySchema>;

export const ReportSnapshotDayParamSchema = IsoDay;

/** `plan` is not stored: it is asked each time and ends by itself when the plan allows saving again. */
export type ReportSchedulePauseReason = "person_left" | "no_right" | "plan";

export type ReportScheduleState =
  | { on: false; keptForYears: number }
  | {
      on: true;
      frequency: ReportScheduleFrequency;
      timeZone: string;
      state: "active" | "paused";
      pausedReason: ReportSchedulePauseReason | null;
      runAs: { id: string; name: string } | null;
      lastSavedAt: string | null;
      nextAt: string | null;
      missedInRow: number;
      keptForYears: number;
    };

/**
 * hidden: the figure includes a project the viewer cannot open.
 * not_saved: a list of single records, a chart whose labels people typed, or too large.
 */
export type ReportSnapshotTileStatus = "ok" | "error" | "not_saved" | "hidden";

export type ReportSnapshotTileView = {
  widgetId: string;
  title: string;
  widgetType: WidgetType;
  layout: { x: number; y: number; w: number; h: number };
  /** The report no longer has this tile. */
  removed: boolean;
  status: ReportSnapshotTileStatus;
  data?: unknown;
  /** The goal of a goal tracker. */
  goal?: number;
};

export type ReportSnapshotDaySummary = { day: string; savedAt: string };

export type ReportSnapshotDay = ReportSnapshotDaySummary & {
  timeZone: string;
  tiles: ReportSnapshotTileView[];
};

export type ReportTileHistory = {
  title: string;
  /** Days without a snapshot are left out: they are gaps, not zeros. */
  points: Array<{
    day: string;
    status: ReportSnapshotTileStatus;
    value?: number;
    /** Saved while only Mondays were planned, so the days before it are not missing. */
    weekly?: true;
  }>;
  /** settings: the tile measures something else from this day on. access: another person's access is used. */
  marks: Array<{ day: string; kind: "settings" | "access" }>;
  keptForYears: number;
};
