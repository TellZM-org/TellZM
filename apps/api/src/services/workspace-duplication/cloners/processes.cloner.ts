import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";

// ProcessTemplate skeleton. Tied 1:1 to Project via projectId (@unique on
// ProcessTemplate). We copy templates ONLY where the underlying project
// was also carried via the projects.cloner.
const mod: ClonerModule = {
  name: "processes",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.processes === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const templates = await t.processTemplate.findMany({
      where: { workspaceId: req.sourceWorkspaceId },
    });
    for (const tpl of templates) {
      const newProjectId = registry.get(tpl.projectId);
      if (!newProjectId) continue;
      const created = await t.processTemplate.create({
        data: {
          workspaceId: newWorkspaceId,
          projectId: newProjectId,
          cadence: tpl.cadence,
          cadenceFreeText: tpl.cadenceFreeText,
          ownerTeamId: tpl.ownerTeamId
            ? registry.get(tpl.ownerTeamId) ?? tpl.ownerTeamId
            : tpl.ownerTeamId,
          responsibleUserId: tpl.responsibleUserId,
          slaHours: tpl.slaHours,
        },
      });
      registry.set(tpl.id, created.id);
    }
  },
};
cloners.push(mod);
export default mod;
