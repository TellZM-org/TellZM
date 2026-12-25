import { createHash } from "node:crypto";
import { Prisma, type PrismaClient, type ReportSchedule } from "@prisma/client";
import type { ReportScheduleFrequency, WidgetConfig } from "@axon/shared-types";
import { executeSnapshotQueries, tilesOfFormula } from "../query-engine.js";
import { dayToDate } from "./due.js";
import { listsRecords, numberOf, settingsKey, stripFigures } from "./strip.js";
import { publishReportUpdated } from "./socket-emit.js";

export type SaveSnapshotInput = {
  reportId: string;
  workspaceId: string;
  /** The calendar day in `timeZone`, YYYY-MM-DD. */
  day: string;
  timeZone: string;
  runAsUserId: string;
  /** A save by hand replaces the snapshot of the day; the schedule never does. */
  replace: boolean;
  /** How often the report is saved at this time; it says which days without figures are gaps. */
  frequency?: ReportScheduleFrequency;
  /** For a planned save: the schedule as it was read, and its next time, written together with the snapshot. */
  planned?: { schedule: ReadSchedule; nextRunAt: Date };
};

export type ReadSchedule = Pick<ReportSchedule, "id" | "nextRunAt" | "frequency" | "timezone">;

/** Matches the schedule only while nobody has changed it since it was read. */
export function unchanged({ id, nextRunAt, frequency, timezone }: ReadSchedule): Prisma.ReportScheduleWhereInput {
  return { id, nextRunAt, frequency, timezone };
}

export type SaveOutcome = "saved" | "exists" | "no_tiles";

/** No tile could be calculated: nothing is saved, and the job is tried again. */
export class SnapshotFailedError extends Error {
  constructor(reportId: string) {
    super(`No tile of report ${reportId} could be calculated`);
    this.name = "SnapshotFailedError";
  }
}

type TileRow = Omit<Prisma.ReportSnapshotTileCreateManyInput, "snapshotId">;

/** Saves the figures of a report for one day, calculated with the access of one person. */
export async function saveSnapshot(db: PrismaClient, input: SaveSnapshotInput): Promise<SaveOutcome> {
  const { reportId, workspaceId, runAsUserId } = input;
  const snapshotDate = dayToDate(input.day);

  if (!input.replace && (await hasSnapshot(db, reportId, snapshotDate))) return "exists";

  const widgets = await db.reportWidget.findMany({
    where: { reportId, deletedAt: null },
    orderBy: { sortOrder: "asc" },
  });
  if (widgets.length === 0) return "no_tiles";

  // Lists of records are not saved, so they are not asked for either.
  const configs = widgets.map((widget) => ({ widgetId: widget.id, config: widget.config as WidgetConfig }));
  const { response, projects, typedLabels } = await executeSnapshotQueries(
    db,
    workspaceId,
    runAsUserId,
    configs.filter(({ config }) => !listsRecords(config)),
  );
  const results = new Map(response.widgets.map((result) => [result.widgetId, result]));
  if (results.size > 0 && [...results.values()].every((result) => result.status === "error")) {
    throw new SnapshotFailedError(reportId);
  }

  const configOf = new Map(configs.map(({ widgetId, config }) => [widgetId, config]));
  const rowOf = (widget: (typeof widgets)[number], scopeIds: Map<string, string>): TileRow => {
    const config = widget.config as WidgetConfig;
    const result = results.get(widget.id);
    const failed = result?.status === "error";
    // Labels that people typed can be names and addresses, and would outlive the record they come from.
    const figures = result && !failed && !typedLabels.has(widget.id) ? stripFigures(config, result.data) : null;
    const referred = config.formula ? tilesOfFormula(config.formula).map((id) => configOf.get(id) ?? null) : [];
    const scope = projects.get(widget.id);
    return {
      widgetId: widget.id,
      title: widget.title,
      widgetType: widget.widgetType,
      config: widget.config as Prisma.InputJsonValue,
      gridX: widget.gridX,
      gridY: widget.gridY,
      gridW: widget.gridW,
      gridH: widget.gridH,
      settingsKey: settingsKey(widget.widgetType, config, referred),
      // The reason of a failure can hold internals, so only the state is saved.
      status: failed ? "error" : figures ? "ok" : "not_saved",
      value: figures ? numberOf(widget.widgetType, figures) : null,
      data: figures ? (figures as Prisma.InputJsonObject) : Prisma.DbNull,
      scopeId: scope ? scopeIds.get(scopeKey(scope)) ?? null : null,
    };
  };

  const write = async () => {
    const scopeIds = await storeScopes(db, workspaceId, [...projects.values()]);
    return store(db, input, snapshotDate, widgets.map((widget) => rowOf(widget, scopeIds)));
  };
  // The nightly clean-up can remove an unused list of projects between the two steps; the second time it is new.
  const stored = await write().catch((err: unknown) => {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2003") return write();
    throw err;
  });
  if (stored) publishReportUpdated(workspaceId, reportId);
  return stored ? "saved" : "exists";
}

/** A row without tiles is of the kind from before spec 084; it does not count. */
async function hasSnapshot(db: PrismaClient, reportId: string, snapshotDate: Date): Promise<boolean> {
  const count = await db.reportSnapshot.count({ where: { reportId, snapshotDate, tiles: { some: {} } } });
  return count > 0;
}

function scopeKey(projectIds: string[]): string {
  return createHash("sha256").update(projectIds.join("\n")).digest("hex");
}

/** One row per distinct list of projects; the lists arrive sorted. */
async function storeScopes(db: PrismaClient, workspaceId: string, lists: string[][]): Promise<Map<string, string>> {
  const byKey = new Map(lists.map((projectIds) => [scopeKey(projectIds), projectIds]));
  if (byKey.size === 0) return new Map();
  await db.reportSnapshotScope.createMany({
    data: [...byKey].map(([key, projectIds]) => ({ workspaceId, scopeKey: key, projectIds })),
    skipDuplicates: true,
  });
  const rows = await db.reportSnapshotScope.findMany({
    where: { workspaceId, scopeKey: { in: [...byKey.keys()] } },
    select: { id: true, scopeKey: true },
  });
  return new Map(rows.map((row) => [row.scopeKey, row.id]));
}

/** False when another process saved the same day first. */
async function store(db: PrismaClient, input: SaveSnapshotInput, snapshotDate: Date, tiles: TileRow[]): Promise<boolean> {
  const { reportId } = input;
  try {
    await db.$transaction(async (tx) => {
      await tx.reportSnapshot.deleteMany({
        where: { reportId, snapshotDate, ...(input.replace ? {} : { tiles: { none: {} } }) },
      });
      const snapshot = await tx.reportSnapshot.create({
        data: {
          reportId,
          snapshotDate,
          timezone: input.timeZone,
          runAsUserId: input.runAsUserId,
          frequency: input.frequency ?? null,
          savedAt: new Date(),
        },
      });
      await tx.reportSnapshotTile.createMany({ data: tiles.map((tile) => ({ ...tile, snapshotId: snapshot.id })) });
      await tx.reportSchedule.updateMany({ where: { reportId }, data: { missedInRow: 0, missNoticeAt: null } });
      if (input.planned) {
        const { schedule, nextRunAt } = input.planned;
        await tx.reportSchedule.updateMany({ where: unchanged(schedule), data: { nextRunAt } });
      }
    });
    return true;
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002") return false;
    throw err;
  }
}
