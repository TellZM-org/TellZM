/**
 * What a live document holds that its rows do not, kept before the document is
 * reset (spec 079, fix round 2 of phases 10-11, R1).
 *
 * A reset rebuilds the document from the rows. When another writer changed the
 * rows (the projection meets a version it did not expect) or the document holds
 * content that cannot be stored, the typing since the last committed projection
 * is in no row; it may read "Saved" on people's screens (it is in the saved live
 * state, which the reset replaces). Before the reset, the document is stored as
 * a version of the page (source SYSTEM), so it can be read and restored from the
 * page's history, and the room is told where it went.
 *
 * Each top-level node becomes a block on its own: a node that cannot be stored
 * is left out and counted (`partial`); when none can, nothing is written
 * (`lost`). A database failure throws: the caller does not reset then, so the
 * saved live state is not replaced before the version is committed.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import * as Y from "yjs";
import { OPAQUE_BLOCK_TYPE, Y_FRAGMENT, nodeToBlock, yDocToDoc, type DocNode } from "@axon/page-doc";
import type { PageBlockDTO, PageSnapshotPayload } from "@axon/shared-types";
import { recordSnapshotPayload } from "../../entity-snapshot/entity-snapshot.service.js";
import { storableJson } from "../page-block-row.js";
import type { OpaqueRow } from "./projection.js";

/** `version`: everything kept; `partial`: some top-level blocks could not be; `lost`: none could, nothing written. */
export type KeptOutcome = "version" | "partial" | "lost";

/** The label of such a version in the page's history. */
export const KEPT_VERSION_LABEL = "Changes kept before the page was reloaded";

export async function keepUnprojectedChanges(
  prisma: PrismaClient,
  input: {
    pageId: string;
    workspaceId: string;
    ydoc: Y.Doc;
    opaqueRows: ReadonlyMap<string, OpaqueRow>;
    actorId: string | null;
    newId: () => string;
  },
): Promise<{ outcome: KeptOutcome; blocks: number; skipped: number }> {
  // The document as nodes; when it cannot be read whole, one top-level element at a time (what can be read is kept).
  let nodes: DocNode[];
  let unreadable = 0;
  try {
    nodes = yDocToDoc(input.ydoc).content ?? [];
  } catch {
    nodes = [];
    for (const element of input.ydoc.getXmlFragment(Y_FRAGMENT).toArray()) {
      const scratch = new Y.Doc();
      try {
        if (!(element instanceof Y.XmlElement) && !(element instanceof Y.XmlText)) throw new Error("not a block");
        scratch.getXmlFragment(Y_FRAGMENT).insert(0, [element.clone()]);
        nodes.push(...(yDocToDoc(scratch).content ?? []));
      } catch {
        unreadable += 1;
      } finally {
        scratch.destroy();
      }
    }
  }
  const page = await prisma.page.findUnique({ where: { id: input.pageId }, select: { title: true, ownerId: true } });
  if (!page) return { outcome: "lost", blocks: 0, skipped: nodes.length + unreadable };

  const ids = nodes.map((n) => (typeof n.attrs?.["blockId"] === "string" ? (n.attrs["blockId"] as string) : null)).filter((id): id is string => id !== null);
  const rows = ids.length === 0 ? [] : await prisma.pageBlock.findMany({ where: { pageId: input.pageId, id: { in: ids } } });
  const rowById = new Map(rows.map((r) => [r.id, r]));
  const now = new Date().toISOString();
  // The version's author (and the editor its blocks name) is a user who exists, or none (fix round 3, R3): a person
  // deleted since can neither sign it nor be written back by a restore of it.
  const author = input.actorId === null ? null : await prisma.user.findUnique({ where: { id: input.actorId }, select: { id: true } });
  const actor = author?.id ?? null;

  // What each node stores, read once; who signs it is decided at the write (below).
  const drafts: Array<{ id: string; type: string; content: unknown; props: Record<string, unknown>; direction: string }> = [];
  let skipped = unreadable;
  for (const node of nodes) {
    const id = typeof node.attrs?.["blockId"] === "string" && node.attrs["blockId"] !== "" ? (node.attrs["blockId"] as string) : input.newId();
    let block: { type: string; content: unknown; props: Record<string, unknown>; direction: string };
    try {
      if (node.type === "island" && node.attrs?.["blockType"] === OPAQUE_BLOCK_TYPE) {
        // A row the document carried without its content: the server's copy of it.
        const opaque = input.opaqueRows.get(id);
        if (!opaque) throw new Error("opaque row unknown");
        block = { type: opaque.type, content: opaque.content, props: isRec(opaque.props) ? opaque.props : {}, direction: opaque.direction };
      } else {
        const b = nodeToBlock({ ...node, attrs: { ...(node.attrs ?? {}), blockId: id } });
        block = { type: b.type, content: b.content, props: isRec(b.props) ? b.props : {}, direction: b.direction };
      }
    } catch {
      skipped += 1;
      continue;
    }
    // What jsonb refuses (U+0000, a lone surrogate) is made storable, as for rows (fix round 3, R3).
    drafts.push({ id, type: block.type, content: storableJson(block.content), props: storableJson(block.props), direction: block.direction });
  }
  if (drafts.length === 0) return { outcome: "lost", blocks: 0, skipped };

  const write = async (signedBy: string | null): Promise<void> => {
    const blocks: PageBlockDTO[] = drafts.map((draft, position) => {
      const row = rowById.get(draft.id);
      return {
        id: draft.id,
        pageId: input.pageId,
        parentBlockId: null,
        type: draft.type as PageBlockDTO["type"],
        content: draft.content,
        props: draft.props,
        position,
        direction: draft.direction,
        createdById: row?.createdById ?? signedBy ?? page.ownerId,
        updatedById: signedBy ?? row?.updatedById ?? null,
        createdAt: row?.createdAt.toISOString() ?? now,
        updatedAt: now,
      };
    });
    const payload: PageSnapshotPayload = { entityType: "PAGE", title: page.title, blocks };
    await recordSnapshotPayload(
      prisma,
      { entityType: "PAGE", entityId: input.pageId, workspaceId: input.workspaceId, source: "SYSTEM", authorId: signedBy, label: KEPT_VERSION_LABEL },
      payload,
    );
  };
  try {
    await write(actor);
  } catch (err) {
    // The author can be deleted between the existence check above and the insert (fix round 4, item 2): that
    // foreign key failure is no reason to lose the text. Once more with no author; whatever that write answers
    // stands (a foreign key refused again is not the author's).
    if (actor === null || !(err instanceof Prisma.PrismaClientKnownRequestError) || err.code !== "P2003") throw err;
    await write(null);
  }
  return { outcome: skipped > 0 ? "partial" : "version", blocks: drafts.length, skipped };
}

function isRec(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
