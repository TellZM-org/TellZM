import type { Prisma, PrismaClient } from "@prisma/client";
import type {
  ArchivalAuditAction,
  ArchivalAuditActor,
  ArchivalAuditListResponse,
  ArchivalAuditQuery,
  ArchiveAuditDetail,
  UnarchiveAuditDetail,
} from "@axon/shared-types";

export type Tx = Prisma.TransactionClient | PrismaClient;

export type AuditWriteInput = {
  action: ArchivalAuditAction;
  actor: ArchivalAuditActor;
  target: { id: string; email: string; name: string | null };
  detail: ArchiveAuditDetail | UnarchiveAuditDetail;
};

/**
 * Append an audit record. Called INSIDE the archive/un-archive transaction:
 * an unaudited archive is worse than a failed one, so if this throws the
 * whole operation rolls back. Records are never updated or deleted.
 */
export async function recordArchivalAudit(tx: Tx, input: AuditWriteInput): Promise<void> {
  await tx.userArchivalAudit.create({
    data: {
      action: input.action,
      actorUserId: input.actor.id,
      actorEmail: input.actor.email,
      actorName: input.actor.name,
      targetUserId: input.target.id,
      targetEmail: input.target.email,
      targetName: input.target.name,
      detail: input.detail as Prisma.InputJsonValue,
    },
  });
}

export type AuditWriter = typeof recordArchivalAudit;

/**
 * Filtered, paginated read of the audit trail, newest first. `count` uses
 * the same `where` as `findMany` so `meta.total` reflects the filtered set,
 * not the whole table — otherwise pagination controls would offer pages
 * that do not exist.
 */
export async function listArchivalAudit(
  prisma: PrismaClient,
  filters: ArchivalAuditQuery,
): Promise<ArchivalAuditListResponse> {
  const where: Prisma.UserArchivalAuditWhereInput = {
    ...(filters.actorUserId ? { actorUserId: filters.actorUserId } : {}),
    ...(filters.targetUserId ? { targetUserId: filters.targetUserId } : {}),
    ...(filters.action ? { action: filters.action } : {}),
    ...(filters.from || filters.to
      ? {
          createdAt: {
            ...(filters.from ? { gte: new Date(filters.from) } : {}),
            ...(filters.to ? { lte: new Date(filters.to) } : {}),
          },
        }
      : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.userArchivalAudit.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: filters.limit,
      skip: filters.offset,
    }),
    prisma.userArchivalAudit.count({ where }),
  ]);

  return {
    entries: rows.map((r) => ({
      id: r.id,
      action: r.action as ArchivalAuditAction,
      actorUserId: r.actorUserId,
      actorEmail: r.actorEmail,
      actorName: r.actorName,
      targetUserId: r.targetUserId,
      targetEmail: r.targetEmail,
      targetName: r.targetName,
      detail: r.detail as ArchiveAuditDetail | UnarchiveAuditDetail,
      createdAt: r.createdAt.toISOString(),
    })),
    meta: { total, limit: filters.limit, offset: filters.offset },
  };
}
