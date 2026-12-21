import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";

// Tag + TaskTag. Tag is unique per (workspaceId, name) so source/dest are
// naturally non-colliding.
const mod: ClonerModule = {
  name: "tags",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.tags === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const tags = await t.tag.findMany({ where: { workspaceId: req.sourceWorkspaceId } });
    for (const tag of tags) {
      const newTag = await t.tag.create({
        data: { workspaceId: newWorkspaceId, name: tag.name, color: tag.color },
      });
      registry.set(tag.id, newTag.id);
      const taggings = await t.taskTag.findMany({ where: { tagId: tag.id } });
      for (const tt of taggings) {
        const newTaskId = registry.get(tt.taskId);
        if (!newTaskId) continue;
        await t.taskTag.create({ data: { tagId: newTag.id, taskId: newTaskId } });
      }
    }
  },
};
cloners.push(mod);
export default mod;
