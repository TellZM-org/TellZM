/**
 * Tenancy guards for the Spaces MCP tools.
 *
 * An MCP connection is bound to ONE workspace (`ctx.connection.workspaceId`),
 * but the generic MCP gate (`assertMcpAccess`) only checks the CALLER — the
 * workspace switch, the user's role, revoked tools. It never asks whether the
 * space / entry / content type / pin a tool was handed actually belongs to that
 * workspace. The services underneath look rows up by id alone, so a handler that
 * forwards a caller-supplied id lets one workspace read, edit and delete
 * another's data. (The base-record tools always checked `table.workspaceId`;
 * these tools did not.)
 *
 * Every helper here is fail-closed and gives the SAME error for "no such row",
 * "deleted" and "someone else's row" — one query, one message — so the answer
 * never reveals whether a foreign id exists. Messages contain "not found" so the
 * MCP layer reports them as NOT_FOUND.
 *
 * Call the helper FIRST in a handler, before any service call, and use the row it
 * returns instead of doing a second unscoped lookup.
 */
import type { ToolContext } from "./types.js";
import { resolveReachableSpace } from "../../space/space-access.service.js";
import { spaceRoleRefusal, spaceWriteRefusal } from "../../space/space-permissions.service.js";
import type { SpaceWrite } from "../../space/space-permissions.service.js";

/** A live space of the connection's workspace. */
export async function assertSpaceInWorkspace(
  ctx: ToolContext,
  spaceId: string,
): Promise<{ id: string; tableId: string }> {
  const space = await ctx.prisma.space.findFirst({
    where: { id: spaceId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
    select: { id: true, tableId: true },
  });
  if (!space) throw new Error("Space not found");
  return space;
}

/** The space, if the connection's person still sees it; the answer is the one a missing space gets. */
export async function assertSpaceReadable(ctx: ToolContext, spaceId: string): Promise<{ id: string; tableId: string }> {
  const space = await assertSpaceInWorkspace(ctx, spaceId);
  if (!(await resolveReachableSpace(ctx.prisma, spaceId, ctx.connection.userId))) throw new Error("Space not found");
  return space;
}

/** The space, if the person's role in it covers `write`. Same rule as the web: space-permissions.service.ts. */
export async function assertSpaceWrite(
  ctx: ToolContext,
  spaceId: string,
  write: SpaceWrite,
): Promise<{ id: string; tableId: string }> {
  const space = await assertSpaceInWorkspace(ctx, spaceId);
  const refusal = await spaceRoleRefusal(ctx.prisma, space, ctx.connection.userId, write);
  if (refusal) throw new Error(`Forbidden: ${refusal}`);
  return space;
}

/** The same for a tool that names a table or a record; a table without a space passes. */
export async function assertTableWrite(ctx: ToolContext, tableId: string, write: SpaceWrite): Promise<void> {
  const refusal = await spaceWriteRefusal(ctx.prisma, tableId, ctx.connection.userId, write);
  if (refusal) throw new Error(`Forbidden: ${refusal}`);
}

export type EntryRow = { id: string; tableId: string; values: Record<string, unknown> };

/**
 * A live entry of a live space of the connection's workspace.
 *
 * One query, deliberately: the entry's table must be live and belong to the
 * workspace AND be a live space of it. A record id alone proves nothing about
 * tenancy, and a second round-trip for "is it a space" would make a foreign id
 * measurably slower than a missing one.
 */
export async function loadEntryInWorkspace(ctx: ToolContext, entryId: string): Promise<EntryRow> {
  const ws = ctx.connection.workspaceId;
  const record = await ctx.prisma.baseRecord.findFirst({
    where: {
      id: entryId,
      deletedAt: null,
      table: { workspaceId: ws, deletedAt: null, space: { is: { workspaceId: ws, deletedAt: null } } },
    },
    select: { id: true, tableId: true, values: true },
  });
  if (!record) throw new Error("Entry not found");
  return {
    id: record.id,
    tableId: record.tableId,
    values: (record.values ?? {}) as Record<string, unknown>,
  };
}

/** An entry whose space the connection's person still sees. */
export async function assertEntryReadable(ctx: ToolContext, entryId: string): Promise<EntryRow> {
  const entry = await loadEntryInWorkspace(ctx, entryId);
  const space = await ctx.prisma.space.findFirst({ where: { tableId: entry.tableId }, select: { id: true } });
  if (!space || !(await resolveReachableSpace(ctx.prisma, space.id, ctx.connection.userId))) {
    throw new Error("Entry not found");
  }
  return entry;
}

/** A content type of a live space of the connection's workspace. */
export async function assertContentTypeInWorkspace(
  ctx: ToolContext,
  contentTypeId: string,
): Promise<{ id: string; spaceId: string }> {
  const ct = await ctx.prisma.spaceContentType.findFirst({
    where: { id: contentTypeId, space: { workspaceId: ctx.connection.workspaceId, deletedAt: null } },
    select: { id: true, spaceId: true },
  });
  if (!ct) throw new Error("Content type not found");
  return ct;
}

/** A pin on a live space of the connection's workspace. */
export async function assertPinInWorkspace(
  ctx: ToolContext,
  pinId: string,
): Promise<{ id: string; spaceId: string; entryId: string }> {
  const pin = await ctx.prisma.spacePin.findFirst({
    where: { id: pinId, space: { workspaceId: ctx.connection.workspaceId, deletedAt: null } },
    select: { id: true, spaceId: true, entryId: true },
  });
  if (!pin) throw new Error("Pin not found");
  return pin;
}
