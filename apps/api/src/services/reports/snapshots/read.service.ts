import type { PrismaClient } from "@prisma/client";
import { REPORT_SNAPSHOT_YEARS } from "@axon/shared-types";
import type {
  ReportSnapshotDay,
  ReportSnapshotDaySummary,
  ReportSnapshotDaysQuery,
  ReportTileHistory,
  ReportTileHistoryQuery,
  WidgetType,
} from "@axon/shared-types";
import type { ServiceResult } from "../../../lib/service-result.js";
import { dateToDay, dayToDate } from "./due.js";
import { namesOf } from "./people.js";
import { fillNames, peopleIn } from "./strip.js";
import { visibleTiles } from "./visible.js";

// Reading saved figures (spec 084). The routes' guard has decided that the viewer may view the report; which figures
// they may see is decided by `visibleTiles`.

const NOT_FOUND = { error: "NOT_FOUND", message: "Not found" };

/** The saved days of a report, newest first. Holds no figure. */
export async function listDays(
  db: PrismaClient,
  reportId: string,
  query: ReportSnapshotDaysQuery,
): Promise<ReportSnapshotDaySummary[]> {
  const rows = await db.reportSnapshot.findMany({
    where: {
      reportId,
      tiles: { some: {} },
      ...(query.before ? { snapshotDate: { lt: dayToDate(query.before) } } : {}),
    },
    orderBy: { snapshotDate: "desc" },
    take: query.limit,
    select: { snapshotDate: true, savedAt: true },
  });
  return rows.map((row) => ({ day: dateToDay(row.snapshotDate), savedAt: row.savedAt.toISOString() }));
}

/** When figures of the report were last saved, by the schedule or by hand. */
export async function lastSavedAt(db: PrismaClient, reportId: string): Promise<Date | null> {
  const last = await db.reportSnapshot.findFirst({
    where: { reportId, tiles: { some: {} } },
    orderBy: { savedAt: "desc" },
    select: { savedAt: true },
  });
  return last?.savedAt ?? null;
}

/** The whole report as it was saved on a day. */
export async function getDay(
  db: PrismaClient,
  reportId: string,
  day: string,
  viewerId: string,
): Promise<ServiceResult<ReportSnapshotDay>> {
  const snapshot = await db.reportSnapshot.findUnique({
    where: { reportId_snapshotDate: { reportId, snapshotDate: dayToDate(day) } },
    include: {
      report: { select: { workspaceId: true, widgets: { where: { deletedAt: null }, select: { id: true } } } },
      tiles: { orderBy: [{ gridY: "asc" }, { gridX: "asc" }] },
    },
  });
  if (!snapshot || snapshot.tiles.length === 0) return NOT_FOUND;

  const tiles = await visibleTiles(db, { viewerId, workspaceId: snapshot.report.workspaceId }, snapshot.tiles);
  const names = await namesOf(db, tiles.flatMap((tile) => peopleIn(tile.data)));
  const present = new Set(snapshot.report.widgets.map((widget) => widget.id));

  return {
    data: {
      day,
      savedAt: snapshot.savedAt.toISOString(),
      timeZone: snapshot.timezone,
      tiles: tiles.map((tile) => ({
        widgetId: tile.widgetId,
        title: tile.title,
        widgetType: tile.widgetType as WidgetType,
        layout: { x: tile.gridX, y: tile.gridY, w: tile.gridW, h: tile.gridH },
        removed: !present.has(tile.widgetId),
        status: tile.status,
        ...(tile.status === "ok" ? { data: fillNames(tile.data, names) } : {}),
        ...(tile.config?.targetValue !== undefined ? { goal: tile.config.targetValue } : {}),
      })),
    },
  };
}

/** The saved values of one tile, oldest first, with the days on which their meaning changed. */
export async function getTileHistory(
  db: PrismaClient,
  reportId: string,
  widgetId: string,
  query: ReportTileHistoryQuery,
  viewerId: string,
): Promise<ServiceResult<ReportTileHistory>> {
  const report = await db.report.findUnique({
    where: { id: reportId },
    select: { workspaceId: true, widgets: { where: { id: widgetId, deletedAt: null }, select: { title: true } } },
  });
  if (!report) return NOT_FOUND;

  const rows = await db.reportSnapshotTile.findMany({
    where: {
      widgetId,
      snapshot: {
        reportId,
        snapshotDate: {
          ...(query.from ? { gte: dayToDate(query.from) } : {}),
          ...(query.to ? { lte: dayToDate(query.to) } : {}),
        },
      },
    },
    orderBy: { snapshot: { snapshotDate: "asc" } },
    select: {
      title: true,
      settingsKey: true,
      status: true,
      value: true,
      config: true,
      scopeId: true,
      snapshot: { select: { snapshotDate: true, runAsUserId: true, frequency: true } },
    },
  });
  const title = report.widgets[0]?.title ?? rows.at(-1)?.title;
  if (title === undefined) return NOT_FOUND;

  const tiles = await visibleTiles(db, { viewerId, workspaceId: report.workspaceId }, rows);
  const marks: ReportTileHistory["marks"] = [];
  rows.forEach((row, index) => {
    const previous = rows[index - 1];
    if (!previous) return;
    const day = dateToDay(row.snapshot.snapshotDate);
    if (row.settingsKey !== previous.settingsKey) marks.push({ day, kind: "settings" });
    if (row.snapshot.runAsUserId !== previous.snapshot.runAsUserId) marks.push({ day, kind: "access" });
  });

  return {
    data: {
      title,
      points: tiles.map((tile) => ({
        day: dateToDay(tile.snapshot.snapshotDate),
        status: tile.status,
        ...(tile.value !== null ? { value: tile.value } : {}),
        ...(tile.snapshot.frequency === "weekly" ? { weekly: true as const } : {}),
      })),
      marks,
      keptForYears: REPORT_SNAPSHOT_YEARS,
    },
  };
}
