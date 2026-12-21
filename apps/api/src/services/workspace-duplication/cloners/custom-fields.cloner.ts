import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";

// CustomField + CustomFieldValue. Project + Task ids resolved through the
// registry (depends on projects.cloner running first — register-cloners.ts
// enforces order).
const mod: ClonerModule = {
  name: "custom_fields",
  async create(tx, req, registry) {
    if (req.entities.custom_fields === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const fields = await t.customField.findMany({
      where: { project: { workspaceId: req.sourceWorkspaceId, deletedAt: null } },
    });
    for (const f of fields) {
      const newProjectId = registry.get(f.projectId);
      if (!newProjectId) continue;
      const newField = await t.customField.create({
        data: {
          projectId: newProjectId,
          name: f.name,
          type: f.type,
          config: f.config as Prisma.InputJsonValue,
          sortOrder: f.sortOrder,
          isRequired: f.isRequired,
        },
      });
      registry.set(f.id, newField.id);
      const values = await t.customFieldValue.findMany({ where: { customFieldId: f.id } });
      for (const v of values) {
        const newTaskId = registry.get(v.taskId);
        if (!newTaskId) continue;
        await t.customFieldValue.create({
          data: {
            customFieldId: newField.id,
            taskId: newTaskId,
            value: v.value as Prisma.InputJsonValue,
          },
        });
      }
    }
  },
};
cloners.push(mod);
export default mod;
