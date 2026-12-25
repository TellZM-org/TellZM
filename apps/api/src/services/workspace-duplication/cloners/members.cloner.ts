import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";
import { roleInCopy } from "./roles.cloner.js";

// Members rule (spec §8.5):
//   skip:        only the duplicator becomes OWNER
//   overlap_only: copy WorkspaceMembers whose user is an active CompanyMember
//                 of the target Company; skip the rest and add them to
//                 report.skippedMembers.
const mod: ClonerModule = {
  name: "members",
  async create(tx, req, registry, newWorkspaceId, report) {
    const t = tx as Prisma.TransactionClient;
    const workspaces = { sourceId: req.sourceWorkspaceId, copyId: newWorkspaceId };
    const asOwner = async () => ({
      role: "OWNER" as const,
      roleId: await roleInCopy(t, registry, workspaces, { role: "OWNER", roleId: null }),
    });

    if (req.entities.members === "skip") {
      // Caller becomes OWNER of the new workspace
      await t.workspaceMember.create({
        data: { workspaceId: newWorkspaceId, userId: req.actorId, isActive: true, ...(await asOwner()) },
      });
      return;
    }

    // overlap_only — deliberately not filtered to isActive: true, and this
    // is a considered choice, not an oversight:
    //
    // A globally archived user (admin/user-archival.service.ts's archiveUser)
    // is never recreated as a member of the new workspace, but not because
    // this query excludes them — it's the targetUserIds check below that
    // does it. archiveUser also flips the user's CompanyMember.isActive to
    // false, so they always fail `targetUserIds.has(sm.userId)` and land in
    // report.skippedMembers instead of being cloned. Filtering *this* query
    // to isActive: true would only make that skip silent (they'd never even
    // be considered, so they'd vanish from the skipped-members report too)
    // — strictly worse, not safer.
    //
    // A member who is merely workspace-deactivated (the
    // /workspaces/:id/members/:memberId/deactivate route — company
    // membership still active) DOES pass the targetUserIds check, and is
    // cloned with isActive: sm.isActive below — i.e. still deactivated in
    // the new workspace. Duplicating a workspace must not be a backdoor to
    // reactivate someone an admin deliberately deactivated.
    const sourceMembers = await t.workspaceMember.findMany({
      where: { workspaceId: req.sourceWorkspaceId },
    });
    const targetMembers = await t.companyMember.findMany({
      where: { companyId: req.targetCompanyId, isActive: true },
      select: { userId: true },
    });
    const targetUserIds = new Set(targetMembers.map((m) => m.userId));

    for (const sm of sourceMembers) {
      if (!targetUserIds.has(sm.userId)) {
        report.skippedMembers.push({ userId: sm.userId, reason: "not_in_target_company" });
        continue;
      }
      await t.workspaceMember.create({
        data: {
          workspaceId: newWorkspaceId,
          userId: sm.userId,
          role: sm.role,
          isActive: sm.isActive,
          roleId: await roleInCopy(t, registry, workspaces, sm),
        },
      });
    }

    // Always make sure the duplicator is at least an active member (OWNER)
    const actorAlready = await t.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: newWorkspaceId, userId: req.actorId } },
    });
    if (!actorAlready) {
      await t.workspaceMember.create({
        data: { workspaceId: newWorkspaceId, userId: req.actorId, isActive: true, ...(await asOwner()) },
      });
    } else if (actorAlready.role !== "OWNER") {
      await t.workspaceMember.update({
        where: { id: actorAlready.id },
        data: await asOwner(),
      });
    }
  },
};
cloners.push(mod);
export default mod;
