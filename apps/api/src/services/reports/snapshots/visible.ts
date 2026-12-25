import type { Prisma, PrismaClient } from "@prisma/client";
import type { ReportSnapshotTileStatus, WidgetConfig } from "@axon/shared-types";
import { getProjectAccess } from "../../project-access/index.js";
import { openTableIds, seesAllTables } from "../../base/table-access.js";

// The one rule for reading saved figures (spec 084, FR-001): a figure is shown when the viewer may see, now, every
// project and every data table it includes. A snapshot is calculated with the access of one person and read by others, so no saved figure
// may leave the API without passing through here. `snapshot-readers.guard.test.ts` watches over that.

export type SavedTile = {
  status: string;
  config: Prisma.JsonValue;
  value: number | null;
  data?: Prisma.JsonValue;
  scopeId: string | null;
};

export type VisibleTile<T extends SavedTile> = Omit<T, "status" | "config" | "value" | "data" | "scopeId"> & {
  status: ReportSnapshotTileStatus;
  /** Null when hidden. */
  config: WidgetConfig | null;
  value: number | null;
  data: Prisma.JsonValue;
};

/** Sources whose figures belong to projects. */
const PROJECT_SOURCES = new Set(["projects", "processes"]);

function asksProjects(config: WidgetConfig): boolean {
  return [config, ...(config.crossSourceConfigs ?? [])].some((source) => PROJECT_SOURCES.has(source.sourceKind));
}

/** The data tables a figure is calculated from: closed to guests (services/base/table-access.ts). */
function tablesOf(config: WidgetConfig): string[] {
  return [config, ...(config.crossSourceConfigs ?? [])].flatMap((source) =>
    source.sourceKind === "data_tables" && source.dataTableId ? [source.dataTableId] : [],
  );
}

export async function visibleTiles<T extends SavedTile>(
  db: PrismaClient,
  viewer: { viewerId: string; workspaceId: string },
  tiles: T[],
): Promise<Array<VisibleTile<T>>> {
  const access = await getProjectAccess(db, viewer.viewerId, viewer.workspaceId);
  // A table that is long gone is still a figure of the past, so members are not asked about single tables.
  const openTables = (await seesAllTables(db, viewer.viewerId, viewer.workspaceId))
    ? null
    : await openTableIds(db, viewer.viewerId, tiles.flatMap((tile) => tablesOf(tile.config as WidgetConfig)));
  const openScopes = access.all ? null : await scopesOpenTo(db, access.projectIds, tiles);

  return tiles.map((tile) => {
    const { scopeId, status, config: savedConfig, value, data, ...rest } = tile;
    const config = savedConfig as WidgetConfig;
    // A project figure whose list of projects is missing cannot be checked, so it stays hidden.
    const open =
      (openTables === null || tablesOf(config).every((id) => openTables.has(id))) &&
      (openScopes === null || (scopeId === null ? !asksProjects(config) : openScopes.has(scopeId)));
    // Whatever the state: "failed" can also tell something, such as a division by a figure that is zero.
    if (!open) return { ...rest, status: "hidden", config: null, value: null, data: null };
    return { ...rest, status: status as ReportSnapshotTileStatus, config, value, data: data ?? null };
  });
}

/** Each distinct list is read and checked once, however many days use it. */
async function scopesOpenTo(db: PrismaClient, projectIds: string[], tiles: SavedTile[]): Promise<Set<string>> {
  const ids = [...new Set(tiles.flatMap((tile) => tile.scopeId ?? []))];
  if (ids.length === 0) return new Set();
  const allowed = new Set(projectIds);
  const scopes = await db.reportSnapshotScope.findMany({ where: { id: { in: ids } }, select: { id: true, projectIds: true } });
  return new Set(scopes.filter((scope) => scope.projectIds.every((id) => allowed.has(id))).map((scope) => scope.id));
}
