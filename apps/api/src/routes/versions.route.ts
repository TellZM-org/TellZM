/**
 * REST routes for the entity version-history feature.
 *
 * Six endpoints, all polymorphic over the EntityKind axis:
 *
 *   GET    /:entityType/:entityId/versions             list (metadata only)
 *   GET    /:entityType/:entityId/versions/:snapshotId one (with payload)
 *   POST   /:entityType/:entityId/versions             explicit named checkpoint
 *   POST   /versions/:snapshotId/restore               atomic restore
 *   PATCH  /versions/:snapshotId                       rename or pin/unpin
 *   DELETE /versions/:snapshotId                       delete (rejects pinned)
 *
 * Auth model:
 *   401 — no `request.user`
 *   400 — :entityType not in {page, whiteboard, diagram, workflow}
 *   403 — actor lacks edit access (uses canEditEntity)
 *   404 — snapshot or entity not found
 *   409 — delete rejected because the snapshot is pinned or pre-restore
 */
import type { FastifyInstance } from "fastify";
import { z } from "zod";
import * as svc from "../services/entity-snapshot/entity-snapshot.service.js";
import { checkEntityEditAccess } from "../services/entity-snapshot/permissions.js";
import { success, error } from "../lib/response.js";
import { socketIdFrom } from "../lib/socket-id.js";
import { maskWorkflowPayloadSecrets } from "../lib/workflow/header-secrets.js";

// Querystring schema for the list endpoint. Coerces the raw query string
// `limit` into a finite positive integer (≤ 100); rejects NaN/Infinity/0/
// negative values up-front so they can't reach the service layer where
// `Math.min(Math.max(NaN, 1), 100)` would propagate NaN into Prisma `take`.
const listVersionsQuerySchema = z
  .object({
    limit: z.coerce.number().int().positive().max(100).optional(),
    cursor: z.string().min(1).optional(),
  })
  .strict();

const ENTITY_PARAM_VALUES = ["page", "whiteboard", "diagram", "workflow"] as const;
type EntityParam = (typeof ENTITY_PARAM_VALUES)[number];
type EntityKindUpper = "PAGE" | "WHITEBOARD" | "DIAGRAM" | "WORKFLOW";

function toEntityKind(s: string): EntityKindUpper | null {
  if (!ENTITY_PARAM_VALUES.includes(s as EntityParam)) return null;
  return s.toUpperCase() as EntityKindUpper;
}

export default async function versionsRoute(fastify: FastifyInstance) {
  // 1. GET /:entityType/:entityId/versions — list (metadata only)
  fastify.get<{
    Params: { entityType: string; entityId: string };
    Querystring: { limit?: string; cursor?: string };
  }>("/:entityType/:entityId/versions", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const entityType = toEntityKind(request.params.entityType);
    if (!entityType) return reply.status(400).send(error("BAD_REQUEST", "Invalid entityType"));
    const access = await checkEntityEditAccess(fastify.prisma, request.user.id, entityType, request.params.entityId);
    if (access === "NOT_FOUND") {
      return reply.status(404).send(error("NOT_FOUND", "Not found"));
    }
    if (access === "FORBIDDEN") {
      return reply.status(403).send(error("FORBIDDEN", "No edit access to this entity"));
    }
    // Soft-validate the querystring: invalid `limit` (NaN, non-numeric, ≤ 0,
    // > 100) falls back to undefined → service uses its 20-row default.
    // Cursor is passed through if it parses. We use `safeParse` rather than
    // 400-on-fail so a malformed `?limit=abc` doesn't crash a user's history
    // page — the spec keeps listSnapshots' own defaults as the safety net.
    const parsed = listVersionsQuerySchema.safeParse(request.query);
    const limit = parsed.success ? parsed.data.limit : undefined;
    const cursor = parsed.success ? parsed.data.cursor : undefined;
    const r = await svc.listSnapshots(fastify.prisma, {
      entityType,
      entityId: request.params.entityId,
      ...(limit !== undefined ? { limit } : {}),
      ...(cursor !== undefined ? { cursor } : {}),
    });
    return reply.send(success(r));
  });

  // 2. GET /:entityType/:entityId/versions/:snapshotId — one with payload
  fastify.get<{ Params: { entityType: string; entityId: string; snapshotId: string } }>(
    "/:entityType/:entityId/versions/:snapshotId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const entityType = toEntityKind(request.params.entityType);
      if (!entityType) return reply.status(400).send(error("BAD_REQUEST", "Invalid entityType"));
      const access = await checkEntityEditAccess(fastify.prisma, request.user.id, entityType, request.params.entityId);
      if (access === "NOT_FOUND") {
        return reply.status(404).send(error("NOT_FOUND", "Not found"));
      }
      if (access === "FORBIDDEN") {
        return reply.status(403).send(error("FORBIDDEN", "No edit access to this entity"));
      }
      // `expected` binds the snapshot to the entity in the URL: a snapshot of
      // another entity answers the same 404 as a missing one, so a snapshot id
      // can never be read through a different (readable) entity's route.
      const snap = await svc.getSnapshot(fastify.prisma, request.params.snapshotId, {
        entityType,
        entityId: request.params.entityId,
      });
      if (!snap) return reply.status(404).send(error("NOT_FOUND", "Snapshot not found"));
      // A workflow version holds web-call header values sealed; the read shows them masked (T126 item 2).
      const shown = snap.payload.entityType === "WORKFLOW" ? { ...snap, payload: maskWorkflowPayloadSecrets(snap.payload) } : snap;
      return reply.send(success(shown));
    },
  );

  // 3. POST /:entityType/:entityId/versions — explicit named checkpoint (forced)
  fastify.post<{
    Params: { entityType: string; entityId: string };
    Body: { label?: string; pinned?: boolean };
  }>("/:entityType/:entityId/versions", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const entityType = toEntityKind(request.params.entityType);
    if (!entityType) return reply.status(400).send(error("BAD_REQUEST", "Invalid entityType"));
    const access = await checkEntityEditAccess(fastify.prisma, request.user.id, entityType, request.params.entityId);
    if (access === "NOT_FOUND") {
      return reply.status(404).send(error("NOT_FOUND", "Not found"));
    }
    if (access === "FORBIDDEN") {
      return reply.status(403).send(error("FORBIDDEN", "No edit access to this entity"));
    }
    const created = await svc.recordSnapshot(fastify.prisma, {
      entityType,
      entityId: request.params.entityId,
      source: "USER",
      authorId: request.user.id,
      label: request.body?.label ?? "Checkpoint",
      force: true,
    });
    if (!created) return reply.status(404).send(error("NOT_FOUND", "Entity not found or soft-deleted"));
    // If pinning was requested, return the pinned-row DTO instead of the
    // freshly-created (unpinned) row so the client doesn't see `isPinned:
    // false` on a row it just asked to be pinned. Falls back to `created`
    // if the pin call returns null (row vanished mid-request).
    if (request.body?.pinned) {
      const pinned = await svc.setSnapshotPinned(fastify.prisma, created.id, true);
      return reply.status(201).send(success(pinned ?? created));
    }
    return reply.status(201).send(success(created));
  });

  // 4. POST /versions/:snapshotId/restore — atomic restore
  fastify.post<{ Params: { snapshotId: string } }>(
    "/versions/:snapshotId/restore",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const target = await fastify.prisma.entitySnapshot.findUnique({
        where: { id: request.params.snapshotId },
        select: { entityType: true, entityId: true },
      });
      if (!target) return reply.status(404).send(error("NOT_FOUND", "Snapshot not found"));
      const access = await checkEntityEditAccess(fastify.prisma, request.user.id, target.entityType, target.entityId);
      if (access === "NOT_FOUND") {
        return reply.status(404).send(error("NOT_FOUND", "Snapshot not found"));
      }
      if (access === "FORBIDDEN") {
        return reply.status(403).send(error("FORBIDDEN", "No edit access to this entity"));
      }
      try {
        const result = await svc.restoreSnapshot(
          fastify.prisma,
          request.params.snapshotId,
          request.user.id,
          socketIdFrom(request),
        );
        return reply.send(success(result));
      } catch (err) {
        // Map the two known throws from restoreSnapshot to structured error
        // codes. Unknown throws are logged server-side and surfaced as a
        // generic INTERNAL so `err.message` never leaks to the client.
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === "Snapshot not found") {
          return reply.status(404).send(error("NOT_FOUND", "Snapshot not found"));
        }
        if (msg.startsWith("Failed to capture post-restore snapshot")) {
          return reply.status(409).send(
            error(
              "CONFLICT",
              "Entity was deleted concurrently; restore could not capture a new HEAD snapshot",
            ),
          );
        }
        console.error("[versions.route] restore failed", {
          snapshotId: request.params.snapshotId,
          userId: request.user.id,
          err,
        });
        return reply.status(500).send(error("INTERNAL", "Internal error"));
      }
    },
  );

  // 5. PATCH /versions/:snapshotId — rename or pin/unpin
  //
  // When both `label` and `isPinned` are present we want the response to
  // reflect BOTH writes regardless of order. We run relabel-then-pin (so
  // the pin write happens last and snapshots the latest label), then if
  // both fields were touched we re-fetch via getSnapshot so the response
  // is guaranteed-consistent and not dependent on Prisma update-return
  // ordering between the two `prisma.update` calls.
  fastify.patch<{
    Params: { snapshotId: string };
    Body: { label?: string | null; isPinned?: boolean };
  }>("/versions/:snapshotId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const target = await fastify.prisma.entitySnapshot.findUnique({
      where: { id: request.params.snapshotId },
      select: { entityType: true, entityId: true },
    });
    if (!target) return reply.status(404).send(error("NOT_FOUND", "Snapshot not found"));
    const access = await checkEntityEditAccess(fastify.prisma, request.user.id, target.entityType, target.entityId);
    if (access === "NOT_FOUND") {
      return reply.status(404).send(error("NOT_FOUND", "Snapshot not found"));
    }
    if (access === "FORBIDDEN") {
      return reply.status(403).send(error("FORBIDDEN", "No edit access to this entity"));
    }
    const body = request.body ?? {};
    const didLabel = body.label !== undefined;
    const didPin = body.isPinned !== undefined;
    let row: Awaited<ReturnType<typeof svc.setSnapshotPinned>> | null = null;
    if (didLabel) {
      // label may be null (intentional clear) — pass as-is.
      row = await svc.relabelSnapshot(fastify.prisma, request.params.snapshotId, body.label as string | null);
    }
    if (didPin) {
      row = await svc.setSnapshotPinned(fastify.prisma, request.params.snapshotId, body.isPinned as boolean);
    }
    if (!row) return reply.status(404).send(error("NOT_FOUND", "Snapshot not found"));
    // When both writes happened, re-fetch to guarantee both fields are
    // reflected in the response. getSnapshot returns the same DTO shape
    // plus a `payload` key — strip it so the PATCH response stays
    // metadata-only (no need to ship the full snapshot blob on a rename).
    if (didLabel && didPin) {
      const fresh = await svc.getSnapshot(fastify.prisma, request.params.snapshotId);
      if (fresh) {
        // Drop the payload field — PATCH responses are metadata.
        const { payload: _payload, ...metadata } = fresh;
        return reply.send(success(metadata));
      }
    }
    return reply.send(success(row));
  });

  // 6. DELETE /versions/:snapshotId — rejects pinned + pre-restore
  fastify.delete<{ Params: { snapshotId: string } }>(
    "/versions/:snapshotId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const target = await fastify.prisma.entitySnapshot.findUnique({
        where: { id: request.params.snapshotId },
        select: { entityType: true, entityId: true },
      });
      if (!target) return reply.status(404).send(error("NOT_FOUND", "Snapshot not found"));
      const access = await checkEntityEditAccess(fastify.prisma, request.user.id, target.entityType, target.entityId);
      if (access === "NOT_FOUND") {
        return reply.status(404).send(error("NOT_FOUND", "Snapshot not found"));
      }
      if (access === "FORBIDDEN") {
        return reply.status(403).send(error("FORBIDDEN", "No edit access to this entity"));
      }
      try {
        await svc.deleteSnapshot(fastify.prisma, request.params.snapshotId);
        return reply.status(204).send();
      } catch (err) {
        // Map the two known throws from deleteSnapshot to a CONFLICT envelope
        // with a stable message. Unknown throws are logged server-side and
        // surfaced as a generic INTERNAL so `err.message` never leaks.
        const msg = err instanceof Error ? err.message : String(err);
        if (msg === "Cannot delete a pinned snapshot") {
          return reply.status(409).send(error("CONFLICT", "Cannot delete a pinned snapshot"));
        }
        if (msg === "Cannot delete a pre-restore safety snapshot") {
          return reply
            .status(409)
            .send(error("CONFLICT", "Cannot delete a pre-restore safety snapshot"));
        }
        console.error("[versions.route] delete failed", {
          snapshotId: request.params.snapshotId,
          userId: request.user.id,
          err,
        });
        return reply.status(500).send(error("INTERNAL", "Internal error"));
      }
    },
  );
}
