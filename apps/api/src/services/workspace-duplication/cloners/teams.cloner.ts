import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";

// Team + TeamMember. Maps workspaceRoleId via the roles registry. If
// members cloner skipped a user (not in target Company), their TeamMember
// row in the new workspace is also skipped.
const mod: ClonerModule = {
  name: "teams",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.teams === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const teams = await t.team.findMany({
      where: { workspaceId: req.sourceWorkspaceId },
      include: { members: true },
    });
    for (const team of teams) {
      const newRoleId = team.roleId ? registry.get(team.roleId) : null;
      const created = await t.team.create({
        data: {
          workspaceId: newWorkspaceId,
          name: team.name,
          description: team.description,
          color: team.color,
          leadId: team.leadId,
          roleId: newRoleId ?? null,
        },
      });
      registry.set(team.id, created.id);
      if (req.entities.teams === "with_members") {
        for (const tm of team.members) {
          // Only attach members whose WorkspaceMember row exists in the new
          // workspace (i.e., wasn't skipped by the members cloner).
          const wm = await t.workspaceMember.findUnique({
            where: { workspaceId_userId: { workspaceId: newWorkspaceId, userId: tm.userId } },
          });
          if (!wm) continue;
          await t.teamMember.create({
            data: { teamId: created.id, userId: tm.userId },
          });
        }
      }
    }
  },
};
cloners.push(mod);
export default mod;
