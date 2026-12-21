/**
 * What a space role allows (spec 043 FR-009, spec 044 FR-020).
 *
 *   viewer, or a workspace member without a role — read, react, vote, follow
 *   contributor — also create entries, comment, tag and link; change an entry
 *                 they created or are assigned to; delete one they created
 *   manager     — everything: any entry, pins, fields, content types, roles
 *
 * Workspace owners and admins and the space's creator are managers.
 *
 * An entry is a record of the table behind the space, so it can also be reached
 * as a plain record (`/base-records`, the assistant's table tools). Those ways
 * in ask `spaceWriteRefusal`, which answers for a table that belongs to a space
 * and stays silent for any other table.
 */
import type { PrismaClient } from "@prisma/client";
import { maySpaceEntryBeDeletedBy, maySpaceEntryBeEditedBy } from "@axon/shared-types";
import type { FieldValue, SpaceRoleLevel, SpaceViewerAccessDTO } from "@axon/shared-types";
import { checkSpaceAccess, getUserRole } from "./space-role.service.js";

export type { SpaceRoleLevel };

export async function getSpaceViewerAccess(
  prisma: PrismaClient,
  spaceId: string,
  userId: string,
): Promise<SpaceViewerAccessDTO> {
  const role = await getUserRole(prisma, spaceId, userId);
  const canManage = role === "manager";
  const canContribute = canManage || role === "contributor";
  return {
    role: role === "viewer" || role === "contributor" || role === "manager" ? role : null,
    canContribute,
    canManage,
  };
}

/** One write to the table behind a space. */
export type SpaceWrite =
  /** A new entry, or something that hangs on an entry: a tag, a link. */
  | { kind: "contribute" }
  | { kind: "edit" | "delete"; entryIds: string[] }
  /** Fields, content types, rules, the table itself. */
  | { kind: "structure" };

const REFUSALS = {
  contribute: "You need the contributor role in this space to do this",
  edit: "You can only change entries you created or are assigned to",
  delete: "You can only delete entries you created",
  structure: "Only a manager of this space can do this",
} as const;

/** Why `userId` may not do `write` in this space, or null when they may. */
export async function spaceRoleRefusal(
  prisma: PrismaClient,
  space: { id: string; tableId: string },
  userId: string,
  write: SpaceWrite,
): Promise<string | null> {
  if (write.kind === "structure") {
    return (await checkSpaceAccess(prisma, space.id, userId, "manager")) ? null : REFUSALS.structure;
  }
  const access = await getSpaceViewerAccess(prisma, space.id, userId);
  if (access.canManage) return null;
  if (!access.canContribute) return REFUSALS.contribute;
  if (write.kind === "contribute" || write.entryIds.length === 0) return null;

  const [entries, userFields] = await Promise.all([
    // An id of another table is not found here and is refused like one of somebody else.
    prisma.baseRecord.findMany({
      where: { id: { in: write.entryIds }, tableId: space.tableId },
      select: { id: true, createdById: true, values: true },
    }),
    prisma.baseField.findMany({
      where: { tableId: space.tableId, type: "user", deletedAt: null },
      select: { id: true, type: true },
    }),
  ]);
  const allowed = new Set(
    entries
      .filter((entry) => {
        const own = { createdById: entry.createdById, values: (entry.values ?? {}) as Record<string, FieldValue> };
        return write.kind === "edit"
          ? maySpaceEntryBeEditedBy(access, own, userFields, userId)
          : maySpaceEntryBeDeletedBy(access, own, userId);
      })
      .map((entry) => entry.id),
  );
  return write.entryIds.every((id) => allowed.has(id)) ? null : REFUSALS[write.kind];
}

/** `spaceRoleRefusal` for a caller that only knows the table. Null for a table without a space. */
export async function spaceWriteRefusal(
  prisma: PrismaClient,
  tableId: string,
  userId: string,
  write: SpaceWrite,
): Promise<string | null> {
  const space = await prisma.space.findFirst({ where: { tableId }, select: { id: true, tableId: true } });
  return space ? spaceRoleRefusal(prisma, space, userId, write) : null;
}

/** The same for a record, in whichever table it stands. */
export async function spaceRecordWriteRefusal(
  prisma: PrismaClient,
  recordId: string,
  userId: string,
  kind: "contribute" | "edit" | "delete",
): Promise<string | null> {
  const record = await prisma.baseRecord.findUnique({ where: { id: recordId }, select: { tableId: true } });
  if (!record) return null;
  return spaceWriteRefusal(
    prisma,
    record.tableId,
    userId,
    kind === "contribute" ? { kind } : { kind, entryIds: [recordId] },
  );
}
