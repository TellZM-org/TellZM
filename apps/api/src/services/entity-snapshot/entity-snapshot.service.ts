/**
 * Entity-snapshot service — central write path for the version-history feature.
 *
 * Responsibilities:
 *   1. Public entry point `recordSnapshot`: dispatch to the per-entity adapter,
 *      resolve workspaceId, and either write inline (`force: true`) or queue a
 *      debounced touch.
 *   2. Internal `writeSnapshot`: allocate the next sequence number, insert the
 *      EntitySnapshot row, and trigger background pruning.
 *   3. Internal `pruneOldSnapshots`: keep the latest N rows plus pinned + named
 *      user checkpoints + pre-restore safety + restore markers; drop the rest.
 *
 * Pattern parity:
 *   - Module-level singleton state for the debounce table is intentional and
 *     matches other long-lived services (e.g., the workflow event publisher, publishWorkflowEvents).
 *     The debounce table is lazily initialized on the first call so tests that
 *     never invoke the service don't allocate timers.
 *   - The flush callback wraps its body in try/catch and uses `console.error`
 *     so debounced failures surface in logs (T6 code-review carry-over).
 *   - Pruning is fire-and-forget inside the public write path to keep latency
 *     low. In production the 30s debounce gates writes, so concurrent prunes
 *     are extremely rare. The synthetic test flood (50+ forced writes in a
 *     tight loop) does expose the race, so each prune promise is tracked in
 *     `IN_FLIGHT_PRUNES` and tests use `__drainPrunesForTests()` to await the
 *     fleet before asserting on table state. Production semantics unchanged.
 */
import { Prisma, type PrismaClient } from "@prisma/client";
import type {
  EntityKind,
  EntitySnapshotDTO,
  EntitySnapshotWithPayloadDTO,
  SnapshotPayload,
  SnapshotSource,
} from "@axon/shared-types";
import { ADAPTERS } from "./adapters/index.js";
import { DebounceTable } from "./debounce.js";
import { publishWorkflowUpdated } from "../workflow/socket-emit.js";

const RETENTION_CAP: Record<EntityKind, number> = {
  PAGE: 50,
  WHITEBOARD: 30,
  DIAGRAM: 30,
  WORKFLOW: 100,
};

const QUIET_MS = 30_000;
const CEILING_MS = 5 * 60_000;

// Module state — initialized lazily on first recordSnapshot call.
let debounce: DebounceTable | null = null;
let prismaRef: PrismaClient | null = null;
const PENDING_INTENTS = new Map<string, { workspaceId: string; label: string | null }>();

// In-flight prune coroutines. Production uses fire-and-forget for low write
// latency; tests await `__drainPrunesForTests()` to assert on table state
// without racing concurrent prunes. The Set is keyed by promise identity so
// each prune's finalizer can self-remove without coordination.
const IN_FLIGHT_PRUNES = new Set<Promise<void>>();

// ─── Socket event emitter (injected from index.ts) ────────────────────────
//
// We use the "emitter slot" pattern instead of importing fastify directly into
// this service. `setSnapshotEmitter` is called once at server boot from
// `apps/api/src/index.ts` after the socket plugin has decorated
// `fastify.socketService`. Tests can install a spy emitter and reset it back
// to null in afterEach so spies don't leak across test files. When no emitter
// is installed (the test default, and on socket-less deployments) the writes
// proceed silently — emission is best-effort and never blocks the write path.

type SnapshotEmitter = (event: string, room: string, payload: unknown) => void;
let socketEmit: SnapshotEmitter | null = null;

/**
 * Wire the snapshot service's socket-event emitter. Called once at server
 * startup from `apps/api/src/index.ts` after the socket plugin has decorated
 * `fastify.socketService`. Tests use this to install a spy and reset to null.
 */
export function setSnapshotEmitter(fn: SnapshotEmitter | null): void {
  socketEmit = fn;
}

function initIfNeeded(prisma: PrismaClient): void {
  if (debounce) return;
  prismaRef = prisma;
  debounce = new DebounceTable({
    quietMs: QUIET_MS,
    ceilingMs: CEILING_MS,
    flush: async (entry) => {
      try {
        const intent = PENDING_INTENTS.get(entry.key);
        PENDING_INTENTS.delete(entry.key);
        if (!intent) return;
        const [entityType, entityId] = entry.key.split(":") as [EntityKind, string];
        await writeSnapshot(prismaRef!, {
          workspaceId: intent.workspaceId,
          entityType,
          entityId,
          source: entry.source,
          authorId: entry.authorId,
          label: intent.label ?? undefined,
        });
      } catch (err) {
        // T6 code review carry-over: log debounced flush failures instead of
        // swallowing them silently. Pattern matches publishWorkflowEvents (services/workflow/events.ts)
        // which uses console.error for service-level errors.
        console.error("[entity-snapshot] debounced flush failed", { key: entry.key, err });
      }
    },
  });
}

export type RecordSnapshotInput = {
  entityType: EntityKind;
  entityId: string;
  source: SnapshotSource;
  authorId: string | null;
  label?: string;
  force?: boolean;
};

export type SnapshotInsertResult = { id: string; sequence: number };

/**
 * Public entry point. Returns the inserted row on `force: true` (or null if the
 * entity is missing). Returns null on debounced calls — the actual write happens
 * later when the debounce fires.
 */
export async function recordSnapshot(
  prisma: PrismaClient,
  input: RecordSnapshotInput,
): Promise<SnapshotInsertResult | null> {
  initIfNeeded(prisma);
  const adapter = ADAPTERS[input.entityType];
  const workspaceId = await adapter.resolveWorkspaceId(prisma, input.entityId);
  if (!workspaceId) return null;

  const key = `${input.entityType}:${input.entityId}`;

  if (input.force) {
    // Forced snapshot supersedes any pending debounced one for this key.
    debounce!.clear(key);
    PENDING_INTENTS.delete(key);
    return writeSnapshot(prisma, { ...input, workspaceId });
  }

  // Debounced path
  PENDING_INTENTS.set(key, { workspaceId, label: input.label ?? null });
  debounce!.touch({ key, authorId: input.authorId, source: input.source });
  return null;
}

async function writeSnapshot(
  prisma: PrismaClient,
  input: RecordSnapshotInput & { workspaceId: string },
): Promise<SnapshotInsertResult | null> {
  const adapter = ADAPTERS[input.entityType];
  const payload = await adapter.serialize(prisma, input.entityId);
  if (!payload) return null; // entity missing or soft-deleted
  return insertSnapshot(prisma, input, payload);
}

/**
 * A version made from a payload the caller built, not from the stored entity
 * (spec 079, fix round 2 of phases 10-11, R1): a page's live document that is
 * about to be reset holds changes its rows do not, and they are kept as a
 * version of the page. Supersedes a pending debounced snapshot like a forced
 * one; throws when the database write fails.
 */
export async function recordSnapshotPayload(
  prisma: PrismaClient,
  input: { entityType: EntityKind; entityId: string; workspaceId: string; source: SnapshotSource; authorId: string | null; label?: string },
  payload: SnapshotPayload,
): Promise<SnapshotInsertResult> {
  initIfNeeded(prisma);
  const key = `${input.entityType}:${input.entityId}`;
  debounce!.clear(key);
  PENDING_INTENTS.delete(key);
  return insertSnapshot(prisma, input, payload);
}

/** Attempts at a sequence when another process takes the same one meanwhile. */
const SEQUENCE_ATTEMPTS = 5;

/** The tail of each entity's chain of version writes in this process: one runs at a time per entity. */
const WRITE_TURNS = new Map<string, Promise<unknown>>();

/** Runs `write` once every earlier write of the same entity in this process has finished. */
async function inTurn<T>(key: string, write: () => Promise<T>): Promise<T> {
  const before = WRITE_TURNS.get(key) ?? Promise.resolve();
  const mine = before.catch(() => undefined).then(write);
  WRITE_TURNS.set(key, mine);
  try {
    return await mine;
  } finally {
    if (WRITE_TURNS.get(key) === mine) WRITE_TURNS.delete(key);
  }
}

/** Whether an insert failed because the (entityType, entityId, sequence) it chose was taken. */
function isSequenceTaken(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2002";
}

async function insertSnapshot(
  prisma: PrismaClient,
  input: { entityType: EntityKind; entityId: string; workspaceId: string; source: SnapshotSource; authorId: string | null; label?: string },
  payload: SnapshotPayload,
): Promise<SnapshotInsertResult> {
  // The next sequence, monotonic per (entityType, entityId). Reading the highest and inserting one more is a race
  // between writers of the same entity (a live page's debounced flush, an assistant tool's version, the forced
  // version before a replace, a whiteboard's author-change flush): both read N and one insert failed on the unique
  // key, losing that version (spec 079 T084, finding 3). Writers of one entity in this process now take turns, and
  // a collision with another process (two API processes overlap during a deploy) reads again and retries. No schema
  // change.
  const row = await inTurn(`${input.entityType}:${input.entityId}`, async () => {
    for (let attempt = 1; ; attempt++) {
      const latest = await prisma.entitySnapshot.findFirst({
        where: { entityType: input.entityType, entityId: input.entityId },
        orderBy: { sequence: "desc" },
        select: { sequence: true },
      });
      try {
        return await prisma.entitySnapshot.create({
          data: {
            workspaceId: input.workspaceId,
            entityType: input.entityType,
            entityId: input.entityId,
            sequence: (latest?.sequence ?? 0) + 1,
            // The payload is a discriminated union over per-entity DTOs. Prisma's
            // strict `InputJsonValue` won't accept that union directly, so we
            // double-cast at this Json boundary — the one place a double-cast is
            // acceptable in production code (see CLAUDE.md §11).
            snapshot: payload as unknown as Prisma.InputJsonValue,
            source: input.source,
            label: input.label ?? null,
            authorId: input.authorId,
          },
          select: { id: true, sequence: true },
        });
      } catch (err) {
        if (!isSequenceTaken(err) || attempt >= SEQUENCE_ATTEMPTS) throw err;
      }
    }
  });

  // Fire-and-forget prune — keep latency low for the write path. We still
  // track the promise so tests can drain in-flight prunes deterministically
  // via __drainPrunesForTests() without changing production semantics.
  const prunePromise = pruneOldSnapshots(prisma, input.entityType, input.entityId).catch(
    (err) => {
      console.error("[entity-snapshot] prune failed", {
        entityType: input.entityType,
        entityId: input.entityId,
        err,
      });
    },
  );
  IN_FLIGHT_PRUNES.add(prunePromise);
  void prunePromise.finally(() => {
    IN_FLIGHT_PRUNES.delete(prunePromise);
  });

  // Broadcast snapshot:created to the workspace room. Best-effort — when no
  // emitter is wired (tests, socket-less deploys) this is a no-op.
  if (socketEmit) {
    socketEmit("snapshot:created", `workspace:${input.workspaceId}`, {
      entityType: input.entityType,
      entityId: input.entityId,
      snapshotId: row.id,
      source: input.source,
      authorId: input.authorId,
    });
  }

  return row;
}

/**
 * Retention pruning. Keep the latest `cap` snapshots PLUS:
 *   - isPinned = true
 *   - named user checkpoints (label set, NOT starting with "mcp:")
 *   - pre-restore safety snapshots (label starts with "pre-restore:")
 *   - restore markers (label starts with "restore:")
 *
 * Auto-snapshots (label IS NULL or label starts with "mcp:") are prunable.
 *
 * Atomicity: identifying the prunable rows and deleting them must observe a
 * single, consistent snapshot. The naive "findMany top-N → findMany NOT IN
 * top-N" pattern races against concurrent inserts: a new row inserted
 * between the two reads is missing from the keep set and gets mis-classified
 * as prunable, then deleted. We avoid the race by computing the prunable set
 * inside a single SQL statement with a correlated subquery so PostgreSQL's
 * snapshot isolation gives us a consistent view across the two pieces.
 */
async function pruneOldSnapshots(
  prisma: PrismaClient,
  entityType: EntityKind,
  entityId: string,
): Promise<void> {
  const cap = RETENTION_CAP[entityType];

  // Single-statement delete:
  //   DELETE FROM EntitySnapshot
  //   WHERE entityType = $1 AND entityId = $2 AND isPinned = false
  //     AND (label IS NULL OR label LIKE 'mcp:%')
  //     AND id NOT IN (
  //       SELECT id FROM EntitySnapshot
  //       WHERE entityType = $1 AND entityId = $2
  //       ORDER BY sequence DESC LIMIT $3
  //     );
  //
  // The subquery and the outer WHERE both run against the same MVCC snapshot,
  // so a row inserted concurrently is either visible to both or to neither —
  // it can't end up in the prunable set while missing from the keep set.
  await prisma.$executeRaw`
    DELETE FROM "EntitySnapshot"
    WHERE "entityType" = ${entityType}::"EntityKind"
      AND "entityId" = ${entityId}
      AND "isPinned" = false
      AND ("label" IS NULL OR "label" LIKE 'mcp:%')
      AND "id" NOT IN (
        SELECT "id" FROM "EntitySnapshot"
        WHERE "entityType" = ${entityType}::"EntityKind"
          AND "entityId" = ${entityId}
        ORDER BY "sequence" DESC
        LIMIT ${cap}
      )
  `;
}

// ─── Read & manage API ─────────────────────────────────────────────────────
//
// listSnapshots / getSnapshot / setSnapshotPinned / relabelSnapshot /
// deleteSnapshot — invoked by the REST + MCP layers for the version-history
// UI. All five return DTOs (or null on missing id) rather than Prisma rows so
// the API boundary doesn't leak Prisma types.

const SNAPSHOT_INCLUDE = {
  author: { select: { name: true } },
} satisfies Prisma.EntitySnapshotInclude;

type RowWithAuthor = Prisma.EntitySnapshotGetPayload<{ include: typeof SNAPSHOT_INCLUDE }>;

function toDTO(row: RowWithAuthor): EntitySnapshotDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    entityType: row.entityType,
    entityId: row.entityId,
    sequence: row.sequence,
    source: row.source,
    label: row.label,
    isPinned: row.isPinned,
    authorId: row.authorId,
    authorName: row.author?.name ?? null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** List snapshots for an entity, newest first, with cursor pagination. */
export async function listSnapshots(
  prisma: PrismaClient,
  opts: { entityType: EntityKind; entityId: string; limit?: number; cursor?: string },
): Promise<{ items: EntitySnapshotDTO[]; nextCursor: string | null }> {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const where: Prisma.EntitySnapshotWhereInput = {
    entityType: opts.entityType,
    entityId: opts.entityId,
  };
  if (opts.cursor) {
    const cursorRow = await prisma.entitySnapshot.findUnique({
      where: { id: opts.cursor },
      select: { createdAt: true, id: true },
    });
    if (cursorRow) {
      // Cursor + tiebreaker on id so pagination is stable when two rows share
      // createdAt (common in the synthetic test floods and in burst writes).
      where.OR = [
        { createdAt: { lt: cursorRow.createdAt } },
        { createdAt: cursorRow.createdAt, id: { lt: cursorRow.id } },
      ];
    }
  }
  const rows = await prisma.entitySnapshot.findMany({
    where,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: limit + 1,
    include: SNAPSHOT_INCLUDE,
  });
  const overflow = rows.length > limit;
  const items = (overflow ? rows.slice(0, limit) : rows).map(toDTO);
  const nextCursor = overflow ? items[items.length - 1]!.id : null;
  return { items, nextCursor };
}

/** Fetch a single snapshot with its full payload. When `expected` is given,
 * a snapshot belonging to a DIFFERENT entity answers null — the same "not
 * found" a missing id gets — so a snapshot id can never be read through
 * another entity's URL (spec 078 §4 versions hole: "Read any snapshot's full
 * contents"). */
export async function getSnapshot(
  prisma: PrismaClient,
  id: string,
  expected?: { entityType: EntityKind; entityId: string },
): Promise<EntitySnapshotWithPayloadDTO | null> {
  const row = await prisma.entitySnapshot.findUnique({
    where: { id },
    include: SNAPSHOT_INCLUDE,
  });
  if (!row) return null;
  if (
    expected &&
    (row.entityType !== expected.entityType || row.entityId !== expected.entityId)
  ) {
    return null;
  }
  // `snapshot` is stored as Prisma.JsonValue. The adapter contract guarantees
  // the shape matches SnapshotPayload (a discriminated union). We narrow at
  // this read boundary — the inverse of the InputJsonValue cast in writeSnapshot.
  return { ...toDTO(row), payload: row.snapshot as SnapshotPayload };
}

/** Toggle isPinned on a snapshot. Returns the updated DTO or null when missing. */
export async function setSnapshotPinned(
  prisma: PrismaClient,
  id: string,
  isPinned: boolean,
): Promise<EntitySnapshotDTO | null> {
  try {
    const row = await prisma.entitySnapshot.update({
      where: { id },
      data: { isPinned },
      include: SNAPSHOT_INCLUDE,
    });
    // Broadcast snapshot:pinned to the workspace room. Best-effort.
    if (socketEmit) {
      socketEmit("snapshot:pinned", `workspace:${row.workspaceId}`, {
        snapshotId: row.id,
        isPinned: row.isPinned,
      });
    }
    return toDTO(row);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") return null;
    throw err;
  }
}

/** Rename a snapshot's label. Pass null to clear. Returns DTO or null when missing. */
export async function relabelSnapshot(
  prisma: PrismaClient,
  id: string,
  label: string | null,
): Promise<EntitySnapshotDTO | null> {
  try {
    const row = await prisma.entitySnapshot.update({
      where: { id },
      data: { label },
      include: SNAPSHOT_INCLUDE,
    });
    // Broadcast snapshot:updated so peer clients can refresh the label
    // without a full refetch. Best-effort — no emitter, no emission.
    if (socketEmit) {
      socketEmit("snapshot:updated", `workspace:${row.workspaceId}`, {
        snapshotId: row.id,
        label: row.label,
      });
    }
    return toDTO(row);
  } catch (err) {
    if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === "P2025") return null;
    throw err;
  }
}

/**
 * Delete a snapshot. Refuses (throws Error) for pinned snapshots and
 * pre-restore safety snapshots. Returns silently for a missing id (no-op).
 */
export async function deleteSnapshot(prisma: PrismaClient, id: string): Promise<void> {
  const row = await prisma.entitySnapshot.findUnique({
    where: { id },
    // Also select workspaceId so we can broadcast snapshot:deleted to the
    // workspace room after the delete succeeds.
    select: { isPinned: true, label: true, workspaceId: true },
  });
  if (!row) return;
  if (row.isPinned) throw new Error("Cannot delete a pinned snapshot");
  if (row.label?.startsWith("pre-restore:"))
    throw new Error("Cannot delete a pre-restore safety snapshot");
  await prisma.entitySnapshot.delete({ where: { id } });
  // Broadcast snapshot:deleted so peer clients can drop the row from their
  // history list. Best-effort — no emitter, no emission.
  if (socketEmit) {
    socketEmit("snapshot:deleted", `workspace:${row.workspaceId}`, {
      snapshotId: id,
    });
  }
}

// ─── Restore ───────────────────────────────────────────────────────────────

export type RestoreSnapshotResult = {
  newSnapshot: SnapshotInsertResult;
};

/**
 * Restore an entity to a past version. Three-step flow:
 *   1. Force-record a pre-restore safety snapshot of the CURRENT state
 *      (source=SYSTEM, label="pre-restore:<targetId>") so the restore itself
 *      is undoable.
 *   2. Apply the target snapshot's payload via the per-entity adapter inside
 *      a single $transaction.
 *   3. Force-record a new USER snapshot of the RESTORED state with
 *      label="restore:from-seq-<targetSequence>". This row becomes the new
 *      HEAD of the version history.
 *
 * Atomicity boundary: only step 2 (the adapter.apply call) runs inside the
 * Prisma transaction. The safety snapshot (step 1) and the post-restore HEAD
 * (step 3) are independent top-level recordSnapshot calls — reasoning:
 *   - If step 2 fails, the transaction rolls back and the entity is
 *     untouched; the safety snapshot row from step 1 still exists but is
 *     harmless (it captured the live state that was never overwritten).
 *   - If step 3 fails, the restore itself already succeeded; the missing
 *     HEAD row is an observability concern, not a correctness issue. We
 *     surface that as a thrown Error so callers can decide whether to
 *     report it to the user.
 *
 * Throws `Error("Snapshot not found")` when `snapshotId` doesn't exist.
 * Throws a descriptive error if the post-restore snapshot fails (e.g., the
 * entity was hard-deleted concurrently — adapter.serialize returns null).
 */
export async function restoreSnapshot(
  prisma: PrismaClient,
  snapshotId: string,
  actorId: string,
  senderSocketId?: string,
): Promise<RestoreSnapshotResult> {
  const target = await prisma.entitySnapshot.findUnique({
    where: { id: snapshotId },
  });
  if (!target) throw new Error("Snapshot not found");

  const adapter = ADAPTERS[target.entityType];
  // 0. The stored state brought up to date first (a page's live document), so
  // the pre-restore snapshot holds what is on screen.
  await adapter.settle?.(prisma, target.entityId);

  // 1. Pre-restore safety snapshot of the current state. force=true bypasses
  // the debounce so the row is on disk before we mutate anything.
  await recordSnapshot(prisma, {
    entityType: target.entityType,
    entityId: target.entityId,
    source: "SYSTEM",
    authorId: actorId,
    label: `pre-restore:${snapshotId}`,
    force: true,
  });

  // 2. Apply target payload via the adapter inside a single transaction (or its own restore).
  // Json → typed-union boundary. `target.snapshot` is Prisma.JsonValue and
  // SnapshotPayload is a discriminated union over per-entity DTOs — the
  // adapter contract guarantees the runtime shape matches the entityType.
  // This is the inverse of the InputJsonValue cast in writeSnapshot (see
  // CLAUDE.md §11 Json-boundary carve-out).
  const payload = target.snapshot as unknown as SnapshotPayload;
  if (adapter.restore) await adapter.restore(prisma, target.entityId, payload, actorId);
  else {
    const afterCommit = await prisma.$transaction(async (tx) => {
      // The registry erases each adapter's payload variance to
      // `SnapshotAdapter<SnapshotPayload>` (see adapters/index.ts:64-69). The
      // dispatcher above picks the correct adapter for `target.entityType`,
      // so the payload variant matches the adapter at runtime; tsc can't see
      // that, hence this single `as any` at the call site. Variance is the
      // narrow justification — payload itself is already typed above.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return adapter.apply(tx, target.entityId, payload as any, prisma);
    });
    // Notices an adapter holds back until its write has committed (a workflow's approval requests).
    if (afterCommit) await afterCommit.afterCommit(prisma);
  }

  // 3. Record the new restored state as a USER snapshot. This is the new HEAD.
  const newSnap = await recordSnapshot(prisma, {
    entityType: target.entityType,
    entityId: target.entityId,
    source: "USER",
    authorId: actorId,
    label: `restore:from-seq-${target.sequence}`,
    force: true,
  });

  if (!newSnap) {
    throw new Error(
      "Failed to capture post-restore snapshot — entity may have been deleted concurrently",
    );
  }

  // Broadcast snapshot:restored to the workspace room. The two recordSnapshot
  // calls above already emitted their own snapshot:created events for the
  // pre-restore safety row + the post-restore HEAD row; this third event is
  // the high-level "the entity was restored" signal that UI uses to refetch.
  if (socketEmit) {
    socketEmit("snapshot:restored", `workspace:${target.workspaceId}`, {
      entityType: target.entityType,
      entityId: target.entityId,
      snapshotId: newSnap.id,
    });
  }
  if (target.entityType === "WHITEBOARD" || target.entityType === "DIAGRAM") await tellOpenEditors(prisma, target.entityId);
  // A workflow restore also changes the workflow's own screens (spec 080, T125); its rules were written by the adapter.
  if (target.entityType === "WORKFLOW") {
    publishWorkflowUpdated(target.workspaceId, target.entityId, senderSocketId);
  }

  return { newSnapshot: newSnap };
}

/** A board or diagram that is open somewhere shows the restored version, also for the person who restored it. */
async function tellOpenEditors(prisma: PrismaClient, whiteboardId: string): Promise<void> {
  if (!socketEmit) return;
  const board = await prisma.whiteboard.findUnique({ where: { id: whiteboardId }, select: { kind: true, scene: true, sceneRevision: true } });
  if (!board) return;
  const room = `whiteboard:${whiteboardId}`;
  if (board.kind === "diagram") {
    // Written as a whole, past the open editors: the same notice as after an assistant's write.
    socketEmit("whiteboard:drawio_resync", room, { whiteboardId, reason: "mcp_edit" });
    return;
  }
  socketEmit("whiteboard:scene_changed", room, {
    whiteboardId,
    delta: { kind: "scene_replaced", scene: board.scene },
    revision: board.sceneRevision,
  });
}

// ─── Test helpers ──────────────────────────────────────────────────────────

/** Reset module state. Tests only. */
export function __resetDebounceForTests(): void {
  debounce = null;
  prismaRef = null;
  PENDING_INTENTS.clear();
  // Defensive: the prior test's drain should have emptied this already. Clear
  // is cheap insurance against leaked promises from a failed-test scenario.
  IN_FLIGHT_PRUNES.clear();
  // Drop any leaked socket-emit spy from a prior test file. Each emitter test
  // also clears its own spy in afterEach, but this is belt-and-suspenders
  // against a failed test that throws before the cleanup runs.
  socketEmit = null;
}

/**
 * Run pruning synchronously for a given entity. Tests only — production code
 * relies on the fire-and-forget invocation inside `writeSnapshot`. Prefer
 * `__drainPrunesForTests` for the common "wait for the prune fleet to settle
 * before asserting" pattern; this helper is for tests that need to run an
 * extra pass after a manual mutation (e.g., setting `isPinned` via raw SQL).
 */
export async function __pruneForTests(
  entityType: EntityKind,
  entityId: string,
): Promise<void> {
  if (!prismaRef) return;
  await pruneOldSnapshots(prismaRef, entityType, entityId);
}

/**
 * Test-only: await every currently in-flight prune coroutine. We loop until
 * the set is empty because each `await` can hand control back to the event
 * loop and let an earlier-scheduled `writeSnapshot` complete, which in turn
 * schedules a new prune. Looping settles the entire fleet before returning.
 */
export async function __drainPrunesForTests(): Promise<void> {
  while (IN_FLIGHT_PRUNES.size > 0) {
    await Promise.allSettled(Array.from(IN_FLIGHT_PRUNES));
  }
}
