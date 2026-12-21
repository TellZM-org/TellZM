/**
 * Feature 057 — scene mutation service.
 *
 * Granular shape/connection/group/layout mutations on a Whiteboard.scene.
 * Every mutation:
 *   1. Gates on canEditWhiteboard (caller responsibility — passed via ctx)
 *   2. Loads the current scene
 *   3. Applies the mutation
 *   4. Validates invariants (size cap, FK, group cycle)
 *   5. Persists + regenerates the thumbnail
 *   6. Returns a typed delta for the caller to broadcast over socket
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import type {
  Scene,
  Shape,
  ShapeId,
  Connection,
  ConnectionId,
  Group,
  GroupId,
  AddShapeInput,
  UpdateShapePatch,
  AddConnectionInput,
  UpdateConnectionPatch,
  AutoLayoutInput,
  AlignAxis,
  DistributeAxis,
  ZOrderOp,
  SceneDelta,
} from "@axon/shared-types";
import { randomUUID } from "node:crypto";
import {
  AddShapeInputSchema,
  UpdateShapePatchSchema,
  AddConnectionInputSchema,
  SceneSchema,
  checkSceneInvariants,
  DEFAULT_CONNECTION_STYLE,
} from "./shape-validation.js";
import { generateThumbnailSvg } from "./thumbnail.service.js";
import { writeThumbnail } from "./thumbnail-storage.service.js";
import { isImageNote, restoreImages } from "./scene-images.js";
import { runAutoLayout } from "./auto-layout.service.js";
import { canEditWhiteboard, getWhiteboardAccess } from "../../lib/whiteboard-permissions.js";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import { recordSnapshot } from "../entity-snapshot/entity-snapshot.service.js";
import type { EntityKind } from "@axon/shared-types";
import type { ServiceResult, ServiceErr } from "./whiteboard.service.js";

type Ctx = { userId: string };

// ─── Read scene ──────────────────────────────────────────────────

export async function getScene(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
): Promise<ServiceResult<Scene>> {
  const access = await getWhiteboardAccess(prisma, ctx.userId, whiteboardId);
  if (access === "NONE") return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  const wb = await prisma.whiteboard.findUnique({
    where: { id: whiteboardId },
    select: { scene: true, deletedAt: true },
  });
  if (!wb || wb.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  return { ok: true, data: wb.scene as unknown as Scene };
}

// ─── Persist helper ──────────────────────────────────────────────

async function persistScene(
  prisma: PrismaClient,
  whiteboardId: string,
  scene: Scene,
  ctx: Ctx,
  entityType: EntityKind,
  ifRevision?: number,
): Promise<{ ok: true; revision: number } | ServiceErr> {
  const violation = checkSceneInvariants(scene);
  if (violation) {
    return { ok: false, error: { code: violation.code, message: describeViolation(violation) } };
  }
  let revision: number;
  if (typeof ifRevision === "number") {
    // Optimistic-concurrency: apply ONLY if the scene hasn't moved since the
    // caller loaded revision `ifRevision`. Otherwise a stale full-scene export
    // (e.g. a browser tab that missed an MCP/peer write) would clobber newer
    // content — reject so the client reloads to truth instead.
    const res = await prisma.whiteboard.updateMany({
      where: { id: whiteboardId, sceneRevision: ifRevision },
      data: { scene: scene as unknown as Prisma.InputJsonValue, sceneRevision: { increment: 1 } },
    });
    if (res.count === 0) {
      return { ok: false, error: { code: "STALE_SCENE", message: "The diagram changed since you loaded it — reload to get the latest version." } };
    }
    revision = ifRevision + 1;
  } else {
    const updated = await prisma.whiteboard.update({
      where: { id: whiteboardId },
      data: { scene: scene as unknown as Prisma.InputJsonValue, sceneRevision: { increment: 1 } },
      select: { sceneRevision: true },
    });
    revision = updated.sceneRevision;
  }
  // Refresh the auto-generated wireframe thumbnail on disk. Best-effort:
  // a failed FS write must not roll back the scene save (which is the
  // load-bearing op). A stale thumbnail is a minor UX glitch.
  // Not for draw.io: the server cannot draw its XML, and "Empty whiteboard" would
  // take the place of the picture the editor sends.
  if (entityType !== "DIAGRAM") void writeThumbnail(whiteboardId, generateThumbnailSvg(scene)).catch(() => {});
  // Fire-and-forget debounced snapshot — captures the post-mutation state.
  fireAndForget(recordSnapshot(prisma, {
    entityType,
    entityId: whiteboardId,
    source: "USER",
    authorId: ctx.userId,
  }), "diagram:scene-snapshot");
  return { ok: true, revision };
}

function describeViolation(v: ReturnType<typeof checkSceneInvariants> & object): string {
  switch (v.code) {
    case "SCENE_TOO_LARGE":
      return `Scene exceeds 5MB cap (got ${v.size} bytes)`;
    case "IMAGE_TOO_LARGE":
      return `Image shape ${v.shapeId} exceeds 500KB cap (got ${v.size} bytes after decoding)`;
    case "CONNECTION_INVALID":
      return `Connection ${v.connectionId} references missing shape ${v.missingShapeId}`;
    case "GROUP_CYCLE":
      return `Group ${v.groupId} parent chain forms a cycle`;
    case "GROUP_MEMBER_MISSING":
      return `Group ${v.groupId} references missing shape ${v.shapeId}`;
  }
}

async function loadEditable(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
): Promise<ServiceResult<Scene>> {
  const editable = await canEditWhiteboard(prisma, ctx.userId, whiteboardId);
  if (!editable) return { ok: false, error: { code: "FORBIDDEN", message: "No edit access" } };
  const wb = await prisma.whiteboard.findUnique({
    where: { id: whiteboardId },
    select: { scene: true, deletedAt: true, kind: true },
  });
  if (!wb || wb.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  // Excalidraw shape/connection/group/layout ops only apply to kind=whiteboard.
  // Diagrams (drawio) use the dedicated drawio service; trying to add Excalidraw
  // shapes to a diagram would mutate fields the drawio editor never reads.
  if (wb.kind === "diagram") {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "This is a drawio diagram. Use the drawio tools (set_drawio_xml, append_drawio_page) instead of the Excalidraw shape API.",
      },
    };
  }
  return { ok: true, data: wb.scene as unknown as Scene };
}

// ─── Shape mutations ─────────────────────────────────────────────

function newShapeId(): ShapeId { return `shp_${randomUUID().replace(/-/g, "").slice(0, 16)}`; }
function newConnectionId(): ConnectionId { return `con_${randomUUID().replace(/-/g, "").slice(0, 16)}`; }
function newGroupId(): GroupId { return `grp_${randomUUID().replace(/-/g, "").slice(0, 16)}`; }

function buildShape(id: ShapeId, input: AddShapeInput, fallbackZ: number): Shape {
  const base = {
    id,
    groupIds: [],
    x: input.x,
    y: input.y,
    width: input.width,
    height: input.height,
    rotation: input.rotation ?? 0,
    zIndex: input.zIndex ?? fallbackZ,
    locked: input.locked ?? false,
    style: input.style,
  };
  switch (input.type) {
    case "rectangle": return { ...base, type: "rectangle", content: input.content };
    case "ellipse": return { ...base, type: "ellipse", content: input.content };
    case "diamond": return { ...base, type: "diamond", content: input.content };
    case "text": return { ...base, type: "text", content: input.content };
    case "stickyNote": return { ...base, type: "stickyNote", content: input.content, color: input.color };
    case "image": return { ...base, type: "image", imageData: input.imageData, alt: input.alt };
    case "freedraw": return { ...base, type: "freedraw", points: input.points };
    case "line": return { ...base, type: "line", points: input.points };
  }
}

export async function addShape(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  input: unknown,
): Promise<ServiceResult<{ delta: SceneDelta; shape: Shape }>> {
  const parsed = AddShapeInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]!.message } };
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as ServiceResult<{ delta: SceneDelta; shape: Shape }>;
  const scene = sceneRes.data;

  const maxZ = scene.shapes.reduce((m, s) => Math.max(m, s.zIndex), 0);
  const shape = buildShape(newShapeId(), parsed.data as AddShapeInput, maxZ + 1);
  const next: Scene = { ...scene, shapes: [...scene.shapes, shape] };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;

  return { ok: true, data: { delta: { kind: "shape_added", shape }, shape } };
}

export async function addShapesBatch(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  inputs: unknown[],
): Promise<ServiceResult<{ delta: SceneDelta; shapes: Shape[] }>> {
  if (!Array.isArray(inputs) || inputs.length === 0) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "shapes[] must be non-empty" } };
  }
  const parsed: AddShapeInput[] = [];
  for (let i = 0; i < inputs.length; i++) {
    const p = AddShapeInputSchema.safeParse(inputs[i]);
    if (!p.success) return { ok: false, error: { code: "VALIDATION_ERROR", message: `shapes[${i}]: ${p.error.issues[0]!.message}` } };
    parsed.push(p.data as AddShapeInput);
  }
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as ServiceResult<{ delta: SceneDelta; shapes: Shape[] }>;
  const scene = sceneRes.data;

  let maxZ = scene.shapes.reduce((m, s) => Math.max(m, s.zIndex), 0);
  const newShapes = parsed.map((p) => {
    maxZ += 1;
    return buildShape(newShapeId(), p, maxZ);
  });
  const next: Scene = { ...scene, shapes: [...scene.shapes, ...newShapes] };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;

  return { ok: true, data: { delta: { kind: "shapes_added", shapes: newShapes }, shapes: newShapes } };
}

export async function updateShape(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  shapeId: string,
  patch: unknown,
): Promise<ServiceResult<{ delta: SceneDelta; shape: Shape }>> {
  const parsed = UpdateShapePatchSchema.safeParse(patch);
  if (!parsed.success) return { ok: false, error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]!.message } };
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as ServiceResult<{ delta: SceneDelta; shape: Shape }>;
  const scene = sceneRes.data;

  const idx = scene.shapes.findIndex((s) => s.id === shapeId);
  if (idx === -1) return { ok: false, error: { code: "SHAPE_NOT_FOUND", message: `Shape ${shapeId} not found` } };
  const current = scene.shapes[idx]!;
  const merged: Shape = applyShapePatch(current, parsed.data as UpdateShapePatch);
  const nextShapes = [...scene.shapes];
  nextShapes[idx] = merged;
  const next: Scene = { ...scene, shapes: nextShapes };

  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;

  return { ok: true, data: { delta: { kind: "shape_updated", shapeId, patch: parsed.data as UpdateShapePatch }, shape: merged } };
}

function applyShapePatch(shape: Shape, patch: UpdateShapePatch): Shape {
  const next = { ...shape };
  if (patch.x !== undefined) next.x = patch.x;
  if (patch.y !== undefined) next.y = patch.y;
  if (patch.width !== undefined) next.width = patch.width;
  if (patch.height !== undefined) next.height = patch.height;
  if (patch.rotation !== undefined) next.rotation = patch.rotation;
  if (patch.zIndex !== undefined) next.zIndex = patch.zIndex;
  if (patch.locked !== undefined) next.locked = patch.locked;
  if (patch.groupIds !== undefined) next.groupIds = patch.groupIds;
  if (patch.style !== undefined) next.style = { ...shape.style, ...patch.style };
  if (patch.content !== undefined && "content" in next) (next as { content: string }).content = patch.content;
  if (patch.imageData !== undefined && next.type === "image" && !isImageNote(patch.imageData)) next.imageData = patch.imageData;
  if (patch.alt !== undefined && next.type === "image") next.alt = patch.alt;
  if (patch.points !== undefined && (next.type === "freedraw" || next.type === "line")) next.points = patch.points;
  if (patch.color !== undefined && next.type === "stickyNote") next.color = patch.color;
  return next;
}

export async function deleteShapes(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  shapeIds: string[],
): Promise<ServiceResult<{ delta: SceneDelta; droppedConnections: ConnectionId[]; skipped: Array<{ id: string; reason: string }> }>> {
  if (!Array.isArray(shapeIds) || shapeIds.length === 0) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "shapeIds[] must be non-empty" } };
  }
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as never;
  const scene = sceneRes.data;

  const existing = new Set(scene.shapes.map((s) => s.id));
  const toDelete: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  for (const id of shapeIds) {
    if (existing.has(id)) toDelete.push(id);
    else skipped.push({ id, reason: "not found" });
  }
  if (toDelete.length === 0) {
    return {
      ok: true,
      data: { delta: { kind: "shapes_deleted", shapeIds: [], droppedConnections: [] }, droppedConnections: [], skipped },
    };
  }

  const deletedSet = new Set(toDelete);
  const droppedConnections = scene.connections.filter((c) => deletedSet.has(c.fromShapeId) || deletedSet.has(c.toShapeId)).map((c) => c.id);
  const next: Scene = {
    ...scene,
    shapes: scene.shapes.filter((s) => !deletedSet.has(s.id)),
    connections: scene.connections.filter((c) => !droppedConnections.includes(c.id)),
    groups: scene.groups.map((g) => ({ ...g, shapeIds: g.shapeIds.filter((id) => !deletedSet.has(id)) })),
  };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;

  return {
    ok: true,
    data: {
      delta: { kind: "shapes_deleted", shapeIds: toDelete, droppedConnections },
      droppedConnections,
      skipped,
    },
  };
}

// ─── Connection mutations ────────────────────────────────────────

export async function addConnection(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  input: unknown,
): Promise<ServiceResult<{ delta: SceneDelta; connection: Connection }>> {
  const parsed = AddConnectionInputSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]!.message } };
  const data = parsed.data as AddConnectionInput;
  if (data.fromShapeId === data.toShapeId) {
    return { ok: false, error: { code: "CONNECTION_INVALID", message: "from and to shapes must be different" } };
  }

  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as never;
  const scene = sceneRes.data;

  const ids = new Set(scene.shapes.map((s) => s.id));
  if (!ids.has(data.fromShapeId)) return { ok: false, error: { code: "CONNECTION_INVALID", message: `fromShapeId ${data.fromShapeId} not found` } };
  if (!ids.has(data.toShapeId)) return { ok: false, error: { code: "CONNECTION_INVALID", message: `toShapeId ${data.toShapeId} not found` } };

  const conn: Connection = {
    id: newConnectionId(),
    fromShapeId: data.fromShapeId,
    toShapeId: data.toShapeId,
    label: data.label,
    arrowType: data.arrowType ?? "triangle",
    style: { ...DEFAULT_CONNECTION_STYLE, ...(data.style ?? {}) },
    waypoints: data.waypoints,
  };
  const next: Scene = { ...scene, connections: [...scene.connections, conn] };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;

  return { ok: true, data: { delta: { kind: "connection_added", connection: conn }, connection: conn } };
}

export async function updateConnection(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  connectionId: string,
  patch: unknown,
): Promise<ServiceResult<{ delta: SceneDelta; connection: Connection }>> {
  if (typeof patch !== "object" || patch === null) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "patch must be an object" } };
  }
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as never;
  const scene = sceneRes.data;

  const idx = scene.connections.findIndex((c) => c.id === connectionId);
  if (idx === -1) return { ok: false, error: { code: "CONNECTION_INVALID", message: `Connection ${connectionId} not found` } };
  const current = scene.connections[idx]!;
  const p = patch as Partial<Connection>;
  const merged: Connection = {
    ...current,
    ...(p.fromShapeId !== undefined ? { fromShapeId: p.fromShapeId } : {}),
    ...(p.toShapeId !== undefined ? { toShapeId: p.toShapeId } : {}),
    ...(p.label !== undefined ? { label: p.label } : {}),
    ...(p.arrowType !== undefined ? { arrowType: p.arrowType } : {}),
    ...(p.style !== undefined ? { style: { ...current.style, ...p.style } } : {}),
    ...(p.waypoints !== undefined ? { waypoints: p.waypoints } : {}),
  };
  const nextConns = [...scene.connections];
  nextConns[idx] = merged;
  const next: Scene = { ...scene, connections: nextConns };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;

  return { ok: true, data: { delta: { kind: "connection_updated", connectionId, patch: p as UpdateConnectionPatch }, connection: merged } };
}

export async function deleteConnections(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  connectionIds: string[],
): Promise<ServiceResult<{ delta: SceneDelta; skipped: Array<{ id: string; reason: string }> }>> {
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as never;
  const scene = sceneRes.data;
  const existing = new Set(scene.connections.map((c) => c.id));
  const toDelete: string[] = [];
  const skipped: Array<{ id: string; reason: string }> = [];
  for (const id of connectionIds) {
    if (existing.has(id)) toDelete.push(id);
    else skipped.push({ id, reason: "not found" });
  }
  if (toDelete.length === 0) {
    return { ok: true, data: { delta: { kind: "connection_deleted", connectionId: "" }, skipped } };
  }
  // Delete one at a time for clean delta semantics; if multiple, we still emit one combined event externally
  const next: Scene = { ...scene, connections: scene.connections.filter((c) => !toDelete.includes(c.id)) };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;
  return {
    ok: true,
    data: {
      delta: { kind: "connection_deleted", connectionId: toDelete[0]! },
      skipped,
    },
  };
}

// ─── Groups ──────────────────────────────────────────────────────

export async function addGroup(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  shapeIds: string[],
  parentGroupId: string | null,
): Promise<ServiceResult<{ delta: SceneDelta; groupId: string }>> {
  if (!Array.isArray(shapeIds) || shapeIds.length < 1) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "shapeIds[] required" } };
  }
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as never;
  const scene = sceneRes.data;

  const ids = new Set(scene.shapes.map((s) => s.id));
  for (const sid of shapeIds) {
    if (!ids.has(sid)) return { ok: false, error: { code: "SHAPE_NOT_FOUND", message: `Shape ${sid} not found` } };
  }
  if (parentGroupId && !scene.groups.some((g) => g.id === parentGroupId)) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: `parentGroupId ${parentGroupId} not found` } };
  }

  const group: Group = { id: newGroupId(), shapeIds: [...shapeIds], parentGroupId: parentGroupId ?? null };
  const memberSet = new Set(shapeIds);
  const next: Scene = {
    ...scene,
    groups: [...scene.groups, group],
    shapes: scene.shapes.map((s) => (memberSet.has(s.id) ? { ...s, groupIds: [...s.groupIds, group.id] } : s)),
  };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;
  return { ok: true, data: { delta: { kind: "group_added", group, affectedShapeIds: shapeIds }, groupId: group.id } };
}

export async function deleteGroup(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  groupId: string,
): Promise<ServiceResult<{ delta: SceneDelta }>> {
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as never;
  const scene = sceneRes.data;
  const group = scene.groups.find((g) => g.id === groupId);
  if (!group) return { ok: false, error: { code: "VALIDATION_ERROR", message: `Group ${groupId} not found` } };
  const affected = [...group.shapeIds];
  const next: Scene = {
    ...scene,
    groups: scene.groups.filter((g) => g.id !== groupId),
    shapes: scene.shapes.map((s) => ({ ...s, groupIds: s.groupIds.filter((g) => g !== groupId) })),
  };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;
  return { ok: true, data: { delta: { kind: "group_deleted", groupId, affectedShapeIds: affected } } };
}

// ─── Layout helpers ──────────────────────────────────────────────

export async function autoLayout(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  input: AutoLayoutInput,
): Promise<ServiceResult<{ delta: SceneDelta; warnings: string[] }>> {
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as never;
  const scene = sceneRes.data;

  const targetIds = input.shapeIds && input.shapeIds.length > 0 ? new Set(input.shapeIds) : new Set(scene.shapes.map((s) => s.id));
  const subset = scene.shapes.filter((s) => targetIds.has(s.id));
  if (subset.length === 0) {
    return { ok: true, data: { delta: { kind: "shapes_repositioned", positions: [] }, warnings: [] } };
  }
  const subsetConnections = scene.connections.filter((c) => targetIds.has(c.fromShapeId) && targetIds.has(c.toShapeId));
  const { positions, warnings } = await runAutoLayout(subset, subsetConnections, input);

  const posMap = new Map(positions.map((p) => [p.id, p]));
  const next: Scene = {
    ...scene,
    shapes: scene.shapes.map((s) => {
      const p = posMap.get(s.id);
      return p ? { ...s, x: p.x, y: p.y } : s;
    }),
  };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;
  return { ok: true, data: { delta: { kind: "shapes_repositioned", positions }, warnings } };
}

export async function alignShapes(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  shapeIds: string[],
  alignment: AlignAxis,
): Promise<ServiceResult<{ delta: SceneDelta }>> {
  if (shapeIds.length < 2) return { ok: false, error: { code: "VALIDATION_ERROR", message: "Need at least 2 shapes to align" } };
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as never;
  const scene = sceneRes.data;
  const targets = scene.shapes.filter((s) => shapeIds.includes(s.id));
  if (targets.length !== shapeIds.length) {
    return { ok: false, error: { code: "SHAPE_NOT_FOUND", message: "One or more shape ids not found" } };
  }
  const positions = computeAlignedPositions(targets, alignment);
  const posMap = new Map(positions.map((p) => [p.id, p]));
  const next: Scene = {
    ...scene,
    shapes: scene.shapes.map((s) => {
      const p = posMap.get(s.id);
      return p ? { ...s, x: p.x, y: p.y } : s;
    }),
  };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;
  return { ok: true, data: { delta: { kind: "shapes_repositioned", positions } } };
}

function computeAlignedPositions(shapes: Shape[], alignment: AlignAxis): Array<{ id: ShapeId; x: number; y: number }> {
  const out: Array<{ id: ShapeId; x: number; y: number }> = [];
  switch (alignment) {
    case "left": {
      const x = Math.min(...shapes.map((s) => s.x));
      for (const s of shapes) out.push({ id: s.id, x, y: s.y });
      break;
    }
    case "right": {
      const right = Math.max(...shapes.map((s) => s.x + s.width));
      for (const s of shapes) out.push({ id: s.id, x: right - s.width, y: s.y });
      break;
    }
    case "center": {
      const cx = shapes.reduce((m, s) => m + s.x + s.width / 2, 0) / shapes.length;
      for (const s of shapes) out.push({ id: s.id, x: cx - s.width / 2, y: s.y });
      break;
    }
    case "top": {
      const y = Math.min(...shapes.map((s) => s.y));
      for (const s of shapes) out.push({ id: s.id, x: s.x, y });
      break;
    }
    case "bottom": {
      const bottom = Math.max(...shapes.map((s) => s.y + s.height));
      for (const s of shapes) out.push({ id: s.id, x: s.x, y: bottom - s.height });
      break;
    }
    case "middle": {
      const cy = shapes.reduce((m, s) => m + s.y + s.height / 2, 0) / shapes.length;
      for (const s of shapes) out.push({ id: s.id, x: s.x, y: cy - s.height / 2 });
      break;
    }
  }
  return out;
}

export async function distributeShapes(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  shapeIds: string[],
  axis: DistributeAxis,
): Promise<ServiceResult<{ delta: SceneDelta }>> {
  if (shapeIds.length < 3) return { ok: false, error: { code: "VALIDATION_ERROR", message: "Need at least 3 shapes to distribute" } };
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as never;
  const scene = sceneRes.data;
  const targets = scene.shapes.filter((s) => shapeIds.includes(s.id));
  if (targets.length !== shapeIds.length) {
    return { ok: false, error: { code: "SHAPE_NOT_FOUND", message: "One or more shape ids not found" } };
  }
  const sorted = [...targets].sort((a, b) => (axis === "horizontal" ? a.x - b.x : a.y - b.y));
  const positions: Array<{ id: ShapeId; x: number; y: number }> = sorted.map((s) => ({ id: s.id, x: s.x, y: s.y }));
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  if (axis === "horizontal") {
    const step = (last.x - first.x) / (sorted.length - 1);
    sorted.forEach((s, i) => { positions[i] = { id: s.id, x: first.x + step * i, y: s.y }; });
  } else {
    const step = (last.y - first.y) / (sorted.length - 1);
    sorted.forEach((s, i) => { positions[i] = { id: s.id, x: s.x, y: first.y + step * i }; });
  }
  const posMap = new Map(positions.map((p) => [p.id, p]));
  const next: Scene = {
    ...scene,
    shapes: scene.shapes.map((s) => {
      const p = posMap.get(s.id);
      return p ? { ...s, x: p.x, y: p.y } : s;
    }),
  };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;
  return { ok: true, data: { delta: { kind: "shapes_repositioned", positions } } };
}

export async function setZOrder(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  shapeIds: string[],
  op: ZOrderOp,
): Promise<ServiceResult<{ delta: SceneDelta }>> {
  const sceneRes = await loadEditable(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as never;
  const scene = sceneRes.data;
  const targetSet = new Set(shapeIds);
  const targets = scene.shapes.filter((s) => targetSet.has(s.id));
  if (targets.length === 0) return { ok: false, error: { code: "SHAPE_NOT_FOUND", message: "No matching shapes" } };

  const minZ = scene.shapes.reduce((m, s) => Math.min(m, s.zIndex), Infinity);
  const maxZ = scene.shapes.reduce((m, s) => Math.max(m, s.zIndex), -Infinity);

  let newShapes: Shape[];
  if (op === "to_front") {
    newShapes = scene.shapes.map((s) => (targetSet.has(s.id) ? { ...s, zIndex: maxZ + 1 } : s));
  } else if (op === "to_back") {
    newShapes = scene.shapes.map((s) => (targetSet.has(s.id) ? { ...s, zIndex: minZ - 1 } : s));
  } else if (op === "bring_forward") {
    newShapes = scene.shapes.map((s) => (targetSet.has(s.id) ? { ...s, zIndex: s.zIndex + 1 } : s));
  } else {
    newShapes = scene.shapes.map((s) => (targetSet.has(s.id) ? { ...s, zIndex: s.zIndex - 1 } : s));
  }

  const next: Scene = { ...scene, shapes: newShapes };
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, "WHITEBOARD");
  if (!persistRes.ok) return persistRes;
  // Use shapes_repositioned delta with a no-op positions array signaling z-order change
  const positions = targets.map((s) => ({ id: s.id, x: s.x, y: s.y }));
  return { ok: true, data: { delta: { kind: "shapes_repositioned", positions } } };
}

// ─── Bulk replace ────────────────────────────────────────────────

/**
 * A browser tab still running the web from before 2026-12-19 does not see the
 * words in shapes and on connections, and saves them as empty. What it left
 * empty keeps the stored words; a shape it deleted stays deleted. The same for
 * round corners and for the crop and mirroring of an image.
 */
function keepWords(incoming: Scene, stored: Scene): Scene {
  const shapes = new Map((stored.shapes ?? []).map((s) => [s.id, s]));
  const connections = new Map((stored.connections ?? []).map((c) => [c.id, c]));
  return {
    ...incoming,
    shapes: incoming.shapes.map((s) => {
      const before = shapes.get(s.id);
      if (!before) return s;
      const style = before.style?.rounded ? { ...s.style, rounded: true } : s.style;
      if (s.type === "image" && before.type === "image") return { ...s, style, crop: before.crop, flip: before.flip };
      const lost = "content" in s && s.type !== "text" && !s.content && "content" in before && before.content;
      return lost ? { ...s, style, content: lost } : { ...s, style };
    }),
    connections: incoming.connections.map((c) => {
      const before = connections.get(c.id);
      const label = c.label || before?.label;
      return { ...c, ...(label ? { label } : {}), style: before?.style?.rounded ? { ...c.style, rounded: true } : c.style };
    }),
  };
}

export async function replaceWhiteboardScene(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  scene: unknown,
  ifRevision?: number,
  { knowsWords = true }: { knowsWords?: boolean } = {},
): Promise<ServiceResult<{ delta: SceneDelta; revision: number }>> {
  const parsed = SceneSchema.safeParse(scene);
  if (!parsed.success) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: parsed.error.issues[0]!.message } };
  }
  const editable = await canEditWhiteboard(prisma, ctx.userId, whiteboardId);
  if (!editable) return { ok: false, error: { code: "FORBIDDEN", message: "No edit access" } };
  // Bulk replace can target either kind, so derive the runtime kind for the snapshot.
  const row = await prisma.whiteboard.findUnique({
    where: { id: whiteboardId },
    select: { kind: true, deletedAt: true, scene: true },
  });
  if (!row || row.deletedAt) {
    return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  }
  const entityType: EntityKind = row.kind === "diagram" ? "DIAGRAM" : "WHITEBOARD";
  const stored = row.scene as unknown as Scene;
  const next = restoreImages(knowsWords ? parsed.data : keepWords(parsed.data, stored), stored);
  const persistRes = await persistScene(prisma, whiteboardId, next, ctx, entityType, ifRevision);
  if (!persistRes.ok) return persistRes;
  return { ok: true, data: { delta: { kind: "scene_replaced", scene: next }, revision: persistRes.revision } };
}

// ─── Page-duplication helper (T032) ──────────────────────────────

/**
 * Deep-clones a whiteboard's scene into a new Whiteboard row with regenerated
 * shape/connection/group ids — used by the page-duplication path so duplicates
 * don't cross-edit the original.
 */
export async function cloneWhiteboardForDuplicate(
  prisma: PrismaClient,
  originalWhiteboardId: string,
  newPageId: string,
  newBlockId: string,
  ownerId: string,
): Promise<{ id: string }> {
  const orig = await prisma.whiteboard.findUnique({ where: { id: originalWhiteboardId } });
  if (!orig) throw new Error("Original whiteboard not found");
  const scene = orig.scene as unknown as Scene;
  const idMap = new Map<string, string>();
  for (const s of scene.shapes) idMap.set(s.id, newShapeId());
  const groupMap = new Map<string, string>();
  for (const g of scene.groups) groupMap.set(g.id, newGroupId());

  const cloned: Scene = {
    shapes: scene.shapes.map((s) => ({
      ...s,
      id: idMap.get(s.id)!,
      groupIds: s.groupIds.map((g) => groupMap.get(g) ?? g),
    })),
    connections: scene.connections.map((c) => ({
      ...c,
      id: newConnectionId(),
      fromShapeId: idMap.get(c.fromShapeId) ?? c.fromShapeId,
      toShapeId: idMap.get(c.toShapeId) ?? c.toShapeId,
    })),
    groups: scene.groups.map((g) => ({
      id: groupMap.get(g.id)!,
      shapeIds: g.shapeIds.map((s) => idMap.get(s) ?? s),
      parentGroupId: g.parentGroupId ? groupMap.get(g.parentGroupId) ?? null : null,
    })),
    viewport: scene.viewport,
    schemaVersion: 1,
  };
  const created = await prisma.whiteboard.create({
    data: {
      workspaceId: orig.workspaceId,
      title: orig.title,
      scene: cloned as unknown as Prisma.InputJsonValue,
      homePageId: newPageId,
      homeBlockId: newBlockId,
      ownerId,
    },
  });
  // Post-create thumbnail to disk, best-effort. See replaceScene above.
  void writeThumbnail(created.id, generateThumbnailSvg(cloned)).catch(() => {});
  return { id: created.id };
}
