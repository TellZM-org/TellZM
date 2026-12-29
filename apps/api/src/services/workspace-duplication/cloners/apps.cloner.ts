import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";

// App + AppComponent + AppWire. AppInstanceRecord requires resolving
// component-bound primitive ids that may or may not have been carried, so
// it's deferred (entities.apps='with_instances' silently behaves as
// 'structure_only' until a follow-up adds instance remapping).
const mod: ClonerModule = {
  name: "apps",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.apps === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const apps = await t.app.findMany({
      where: { workspaceId: req.sourceWorkspaceId, deletedAt: null },
    });
    for (const app of apps) {
      const created = await t.app.create({
        data: {
          workspaceId: newWorkspaceId,
          slug: `${app.slug}-${Math.random().toString(36).slice(2, 6)}`,
          name: app.name,
          description: app.description,
          icon: app.icon,
          color: app.color,
          createdById: req.actorId,
          editScope: app.editScope,
          useScope: app.useScope,
        },
      });
      registry.set(app.id, created.id);

      // Components — remap primitiveId via the registry where possible
      const components = await t.appComponent.findMany({ where: { appId: app.id } });
      for (const c of components) {
        const remappedPrimitiveId = registry.get(c.primitiveId) ?? c.primitiveId;
        const newComp = await t.appComponent.create({
          data: {
            appId: created.id,
            kind: c.kind,
            primitiveId: remappedPrimitiveId,
            label: c.label,
            sortOrder: c.sortOrder,
            config: c.config as Prisma.InputJsonValue,
            createdByApp: c.createdByApp,
          },
        });
        registry.set(c.id, newComp.id);
      }

      // Wires — remap source/target component ids
      const wires = await t.appWire.findMany({ where: { appId: app.id } });
      for (const w of wires) {
        const newSource = w.sourceComponentId ? registry.get(w.sourceComponentId) ?? null : null;
        const newTarget = w.targetComponentId ? registry.get(w.targetComponentId) ?? null : null;
        await t.appWire.create({
          data: {
            appId: created.id,
            sourceComponentId: newSource,
            sourceEvent: w.sourceEvent,
            condition: (w.condition ?? undefined) as Prisma.InputJsonValue | undefined,
            targetComponentId: newTarget,
            targetAction: w.targetAction,
            actionConfig: w.actionConfig as Prisma.InputJsonValue,
            populatesInstancePointer: w.populatesInstancePointer,
            instancePointerField: w.instancePointerField,
            savedById: req.actorId,
          },
        });
      }
    }
  },
};
cloners.push(mod);
export default mod;
