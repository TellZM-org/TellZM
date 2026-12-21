import type { Prisma } from "@prisma/client";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";
import { readThumbnail, writeThumbnail } from "../../diagram/thumbnail-storage.service.js";

// Whiteboard + on-disk thumbnail copy. Always "with_content" (no
// structure-only). HomePage references are skipped since the new
// workspace's pages have their own ids.
const mod: ClonerModule = {
  name: "whiteboards",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.whiteboards === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const whiteboards = await t.whiteboard.findMany({
      where: { workspaceId: req.sourceWorkspaceId, deletedAt: null },
    });
    for (const wb of whiteboards) {
      const newWb = await t.whiteboard.create({
        data: {
          workspaceId: newWorkspaceId,
          kind: wb.kind,
          title: wb.title,
          scene: wb.scene as Prisma.InputJsonValue,
          ownerId: wb.ownerId,
        },
      });
      registry.set(wb.id, newWb.id);

      // Copy the on-disk thumbnail file (best-effort)
      try {
        const svg = await readThumbnail(wb.id);
        if (svg) await writeThumbnail(newWb.id, svg);
      } catch {
        // missing thumb is harmless
      }
    }
  },
};
cloners.push(mod);
export default mod;
