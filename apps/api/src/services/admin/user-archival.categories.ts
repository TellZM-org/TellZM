import type { Prisma, PrismaClient } from "@prisma/client";
import type { CategoryKey } from "./user-archival.types.js";

export type Tx = Prisma.TransactionClient | PrismaClient;

export type Category = {
  key: CategoryKey;
  /** How many items this user currently holds in this category. */
  count(tx: Tx, userId: string): Promise<number>;
  /**
   * Hand items to `toUserId`, but only where the item's workspace is in
   * `accessibleWorkspaceIds`. Returns how many moved. Anything outside that
   * set is deliberately left with the archived user — see "skip and report".
   */
  reassign(tx: Tx, userId: string, toUserId: string, accessibleWorkspaceIds: string[]): Promise<number>;
};

const inWs = (ids: string[]) => ({ in: ids });

export const CATEGORIES: Category[] = [
  {
    key: "tasks",
    async count(tx, userId) {
      // Task/Section/ChecklistItem/RoutineTask carry deletedAt (soft-delete,
      // feature 034) — excluded so a tombstone doesn't inflate the count.
      // ProcessChecklistItem/ProcessChecklistRunItem have no deletedAt column
      // (verified against schema.prisma) — no filter added there.
      const [a, b, c, d, e, f] = await Promise.all([
        tx.task.count({ where: { assigneeId: userId, deletedAt: null } }),
        tx.section.count({ where: { assigneeId: userId, deletedAt: null } }),
        tx.checklistItem.count({ where: { assigneeId: userId, deletedAt: null } }),
        tx.routineTask.count({ where: { assigneeId: userId, deletedAt: null } }),
        tx.processChecklistItem.count({ where: { assigneeId: userId } }),
        tx.processChecklistRunItem.count({ where: { assigneeId: userId } }),
      ]);
      return a + b + c + d + e + f;
    },
    async reassign(tx, userId, toUserId, ws) {
      const results = await Promise.all([
        tx.task.updateMany({
          where: { assigneeId: userId, workspaceId: inWs(ws), deletedAt: null },
          data: { assigneeId: toUserId },
        }),
        tx.section.updateMany({
          where: { assigneeId: userId, project: { workspaceId: inWs(ws) }, deletedAt: null },
          data: { assigneeId: toUserId },
        }),
        tx.checklistItem.updateMany({
          where: { assigneeId: userId, task: { workspaceId: inWs(ws) }, deletedAt: null },
          data: { assigneeId: toUserId },
        }),
        tx.routineTask.updateMany({
          where: { assigneeId: userId, routine: { workspaceId: inWs(ws) }, deletedAt: null },
          data: { assigneeId: toUserId },
        }),
        tx.processChecklistItem.updateMany({
          where: { assigneeId: userId, template: { workspaceId: inWs(ws) } },
          data: { assigneeId: toUserId },
        }),
        tx.processChecklistRunItem.updateMany({
          where: { assigneeId: userId, run: { workspaceId: inWs(ws) } },
          data: { assigneeId: toUserId },
        }),
      ]);
      return results.reduce((sum, r) => sum + r.count, 0);
    },
  },
  {
    key: "pages",
    // Page carries deletedAt (soft-delete, feature 034) — excluded.
    count: (tx, userId) => tx.page.count({ where: { ownerId: userId, deletedAt: null } }),
    async reassign(tx, userId, toUserId, ws) {
      const r = await tx.page.updateMany({
        where: { ownerId: userId, workspaceId: inWs(ws), deletedAt: null },
        data: { ownerId: toUserId },
      });
      return r.count;
    },
  },
  {
    key: "diagrams",
    // Whiteboard/WhiteboardFolder/DiagramFolder all carry deletedAt
    // (soft-delete, feature 034) — excluded.
    async count(tx, userId) {
      const [a, b, c] = await Promise.all([
        tx.whiteboard.count({ where: { ownerId: userId, deletedAt: null } }),
        tx.whiteboardFolder.count({ where: { ownerId: userId, deletedAt: null } }),
        tx.diagramFolder.count({ where: { ownerId: userId, deletedAt: null } }),
      ]);
      return a + b + c;
    },
    async reassign(tx, userId, toUserId, ws) {
      const results = await Promise.all([
        tx.whiteboard.updateMany({
          where: { ownerId: userId, workspaceId: inWs(ws), deletedAt: null },
          data: { ownerId: toUserId },
        }),
        tx.whiteboardFolder.updateMany({
          where: { ownerId: userId, workspaceId: inWs(ws), deletedAt: null },
          data: { ownerId: toUserId },
        }),
        tx.diagramFolder.updateMany({
          where: { ownerId: userId, workspaceId: inWs(ws), deletedAt: null },
          data: { ownerId: toUserId },
        }),
      ]);
      return results.reduce((sum, r) => sum + r.count, 0);
    },
  },
  {
    // ProjectMember has no deletedAt column (verified against schema.prisma)
    // — no filter needed.
    key: "projects",
    count: (tx, userId) => tx.projectMember.count({ where: { userId, role: "OWNER" } }),
    async reassign(tx, userId, toUserId, ws) {
      // ProjectMember has @@unique([projectId, userId]), so repointing userId
      // would violate the constraint whenever the recipient is already a member.
      // Instead: give the recipient OWNER, and leave the archived user's row
      // exactly as it is — it is the historical record of who used to own this,
      // and they have no access anyway once delisted.
      const owned = await tx.projectMember.findMany({
        where: { userId, role: "OWNER", project: { workspaceId: inWs(ws) } },
        select: { projectId: true },
      });
      for (const { projectId } of owned) {
        await tx.projectMember.upsert({
          where: { projectId_userId: { projectId, userId: toUserId } },
          create: { projectId, userId: toUserId, role: "OWNER" },
          update: { role: "OWNER" },
        });
      }
      return owned.length;
    },
  },
  {
    // Team has no deletedAt column (verified against schema.prisma) — no
    // filter needed.
    key: "teams",
    count: (tx, userId) => tx.team.count({ where: { leadId: userId } }),
    async reassign(tx, userId, toUserId, ws) {
      const r = await tx.team.updateMany({
        where: { leadId: userId, workspaceId: inWs(ws) },
        data: { leadId: toUserId },
      });
      return r.count;
    },
  },
  {
    // ProcessTemplate has no deletedAt column — it uses archivedAt instead,
    // a distinct lifecycle concept not requested here. No filter added.
    key: "processes",
    count: (tx, userId) => tx.processTemplate.count({ where: { responsibleUserId: userId } }),
    async reassign(tx, userId, toUserId, ws) {
      const r = await tx.processTemplate.updateMany({
        where: { responsibleUserId: userId, workspaceId: inWs(ws) },
        data: { responsibleUserId: toUserId },
      });
      return r.count;
    },
  },
  {
    // RoutineParticipant has no deletedAt column (verified against
    // schema.prisma) — no filter needed.
    key: "routines",
    count: (tx, userId) => tx.routineParticipant.count({ where: { userId } }),
    async reassign(tx, userId, toUserId, ws) {
      // Same @@unique([routineId, userId]) reasoning as projects: add the
      // recipient, never remove the archived user's row.
      const rows = await tx.routineParticipant.findMany({
        where: { userId, routine: { workspaceId: inWs(ws) } },
        select: { routineId: true, role: true },
      });
      for (const { routineId, role } of rows) {
        await tx.routineParticipant.upsert({
          where: { routineId_userId: { routineId, userId: toUserId } },
          create: { routineId, userId: toUserId, role },
          update: {},
        });
      }
      return rows.length;
    },
  },
];
