/**
 * MCP tools for Entity Version History (feature: versions).
 *
 * Four tools, all delegating to the snapshot service so the MCP path observes
 * the same retention, pruning, debounce-bypass (`force: true`), pre-restore
 * safety snapshot, and socket emit behavior as the REST path.
 *
 * Authorization model (matches REST routes — see routes/versions.route.ts):
 *   1. WORKSPACE TENANCY — every entity must live in the caller's connection
 *      workspace (`ctx.connection.workspaceId`). A cross-workspace request
 *      throws "not found" (lower-cased so mcp-server.ts:316-322 maps it to
 *      the NOT_FOUND error code) — we deliberately leak no information about
 *      whether the id exists elsewhere.
 *   2. PER-ENTITY EDIT ACL — `checkEntityEditAccess(prisma, userId, type, id)`
 *      composes the per-entity-kind permission helpers (page ACL / whiteboard
 *      ACL / workflow workspace-membership). No edit right → "forbidden"
 *      (mapped to FORBIDDEN by mcp-server.ts); a page or board that is closed
 *      to the person → "not found", like a missing id (spec 086).
 *
 *      Per spec, the same ACL gates read AND write history operations — viewing
 *      history requires edit permission on the entity. This is more restrictive
 *      than typical read endpoints but is the design called out in routes/
 *      versions.route.ts.
 *
 * Scope choice: there is no dedicated `versions.*` scope in the fixed scope
 * union (`tools/types.ts:21-50`). Per task spec we gate reads on `pages.read`
 * and writes on `pages.write`. The per-entity ACL above does the actual
 * cross-entity authorization — the scope is a coarser gate that just controls
 * whether MCP-the-protocol may invoke these tools at all.
 */
import * as svc from "../../entity-snapshot/entity-snapshot.service.js";
import { checkEntityEditAccess } from "../../entity-snapshot/permissions.js";
import { ADAPTERS } from "../../entity-snapshot/adapters/index.js";
import type { ToolDefinition, ToolContext } from "./types.js";
import { stringArg, numberArg, boolArg } from "./types.js";
import type { EntityKind } from "@axon/shared-types";

const ENTITY_KINDS: readonly EntityKind[] = ["PAGE", "WHITEBOARD", "DIAGRAM", "WORKFLOW"];

function parseEntityKind(v: string | undefined): EntityKind | undefined {
  if (!v) return undefined;
  return (ENTITY_KINDS as readonly string[]).includes(v) ? (v as EntityKind) : undefined;
}

/**
 * Two-step authorization for an entity reference:
 *   (a) workspace tenancy — entity's workspace must match the connection's,
 *   (b) per-entity edit ACL — checkEntityEditAccess, the answer the REST routes give.
 *
 * Error strings are deliberately lowercase to match the MCP server's
 * string-matching error mapping:
 *   "not found" → NOT_FOUND, "forbidden" → FORBIDDEN.
 */
async function assertEntityAccess(
  ctx: ToolContext,
  entityType: EntityKind,
  entityId: string,
): Promise<void> {
  const entityWorkspaceId = await ADAPTERS[entityType].resolveWorkspaceId(ctx.prisma, entityId);
  if (!entityWorkspaceId || entityWorkspaceId !== ctx.connection.workspaceId) throw new Error("not found");
  const access = await checkEntityEditAccess(ctx.prisma, ctx.connection.userId, entityType, entityId);
  if (access !== "ALLOWED") throw new Error(access === "NOT_FOUND" ? "not found" : "forbidden");
}

export function getVersionsTools(_ctx: ToolContext): ToolDefinition[] {
  return [
    {
      name: "list_entity_versions",
      description:
        "List the version history (newest first) for an entity. Supports cursor pagination. " +
        "entityType ∈ {PAGE, WHITEBOARD, DIAGRAM, WORKFLOW}. Requires edit access on the entity.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: {
          entityType: { type: "string", enum: ["PAGE", "WHITEBOARD", "DIAGRAM", "WORKFLOW"] },
          entityId: { type: "string" },
          limit: { type: "number", minimum: 1, maximum: 100 },
          cursor: { type: "string" },
        },
        required: ["entityType", "entityId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const entityType = parseEntityKind(stringArg(args, "entityType"));
        const entityId = stringArg(args, "entityId");
        if (!entityType) throw new Error("entityType is required and must be one of PAGE, WHITEBOARD, DIAGRAM, WORKFLOW");
        if (!entityId) throw new Error("entityId is required");
        await assertEntityAccess(ctx, entityType, entityId);
        const limit = numberArg(args, "limit");
        const cursor = stringArg(args, "cursor");
        return svc.listSnapshots(ctx.prisma, {
          entityType,
          entityId,
          ...(limit !== undefined ? { limit } : {}),
          ...(cursor !== undefined ? { cursor } : {}),
        });
      },
    },

    {
      name: "get_entity_version",
      description:
        "Fetch a single snapshot's full payload by snapshotId. Returns the DTO plus the entity-specific payload (page blocks / whiteboard scene / workflow rules). Requires edit access on the underlying entity.",
      requiredScope: "pages.read",
      inputSchema: {
        type: "object",
        properties: { snapshotId: { type: "string" } },
        required: ["snapshotId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const snapshotId = stringArg(args, "snapshotId");
        if (!snapshotId) throw new Error("snapshotId is required");
        const snap = await ctx.prisma.entitySnapshot.findUnique({
          where: { id: snapshotId },
          select: { entityType: true, entityId: true, workspaceId: true },
        });
        // Workspace-mismatch is mapped to "not found" too — we don't reveal
        // whether the snapshot exists in some other workspace.
        if (!snap) throw new Error("not found");
        if (snap.workspaceId !== ctx.connection.workspaceId) throw new Error("not found");
        await assertEntityAccess(ctx, snap.entityType, snap.entityId);
        return svc.getSnapshot(ctx.prisma, snapshotId);
      },
    },

    {
      name: "create_entity_checkpoint",
      description:
        "Record an explicit named checkpoint of an entity's current state. Bypasses the debounce (force: true), source=MCP, label defaults to 'Checkpoint'. Set pinned=true to also pin the checkpoint so it survives retention pruning. Requires edit access on the entity.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: {
          entityType: { type: "string", enum: ["PAGE", "WHITEBOARD", "DIAGRAM", "WORKFLOW"] },
          entityId: { type: "string" },
          label: { type: "string" },
          pinned: { type: "boolean" },
        },
        required: ["entityType", "entityId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const entityType = parseEntityKind(stringArg(args, "entityType"));
        const entityId = stringArg(args, "entityId");
        if (!entityType) throw new Error("entityType is required and must be one of PAGE, WHITEBOARD, DIAGRAM, WORKFLOW");
        if (!entityId) throw new Error("entityId is required");
        await assertEntityAccess(ctx, entityType, entityId);
        const label = stringArg(args, "label");
        const pinned = boolArg(args, "pinned");

        const created = await svc.recordSnapshot(ctx.prisma, {
          entityType,
          entityId,
          source: "MCP",
          authorId: ctx.connection.userId,
          label: label ?? "Checkpoint",
          force: true,
        });
        if (created && pinned) {
          await svc.setSnapshotPinned(ctx.prisma, created.id, true);
        }
        return created;
      },
    },

    {
      name: "restore_entity_version",
      description:
        "Restore an entity to a past version. Three-step flow: (1) writes a pre-restore safety snapshot of the current state, (2) applies the target snapshot's payload, (3) records a new HEAD snapshot. The restore itself is undoable via the safety snapshot. Requires edit access on the entity.",
      requiredScope: "pages.write",
      inputSchema: {
        type: "object",
        properties: { snapshotId: { type: "string" } },
        required: ["snapshotId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const snapshotId = stringArg(args, "snapshotId");
        if (!snapshotId) throw new Error("snapshotId is required");
        const snap = await ctx.prisma.entitySnapshot.findUnique({
          where: { id: snapshotId },
          select: { entityType: true, entityId: true, workspaceId: true },
        });
        if (!snap) throw new Error("not found");
        if (snap.workspaceId !== ctx.connection.workspaceId) throw new Error("not found");
        await assertEntityAccess(ctx, snap.entityType, snap.entityId);
        return svc.restoreSnapshot(ctx.prisma, snapshotId, ctx.connection.userId);
      },
    },
  ];
}
