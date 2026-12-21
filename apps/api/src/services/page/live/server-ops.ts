/**
 * Writers that are not editors, while a page may be open (spec 079, T014, T015).
 *
 * A block-service write (REST, assistant tools) of a page whose live document
 * this process holds is applied to that document, not to the rows: people on
 * the page see it at once and their unprojected typing is not overwritten. The
 * projection then stores it, and the write answers with the rows as before.
 *
 *  - Live document here: `applyServerOps` (registry) applies the operations
 *    outside any database transaction and waits for the pass that stores them.
 *    A `replace`, `delete` or `move` is preceded by a projection and a forced
 *    version snapshot, and followed by `page:notice` to the sockets whose cursor
 *    is in that block. If the document is reset or lost before the rows take the
 *    operation, the write is made once more, directly.
 *  - No live document here, but another process holds the page's fence: wait up
 *    to `LIVE_FENCE_WAIT_MS` for it to clear, then write directly; the holder's
 *    next projection sees the version change and resets (R-D8).
 *  - Otherwise: the direct write, exactly as before.
 *
 * A direct write that finds a live document of this process behind the rows
 * afterwards (one a join built meanwhile, or the one a lost write left) resets
 * it from the rows at once instead of waiting for its next pass to notice.
 */
import type { PrismaClient } from "@prisma/client";
import { currentWriteSource } from "./write-source.js";
import * as Y from "yjs";
import { applyServerOp, type ServerOp } from "@axon/page-doc";
import { recordSnapshot } from "../../entity-snapshot/entity-snapshot.service.js";
import { fenceHolder } from "./fence.js";
import {
  PendingWriteError,
  applyServerOps,
  currentLiveDeps,
  liveDocOf,
  projectNow,
  resetLiveDoc,
  socketsAt,
  whenSettled,
  writeOpaqueRows,
  type LiveDeps,
  type LiveDoc,
  type LivePlanner,
  type OpaqueInsert,
} from "./registry.js";

/** How long a writer waits for another process's fence before it writes rows directly (R-D8). */
export const LIVE_FENCE_WAIT_MS = 5_000;
const FENCE_POLL_MS = 200;

export type Actor = { id: string; name: string };

const NOTICE_KIND = { replace: "replaced", delete: "deleted", move: "moved" } as const;

/** The blocks an operation replaces, deletes or moves, with the notice each gets. */
function noticesOf(ops: ServerOp[]): Array<{ blockId: string; kind: "replaced" | "deleted" | "moved" }> {
  const out: Array<{ blockId: string; kind: "replaced" | "deleted" | "moved" }> = [];
  for (const op of ops) {
    if (op.op === "replace" || op.op === "delete" || op.op === "move") out.push({ blockId: op.blockId, kind: NOTICE_KIND[op.op] });
  }
  return out;
}

/** Whether the planner, run on a copy of the document now, would replace, delete or move a block. */
function destructive<T>(live: LiveDoc, plan: LivePlanner<T>): boolean {
  const ops: ServerOp[] = [];
  // A dry run on its own copy: `applyServerOps` runs the planner again inside its critical section.
  const probe = new Y.Doc();
  try {
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(live.ydoc));
    const planned = plan({
      ydoc: probe,
      apply: (op) => {
        const result = applyServerOp(probe, op, null);
        if (result.ok) ops.push(op);
        return result;
      },
    });
    return planned.commit && noticesOf(ops).length > 0;
  } finally {
    probe.destroy();
  }
}

/** pageId -> the forced version a writer of this process is recording for it. */
const forcedVersions = new Map<string, Promise<unknown>>();

/**
 * A forced version of the page before a destructive server write. Writers of
 * one page record them one at a time (a version's sequence is read, then
 * written); a write that still collides with another process is tried once more.
 */
async function forcedVersion(prisma: PrismaClient, pageId: string, authorId: string | null): Promise<void> {
  const source = currentWriteSource();
  const record = () => recordSnapshot(prisma, { entityType: "PAGE", entityId: pageId, source, authorId, force: true });
  const previous = forcedVersions.get(pageId) ?? Promise.resolve();
  const mine = previous.catch(() => undefined).then(async () => {
    try {
      await record();
    } catch {
      await record();
    }
  });
  forcedVersions.set(pageId, mine);
  try {
    await mine;
  } finally {
    if (forcedVersions.get(pageId) === mine) forcedVersions.delete(pageId);
  }
}

export type LiveWrite<T> =
  /** Not written through a live document: the caller writes rows directly. */
  | { status: "no_live_doc" }
  /** The planner refused: nothing was applied anywhere. */
  | { status: "refused"; value: T }
  /** In the document and stored in the rows (`version`: the page's `contentVersion`). */
  | { status: "applied"; value: T; version: number };

/**
 * Applies a planned server write to the live document of `pageId` held by this
 * process, if there is one (see the file comment). `"applied"` only once the
 * operations are in the document AND the pass that followed stored them;
 * a write the document lost before that answers `no_live_doc`, and the caller
 * makes it once through the direct path.
 */
export async function writePlanThroughLive<T>(
  deps: LiveDeps,
  pageId: string,
  plan: LivePlanner<T>,
  actor: { id: string | null; name: string },
): Promise<LiveWrite<T>> {
  const live = await liveDocOf(deps, pageId);
  if (!live) return { status: "no_live_doc" };

  if (destructive(live, plan)) {
    // What people typed so far goes into the rows, then into a version, before a block they may be in is replaced.
    await projectNow(deps, live);
    await forcedVersion(deps.prisma, pageId, actor.id);
  }

  const outcome = await applyServerOps(deps, live, actor.id, plan);
  if (outcome.status === "not_held") return { status: "no_live_doc" };
  if (outcome.status === "refused") return { status: "refused", value: outcome.value };

  // The operations are in the document (stored or not): people at those blocks are told.
  for (const { blockId, kind } of noticesOf(outcome.ops)) {
    const sockets = socketsAt(pageId, blockId).filter((socketId) => live.sockets.has(socketId));
    if (sockets.length > 0) deps.emitToSockets?.(pageId, sockets, "page:notice", { pageId, blockId, kind, actorName: actor.name });
  }
  // On the page, not stored yet: never "maybe stored" without saying so (R-D15); a later pass stores it.
  if (outcome.status === "pending") throw new PendingWriteError(pageId);
  if (!outcome.stored) return { status: "no_live_doc" };
  return { status: "applied", value: outcome.value, version: outcome.version };
}

/**
 * One server operation through the live document (contracts/api-changes.md §1).
 * `"no_live_doc"`: nothing of it is in a live document here; the caller writes
 * rows directly (also when a live document lost the operation before storing it).
 */
export async function writeThroughLive(deps: LiveDeps, pageId: string, op: ServerOp, actor: Actor): Promise<"applied" | "no_live_doc"> {
  const result = await writePlanThroughLive(deps, pageId, ({ apply }) => ({ commit: apply(op).ok, value: null }), actor);
  return result.status === "applied" ? "applied" : "no_live_doc";
}

/** Waits (up to `LIVE_FENCE_WAIT_MS`) while another process holds the page's fence. A Redis failure ends the wait. */
async function waitForForeignFence(deps: LiveDeps, pageId: string): Promise<void> {
  const deadline = Date.now() + LIVE_FENCE_WAIT_MS;
  for (;;) {
    let holder: string | null;
    try {
      holder = await fenceHolder(deps.redis, pageId);
    } catch {
      return;
    }
    if (holder === null || holder === deps.processId) return;
    const left = deadline - Date.now();
    if (left <= 0) return;
    await new Promise<void>((resolve) => setTimeout(resolve, Math.min(FENCE_POLL_MS, left)));
  }
}

/**
 * After a direct write: a live document of this process that is behind the rows
 * is rebuilt from them now. A pass or reset in flight finishes first (a pass
 * that meets the write resets the document itself): compared after, people get
 * no second, needless `page:reset`.
 */
async function resetIfBehind(deps: LiveDeps, pageId: string): Promise<void> {
  const live = await liveDocOf(deps, pageId);
  if (!live) return;
  await whenSettled(live);
  if ((await liveDocOf(deps, pageId)) !== live) return;
  const page = await deps.prisma.page.findUnique({ where: { id: pageId }, select: { contentVersion: true } });
  if (page && page.contentVersion !== live.projectedVersion) await resetLiveDoc(deps, pageId, "external");
}

async function actorOf(prisma: PrismaClient, actorId: string | null): Promise<{ id: string | null; name: string }> {
  if (actorId === null) return { id: null, name: "Someone" };
  const user = await prisma.user.findUnique({ where: { id: actorId }, select: { name: true } });
  return { id: actorId, name: user?.name?.trim() || "Someone" };
}

export type RoutedWrite<T, D> = { via: "live"; result: Exclude<LiveWrite<T>, { status: "no_live_doc" }> } | { via: "direct"; value: D };

/**
 * A write of rows the live document carries opaque (it holds only their ids):
 * `rows` are the rows `direct()` writes or creates, `insert` the opaque node
 * for a row it creates. See `writeOpaqueRows`.
 */
export type OpaqueRowsWrite = { opaqueRows: string[]; insert?: OpaqueInsert };

/**
 * The one way a block-service write reaches a page (T014; fix round 1 of phase
 * 7, C2): through the live document when this process holds one, otherwise
 * `direct()`. `plan`: the write as document operations. For rows the document
 * carries opaque (content kept as stored that the document cannot hold), an
 * `OpaqueRowsWrite`: `direct()` runs with the document held, and the document
 * is neither rebuilt nor reset. Only a write the document lost, or one that met
 * another writer's change of the rows, is made directly and resets it.
 */
export async function routeBlockWrite<T, D>(
  pageId: string,
  actorId: string | null,
  plan: LivePlanner<T> | OpaqueRowsWrite,
  direct: () => Promise<D>,
): Promise<RoutedWrite<T, D>> {
  const deps = currentLiveDeps();
  if (!deps) return { via: "direct", value: await direct() };

  const live = await liveDocOf(deps, pageId);
  if (live && typeof plan === "function") {
    const result = await writePlanThroughLive(deps, pageId, plan, await actorOf(deps.prisma, actorId));
    if (result.status !== "no_live_doc") return { via: "live", result };
    // Lost before the rows took it (or no longer held): made once more, directly, below.
  } else if (live && typeof plan !== "function") {
    const written = await writeOpaqueRows(deps, live, direct, { rows: plan.opaqueRows, insert: plan.insert });
    if (written.status === "written") return { via: "direct", value: written.value };
  } else {
    await waitForForeignFence(deps, pageId);
  }

  const value = await direct();
  await resetIfBehind(deps, pageId);
  return { via: "direct", value };
}

/**
 * A writer that changes rows of a page beside its live document: the page's
 * live document here is projected first, the write runs, and the document is
 * rebuilt from the rows (reason `external`), which discards what people typed
 * and had not had stored. Another process's fence is waited for as above.
 *
 * No writer uses it since fix round 1 of phase 7 (C2): every writer of block
 * rows goes through `routeBlockWrite`. A new caller must be listed with its
 * reason in `writers-through-live.test.ts`.
 */
export async function writeBesideLive<D>(pageIds: string[], direct: () => Promise<D>): Promise<D> {
  const deps = currentLiveDeps();
  if (!deps) return direct();
  const pages = [...new Set(pageIds)];
  // Another process's fences are waited for first; then the pages held here are projected together, right
  // before the write, so what people typed meanwhile is in the rows the write reads (fix round 1, m1).
  const held = await Promise.all(pages.map((pageId) => liveDocOf(deps, pageId)));
  await Promise.all(pages.map((pageId, i) => (held[i] ? undefined : waitForForeignFence(deps, pageId))));
  const lives = await Promise.all(pages.map((pageId) => liveDocOf(deps, pageId)));
  await Promise.all(lives.map((live) => (live ? projectNow(deps, live) : undefined)));
  const value = await direct();
  for (const pageId of pages) await resetIfBehind(deps, pageId);
  return value;
}
