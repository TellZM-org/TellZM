import type { Prisma } from "@prisma/client";
import { BLOCK_LOAD_ORDER } from "../../page/block-order.js";
import type { ClonerModule } from "../types.js";
import { cloners } from "../run.js";
import { createBlocksRaw } from "../../page/page-block.service.js";
import { copiedRows } from "../../page/document-rows.js";

// Page + PageBlock. Page hierarchy (parentPageId) remapped within the
// cloner; embed-style blocks referencing other entities are rewritten in
// Stage 3 by cross_links.cloner.
const mod: ClonerModule = {
  name: "pages",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.pages === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const pages = await t.page.findMany({
      where: { workspaceId: req.sourceWorkspaceId, deletedAt: null },
      include: { blocks: { orderBy: BLOCK_LOAD_ORDER } },
    });

    // First pass: create pages (no parent linkage yet)
    for (const p of pages) {
      const created = await t.page.create({
        data: {
          workspaceId: newWorkspaceId,
          title: p.title,
          icon: p.icon,
          coverImageUrl: p.coverImageUrl,
          status: p.status,
          properties: p.properties as Prisma.InputJsonValue,
          ownerId: p.ownerId,
          sortOrder: p.sortOrder,
        },
      });
      registry.set(p.id, created.id);

      // Blocks. "with_content" copies each block's content; "structure_only"
      // keeps the block and its props but not the content. Rows are copied as
      // stored: never refused for content the package does not recognise.
      if (req.entities.pages === "with_content" || req.entities.pages === "structure_only") {
        const withContent = req.entities.pages === "with_content";
        // With content, a paragraph row holding a whole document becomes its typed rows, as a page copy makes them (T107).
        const { rows, firstOf, split } = withContent ? copiedRows(p.blocks) : { rows: p.blocks, firstOf: p.blocks.map((_b, i) => i), split: false };
        const copies = await createBlocksRaw(
          t,
          created.id,
          rows.map((b, i) => ({
            type: b.type,
            ...(withContent ? { content: b.content } : {}),
            props: b.props,
            position: split ? i : b.position,
            direction: b.direction,
          })),
          req.actorId,
          { onUnrecognised: "keep" },
        );
        p.blocks.forEach((b, i) => registry.set(b.id, copies[firstOf[i]!]!.id));
      }
    }

    // Second pass: parent linkage
    for (const p of pages) {
      if (!p.parentPageId) continue;
      const newId = registry.get(p.id);
      const newParentId = registry.get(p.parentPageId);
      if (!newId || !newParentId) continue;
      await t.page.update({
        where: { id: newId },
        data: { parentPageId: newParentId },
      });
    }
  },
};
cloners.push(mod);
export default mod;
