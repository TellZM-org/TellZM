import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";

// Form (structure-only or with_submissions). Slug is unique per workspace
// in DB layer; we append a short random suffix to be safe when source and
// dest workspaces aren't yet on the composite unique constraint.
const mod: ClonerModule = {
  name: "forms",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.forms === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const forms = await t.form.findMany({
      where: { workspaceId: req.sourceWorkspaceId, deletedAt: null },
    });
    for (const f of forms) {
      // Form is tied to a BaseTable. Remap via registry if the source's
      // table was copied; otherwise skip the form (no parent table to
      // hang it on in the new workspace).
      const newTableId = registry.get(f.tableId);
      if (!newTableId) continue;
      const newForm = await t.form.create({
        data: {
          workspaceId: newWorkspaceId,
          tableId: newTableId,
          slug: `${f.slug}-${Math.random().toString(36).slice(2, 6)}`,
          name: f.name,
          description: f.description,
          icon: f.icon,
          status: f.status,
          defaultLanguage: f.defaultLanguage,
          fields: (f.fields ?? {}) as Prisma.InputJsonValue,
          fieldMappings: (f.fieldMappings ?? {}) as Prisma.InputJsonValue,
          layout: (f.layout ?? []) as Prisma.InputJsonValue,
          settings: (f.settings ?? {}) as Prisma.InputJsonValue,
          createdById: f.createdById,
        },
      });
      registry.set(f.id, newForm.id);

      if (req.entities.forms === "with_submissions") {
        const subs = await t.formSubmission.findMany({ where: { formId: f.id } });
        for (const s of subs) {
          await t.formSubmission.create({
            data: {
              formId: newForm.id,
              submitterId: s.submitterId,
              values: s.values as Prisma.InputJsonValue,
              targetType: s.targetType,
              targetId: s.targetId,
            },
          });
        }
      }
    }
  },
};
cloners.push(mod);
export default mod;
