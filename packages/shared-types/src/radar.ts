import { z } from "zod";

// Cell completion states for the daily grid
export type DailyCellState = "completed" | "incomplete" | "overdue" | "not_scheduled" | "archived";

// Status for weekly/monthly/quarterly routines
export type RoutineRadarStatus = "on_track" | "due_soon" | "overdue" | "completed";

// Quarterly bucket assignment
export type QuarterlyBucket = "this_month" | "next_month" | "later";

// Daily routine with 7-day completion data
export type DailyRadarItem = {
  routine: RadarRoutineInfo;
  completions: Record<string, DailyCellState>; // keys: "sun","mon","tue","wed","thu","fri","sat"
};

// Compact "last N runs" cell — same vocabulary as the daily grid plus a
// "skipped" flavour and a "missed" alias so the same colour palette can be
// shared by Daily / Weekly / Monthly tracking columns.
export type RoutineRunCellState =
  | "completed"
  | "incomplete" // pending / in_progress (window not closed yet)
  | "missed"     // window closed without completion
  | "skipped"
  | "empty";     // no run scheduled (filler so the strip width is stable)

// One past run rendered as a tracking cell. `date` is the scheduled date so
// the tooltip can show "Mon, May 5" etc.
export type RoutineRunCell = {
  date: string; // YYYY-MM-DD
  state: RoutineRunCellState;
};

// Weekly/Monthly routine with status
export type ListRadarItem = {
  routine: RadarRoutineInfo;
  lastRun: { date: string; status: string } | null;
  nextDue: string | null;
  status: RoutineRadarStatus;
  /**
   * Up to the last 6 scheduled runs (oldest → newest). Always padded to 6
   * with "empty" cells so the tracking column has stable width across rows.
   * Renders as compact dots/squares similar to the Daily grid.
   */
  recentRuns: RoutineRunCell[];
};

// Quarterly routine with bucket
export type QuarterlyRadarItem = ListRadarItem & {
  bucket: QuarterlyBucket;
};

// Core routine info shared across all sections
export type RadarRoutineInfo = {
  id: string;
  name: string;
  frequency: string;
  isActive: boolean;
  ownerId: string | null;
  ownerName: string | null;
  ownerAvatar: string | null;
  /**
   * Every user assigned (via RoutineParticipant) to this routine. Used by the
   * Radar user filter so a manager can pick a teammate and see their work,
   * not only the routines they personally created.
   */
  participantIds: string[];
  /** Who holds the step that ticking off a day completes (spec 088). */
  stepHolderId: string | null;
  processTemplateId: string | null;
  daysOfWeek: number[];
  tags: Array<{ id: string; name: string; color: string | null }>;
};

// Full radar response
export type RadarResponse = {
  daily: DailyRadarItem[];
  weekly: ListRadarItem[];
  monthly: ListRadarItem[];
  quarterly: QuarterlyRadarItem[];
  filters: {
    users: Array<{ id: string; name: string | null; avatarUrl: string | null }>;
    tags: Array<{ id: string; name: string; color: string | null }>;
    cadences: string[];
  };
};

// Toggle input
export const RadarToggleSchema = z.object({
  routineId: z.string(),
  date: z.string(), // YYYY-MM-DD
  completed: z.boolean(),
});
export type RadarToggleInput = z.output<typeof RadarToggleSchema>;

// Filter preset
export type RadarFilterPresetConfig = {
  userIds?: string[];
  cadences?: string[];
  tagIds?: string[];
  search?: string;
};

export const CreateRadarPresetSchema = z.object({
  name: z.string().min(1).max(100),
  config: z.object({
    userIds: z.array(z.string()).optional(),
    cadences: z.array(z.string()).optional(),
    tagIds: z.array(z.string()).optional(),
    search: z.string().optional(),
  }),
});
export type CreateRadarPresetInput = z.output<typeof CreateRadarPresetSchema>;

export const UpdateRadarPresetSchema = z.object({
  name: z.string().min(1).max(100).optional(),
  config: z.object({
    userIds: z.array(z.string()).optional(),
    cadences: z.array(z.string()).optional(),
    tagIds: z.array(z.string()).optional(),
    search: z.string().optional(),
  }).optional(),
});
export type UpdateRadarPresetInput = z.output<typeof UpdateRadarPresetSchema>;

export type RadarFilterPresetDTO = {
  id: string;
  name: string;
  config: RadarFilterPresetConfig;
  createdById: string;
  createdByName: string | null;
};

// Tooltip data
export type RadarTooltipData = {
  name: string;
  frequency: string;
  ownerName: string | null;
  lastRun: string | null;
  nextDue: string | null;
  status: string;
};
