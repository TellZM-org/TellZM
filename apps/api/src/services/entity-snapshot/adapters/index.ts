/**
 * SnapshotAdapter — the per-entity interface the snapshot service uses
 * to read live state into a serializable payload and to write a payload
 * back into live state during a restore.
 *
 * Three concrete adapters exist (one per `EntityKind`):
 *   - pageAdapter      (PAGE)         — page.adapter.ts
 *   - whiteboardAdapter (WHITEBOARD/DIAGRAM)
 *   - workflowAdapter  (WORKFLOW)
 *
 * Contract notes for adapter authors:
 *   - `serialize` MUST return `null` (not throw) when the entity is missing
 *     or soft-deleted. The snapshot service treats `null` as "nothing to
 *     snapshot" and skips the row.
 *   - `apply` is always invoked inside a transaction. Adapters MUST NOT
 *     open their own transactions and MUST NOT emit socket events from
 *     within apply — emission is the caller's responsibility. An adapter
 *     with `restore` is restored through it instead (it opens its own
 *     transaction); `apply` stays its in-transaction form.
 *   - `resolveWorkspaceId` is used for permission checks and for routing
 *     snapshot rows to the correct workspace. It returns `null` for a
 *     missing entity (or a soft-deleted one — parity with `serialize`);
 *     callers treat that as 404.
 *
 * Note: when a single Prisma table backs multiple EntityKind values
 * (e.g., `Whiteboard.kind` distinguishes WHITEBOARD vs DIAGRAM but both
 * live in the same row), export two adapter instances from the same
 * module that share `serialize` / `apply` / `resolveWorkspaceId` helpers
 * and differ only in the `entityType` literal. The serialize function
 * should derive the payload's `entityType` from the row's runtime kind,
 * not from the calling adapter.
 */
import type { Prisma, PrismaClient } from "@prisma/client";
import type { EntityKind, SnapshotPayload } from "@axon/shared-types";

/**
 * Work an adapter's apply defers until its transaction has committed (a notice that must not go out for a write that
 * rolls back). The service runs it once the transaction is done, with the outer client.
 */
export type SnapshotAfterCommit = { afterCommit(prisma: PrismaClient): Promise<void> };

export type SnapshotAdapter<P extends SnapshotPayload = SnapshotPayload> = {
  entityType: EntityKind;
  serialize(prisma: PrismaClient, entityId: string): Promise<P | null>;
  /**
   * `outer` is the service's own client, for reads that must not run inside the write's transaction (a read-only
   * analysis that runs before the write). Adapters that do not need it ignore it.
   */
  /** `outer` is the service's own client, for reads an adapter must make outside the transaction (the workflow
   *  adapter's authority analysis). The entity-snapshot service always passes it. */
  apply(tx: Prisma.TransactionClient, entityId: string, payload: P, outer?: PrismaClient): Promise<SnapshotAfterCommit | void>;
  resolveWorkspaceId(prisma: PrismaClient, entityId: string): Promise<string | null>;
  /**
   * Optional. Brings the stored state up to date before a restore records its
   * pre-restore snapshot (a page: what people typed in its live document).
   */
  settle?(prisma: PrismaClient, entityId: string): Promise<void>;
  /**
   * Optional. Restores the payload in place of `apply`, when the restore has
   * more to do than its transaction (a page: reset its live document after
   * the commit). It opens its own transaction.
   */
  restore?(prisma: PrismaClient, entityId: string, payload: P, actorId: string): Promise<void>;
};

// ─── Adapter registry — EntityKind → adapter instance ──────────────────────
//
// Imports are placed below the interface so the type is in scope; the
// registry literal itself is the public entry point used by the snapshot
// service for dispatch.
//
// Note: WHITEBOARD and DIAGRAM map to DIFFERENT adapter instances. The two
// instances share their serialize/apply helpers but carry distinct
// `entityType` literals — see whiteboard.adapter.ts for the cross-kind
// invariant (payload's entityType comes from the row's runtime `kind`,
// not the calling adapter).
import { pageAdapter } from "./page.adapter.js";
import { whiteboardAdapter, diagramAdapter } from "./whiteboard.adapter.js";
import { workflowAdapter } from "./workflow.adapter.js";

// Each adapter is parameterized by its own payload variant
// (`SnapshotAdapter<PageSnapshotPayload>`, etc.). The registry erases that
// variance to the union-typed default `SnapshotAdapter<SnapshotPayload>`
// via a single-level `as SnapshotAdapter` cast — accepted by tsc because
// the default type parameter widens the constraint. The dispatcher (T7/T9)
// is responsible for routing the correct payload variant to each adapter
// at runtime; the registry never invokes `apply` directly with a
// mis-matched payload.
export const ADAPTERS: Record<EntityKind, SnapshotAdapter> = {
  PAGE: pageAdapter as SnapshotAdapter,
  WHITEBOARD: whiteboardAdapter as SnapshotAdapter,
  DIAGRAM: diagramAdapter as SnapshotAdapter,
  WORKFLOW: workflowAdapter as SnapshotAdapter,
};
