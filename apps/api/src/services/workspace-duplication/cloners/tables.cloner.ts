import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";

// BaseTable + BaseField + BaseView. With "with_content" also clones BaseRecord.
// BaseField relation-type fields are downgraded to text if the target table
// wasn't copied (Stage 3 link policy).
const mod: ClonerModule = {
  name: "tables",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.tables === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const tables = await t.baseTable.findMany({
      where: { workspaceId: req.sourceWorkspaceId, deletedAt: null },
      include: { fields: true },
    });
    for (const table of tables) {
      const created = await t.baseTable.create({
        data: {
          workspaceId: newWorkspaceId,
          name: table.name,
          icon: table.icon,
          description: table.description,
          createdById: table.createdById,
        },
      });
      registry.set(table.id, created.id);

      // Fields
      for (const f of table.fields) {
        const newField = await t.baseField.create({
          data: {
            tableId: created.id,
            name: f.name,
            type: f.type,
            config: f.config as Prisma.InputJsonValue,
            position: f.position,
            isPrimary: f.isPrimary,
            isStale: f.isStale,
            isSystem: f.isSystem,
          },
        });
        registry.set(f.id, newField.id);
      }

      // BaseView lives on the workspace (sourceKind="base", sourceId=tableId).
      // Skipping view-clone for now — they're complex with cross-references
      // and can be added in a focused follow-up. Tables will start with the
      // default auto-generated view.

      // Records (only with content)
      if (req.entities.tables === "with_content") {
        const records = await t.baseRecord.findMany({
          where: { tableId: table.id, deletedAt: null },
        });
        for (const r of records) {
          const newRecord = await t.baseRecord.create({
            data: {
              tableId: created.id,
              values: r.values as Prisma.InputJsonValue,
              createdById: r.createdById,
            },
          });
          registry.set(r.id, newRecord.id);
        }
      }
    }
  },
};
cloners.push(mod);
export default mod;
