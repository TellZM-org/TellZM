import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";

// Copies WorkspaceRole rows. Required for members and teams cloners that
// rewrite roleIds via the registry.
const mod: ClonerModule = {
  name: "roles",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.roles === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const rows = await t.workspaceRole.findMany({
      where: { workspaceId: req.sourceWorkspaceId },
    });
    for (const r of rows) {
      const created = await t.workspaceRole.create({
        data: {
          workspaceId: newWorkspaceId,
          name: r.name,
          description: r.description,
          isBuiltIn: r.isBuiltIn,
          capabilities: r.capabilities as Prisma.InputJsonValue,
        },
      });
      registry.set(r.id, created.id);
    }
  },
};
cloners.push(mod);
export default mod;
