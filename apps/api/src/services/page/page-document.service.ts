/**
 * Writes of a whole page (spec 079, T016, T017).
 *
 *  - `replacePageBlocks`: version restore. The rows are replaced, then this
 *    process's live document of the page (if any) is rebuilt from them under a
 *    new epoch, and people on the page receive `page:reset` with the reason.
 *  - `rewritePageAndReset`: the same for a writer whose row change is not a
 *    replacement (a template upgrade appends the template's new blocks).
 *  - `saveDocument`: the editor's save when the live layer is off: the whole
 *    page, written only when the version it was read at is still the page's,
 *    and never while a live document of the page is in use (R-D14).
 */
import { randomUUID } from "node:crypto";
import { Prisma, type PrismaClient } from "@prisma/client";
import { BLOCK_ID_TAKEN, PAGE_LIVE_SESSION, PAGE_VERSION_CONFLICT, type SaveDocumentInput } from "@axon/shared-types";
import { fillerBudgetInHand, sharingFillers, type StoredBlock } from "@axon/page-doc";
import type { DetailedResult } from "../../lib/service-result.js";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import { recordSnapshot } from "../entity-snapshot/entity-snapshot.service.js";
import { BlockContentError, toBlockRow, type UnrecognisedPolicy } from "./page-block-row.js";
import { projectDocumentBlocks, replacePageBlocksRaw, type ProjectedBlock, type RawBlockInput } from "./page-block.service.js";
import { acquireFence, fenceHolder, releaseFence, type FenceOptions } from "./live/fence.js";
import {
  currentLiveDeps,
  dropIdleLiveDoc,
  getLiveDoc,
  liveDocOf,
  projectNow,
  resetLiveDoc,
  type LiveDeps,
} from "./live/registry.js";
import { newServerBlockId } from "./live/projection.js";
import { restoredRows } from "./document-rows.js";

/** A block of a whole-page replacement: a stored block, with the row columns a restore keeps. */
export type ReplacementBlock = StoredBlock & Pick<RawBlockInput, "parentBlockId" | "createdById" | "updatedById" | "createdAt">;

/**
 * Brings the rows up to the page's live document of this process (when there is
 * one), so what people typed is in the rows (and in a version) before a whole-page
 * write replaces it.
 */
export async function settleLiveDoc(deps: LiveDeps | null, pageId: string): Promise<void> {
  if (!deps) return;
  const live = await liveDocOf(deps, pageId);
  if (live) await projectNow(deps, live);
}

/**
 * Runs `write` (the rows of the page, in one transaction) and then rebuilds the
 * page's live document of this process from the rows, telling the room
 * `page:reset {reason}` with a new epoch. The document is projected first. A
 * live document of another process sees the version change at its next pass
 * and resets itself (reason `external`).
 */
export async function rewritePageAndReset(
  deps: LiveDeps | null,
  pageId: string,
  reason: "restore" | "upgrade",
  write: (tx: Prisma.TransactionClient) => Promise<void>,
  prisma: PrismaClient,
): Promise<void> {
  await settleLiveDoc(deps, pageId);
  await prisma.$transaction(write);
  if (deps) await resetLiveDoc(deps, pageId, reason);
}

/**
 * Replaces every block of a page (version restore) and resets the live
 * document (contracts/api-changes.md §1). Rows are written by
 * `replacePageBlocksRaw` with `keep`: a restored row is never refused or altered.
 * `alsoInTransaction` runs in the same transaction first (the restored title).
 */
export async function replacePageBlocks(
  deps: LiveDeps | null,
  pageId: string,
  blocks: ReplacementBlock[],
  actor: { id: string | null; name: string },
  reason: "restore" | "upgrade",
  opts: { prisma?: PrismaClient; alsoInTransaction?: (tx: Prisma.TransactionClient) => Promise<void>; onUnrecognised?: UnrecognisedPolicy } = {},
): Promise<void> {
  const prisma = opts.prisma ?? deps?.prisma;
  if (!prisma) throw new Error("replacePageBlocks: no database client");
  await rewritePageAndReset(
    deps,
    pageId,
    reason,
    async (tx) => {
      await opts.alsoInTransaction?.(tx);
      // A paragraph row holding a whole document is restored as its typed rows (T107).
      const rows = await restoredRows(tx, blocks, newServerBlockId);
      await replacePageBlocksRaw(
        tx,
        pageId,
        rows.map((block, index) => ({
          id: block.id,
          parentBlockId: block.parentBlockId ?? null,
          type: block.type,
          content: block.content,
          props: block.props,
          position: index + 1,
          direction: block.direction,
          createdById: block.createdById,
          updatedById: block.updatedById,
          createdAt: block.createdAt,
        })),
        actor.id,
        { onUnrecognised: opts.onUnrecognised ?? "keep" },
      );
    },
    prisma,
  );
}

// ─── The version-checked save (T017) ─────────────────────────

function fenceOptionsOf(deps: LiveDeps): FenceOptions {
  return {
    schedule:
      deps.schedule ??
      ((run, afterMs) => {
        const timer = setTimeout(run, afterMs);
        timer.unref();
        return () => clearTimeout(timer);
      }),
  };
}

const LIVE_SESSION = { error: PAGE_LIVE_SESSION, message: "The page is being edited live; reload it to edit" } as const;

/**
 * May the save write now? Not while people are on the page's live document
 * (here or in another process); a live document of this process nobody is on
 * is projected and dropped. Then the page's fence is taken for the save itself
 * (its holder is a token of this save), so no live document can be built while
 * the rows are written: a join meanwhile is told to retry. Returns the token to
 * release, or the refusal.
 */
async function claimForSave(deps: LiveDeps, pageId: string): Promise<{ token: string } | typeof LIVE_SESSION> {
  const live = getLiveDoc(pageId);
  if (live && live.sockets.size > 0) return LIVE_SESSION;
  let holder: string | null;
  try {
    holder = await fenceHolder(deps.redis, pageId);
  } catch {
    return LIVE_SESSION;
  }
  if (holder !== null && holder !== deps.processId) return LIVE_SESSION;
  if (!(await dropIdleLiveDoc(deps, pageId))) return LIVE_SESSION;
  const token = `save:${randomUUID()}`;
  return (await acquireFence(deps.redis, pageId, token, fenceOptionsOf(deps))) === "owned" ? { token } : LIVE_SESSION;
}

class SaveConflict extends Error {}
class SaveNotFound extends Error {}

/** The ids among `ids` that are rows of a page other than `pageId`. */
async function takenElsewhere(prisma: PrismaClient, pageId: string, ids: string[]): Promise<string[]> {
  if (ids.length === 0) return [];
  const rows = await prisma.pageBlock.findMany({ where: { id: { in: ids }, pageId: { not: pageId } }, select: { id: true } });
  const taken = new Set(rows.map((row) => row.id));
  return ids.filter((id) => taken.has(id));
}

/** R-D16: the ids are named, never where they are used. */
function blockIdTaken(blockIds: string[]): { error: typeof BLOCK_ID_TAKEN; message: string; details: { blockIds: string[] } } {
  return {
    error: BLOCK_ID_TAKEN,
    message: "Some blocks have ids that are already used elsewhere; give them new ids and save again",
    details: { blockIds },
  };
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002";
}

/**
 * The whole page as the editor holds it (`PUT /pages/:pageId/document`).
 * Written by the block service's document writer (`projectDocumentBlocks`):
 * under the page lock `baseVersion` is compared with `contentVersion`
 * (`PAGE_VERSION_CONFLICT`, nothing written), then rows are updated, created
 * and deleted to match, ids kept, positions 0..n-1, every row built with
 * `toBlockRow` in reject mode. The answer is the stored `contentVersion`, which
 * may have risen by more than one (R-D13).
 *
 * `{ id, opaque: true }` (R-D17): a row of this page the editor holds opaque is
 * kept as it is stored and only its position follows the document; an id that
 * is not a row of this page is ignored. A content block whose id is a row of
 * another page is refused before anything is written (`BLOCK_ID_TAKEN`,
 * R-D16), also when another page takes the id while the save runs.
 */
export async function saveDocument(
  prisma: PrismaClient,
  pageId: string,
  input: SaveDocumentInput,
  userId: string,
): Promise<DetailedResult<{ version: number }>> {
  // The content first: a block the row builder refuses means nothing is written.
  const blocks: ProjectedBlock[] = [];
  const contentIds: string[] = [];
  const seen = new Set<string>();
  // One request: one budget of filler cells for the blocks as they arrive (the rows are written as these blocks are).
  const fillers = fillerBudgetInHand();
  for (const [index, block] of input.blocks.entries()) {
    if (seen.has(block.id)) return { error: "VALIDATION_ERROR", message: `Duplicate block id at index ${index}` };
    seen.add(block.id);
    if ("opaque" in block) {
      // No server copy: kept when it is a row of this page, never created (see `OpaqueBlock`).
      blocks.push({ id: block.id, opaque: null });
      continue;
    }
    try {
      const row = sharingFillers(fillers, () =>
        toBlockRow({ id: block.id, type: block.type, content: block.content, props: block.props, direction: block.direction }, { onUnrecognised: "reject" }),
      );
      // The row goes with the block: it is stored as built here, not built again in the write's transaction (T076 C1).
      blocks.push({
        id: block.id,
        type: row.type,
        content: row.content,
        props: typeof row.props === "object" && row.props !== null && !Array.isArray(row.props) ? (row.props as Record<string, unknown>) : {},
        direction: row.direction === "ltr" || row.direction === "rtl" ? row.direction : "auto",
        row,
      });
      contentIds.push(block.id);
    } catch (error) {
      if (error instanceof BlockContentError) return { error: error.code, message: error.atIndex(index).message };
      throw error;
    }
  }

  const taken = await takenElsewhere(prisma, pageId, contentIds);
  if (taken.length > 0) return blockIdTaken(taken);

  const deps = currentLiveDeps();
  let claim: { token: string } | null = null;
  if (deps) {
    const answer = await claimForSave(deps, pageId);
    if ("error" in answer) return answer;
    claim = answer;
  }

  let version: number;
  try {
    const outcome = await projectDocumentBlocks(prisma, pageId, { expectedVersion: input.baseVersion, blocks, actorId: userId });
    if (outcome.status === "deleted") throw new SaveNotFound();
    if (outcome.status === "conflict") throw new SaveConflict();
    version = outcome.version;
  } catch (error) {
    if (error instanceof SaveConflict) return { error: PAGE_VERSION_CONFLICT, message: "The page changed since it was loaded" };
    if (error instanceof SaveNotFound) return { error: "NOT_FOUND", message: "Page not found" };
    if (error instanceof BlockContentError) return { error: error.code, message: error.message };
    if (isUniqueViolation(error)) {
      // Another page took an id between the check and the write: the same answer, the transaction rolled back.
      const raced = await takenElsewhere(prisma, pageId, contentIds);
      if (raced.length > 0) return blockIdTaken(raced);
    }
    throw error;
  } finally {
    if (deps && claim) await releaseFence(deps.redis, pageId, claim.token, fenceOptionsOf(deps));
  }

  fireAndForget(recordSnapshot(prisma, { entityType: "PAGE", entityId: pageId, source: "USER", authorId: userId }), "page-document:snapshot");
  return { data: { version } };
}
