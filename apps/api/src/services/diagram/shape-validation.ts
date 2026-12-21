/**
 * Feature 057 — Zod schemas + invariant checks for whiteboard scenes.
 *
 * Used by every write path (REST + MCP). Rejects with structured errors;
 * never silently coerces (FR-046).
 */
import { z } from "zod";
import type { Scene, Shape, Connection, Group } from "@axon/shared-types";

export const SCENE_SIZE_CAP_BYTES = 5 * 1024 * 1024; // 5MB serialized JSON
export const IMAGE_DECODE_CAP_BYTES = 500 * 1024;   // 500KB per image (after base64 decode)

// ─── Style ───────────────────────────────────────────────────────

const StrokeStyleSchema = z.enum(["solid", "dashed", "dotted"]);
const StickyColorSchema = z.enum(["yellow", "pink", "blue", "green", "purple", "gray"]);
const TextAlignSchema = z.enum(["left", "center", "right"]);
const ArrowTypeSchema = z.enum(["none", "simple", "triangle", "dot"]);
const VerticalAlignSchema = z.enum(["top", "middle", "bottom"]);

export const ShapeStyleSchema = z.object({
  fill: z.string(),
  stroke: z.string(),
  strokeWidth: z.number().nonnegative(),
  strokeStyle: StrokeStyleSchema,
  opacity: z.number().min(0).max(1),
  fontSize: z.number().positive().optional(),
  fontFamily: z.string().optional(),
  textAlign: TextAlignSchema.optional(),
  verticalAlign: VerticalAlignSchema.optional(),
  textColor: z.string().optional(),
  rounded: z.boolean().optional(),
});

// ─── Shape base ──────────────────────────────────────────────────

const ShapeBaseFields = {
  id: z.string().min(1),
  groupIds: z.array(z.string()),
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  rotation: z.number(),
  zIndex: z.number().int(),
  locked: z.boolean(),
  style: ShapeStyleSchema,
};

const PointPair = z.tuple([z.number(), z.number()]);
const MirrorSchema = z.union([z.literal(1), z.literal(-1)]);
const ImageCropSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  naturalWidth: z.number(),
  naturalHeight: z.number(),
});

export const ShapeSchema: z.ZodType<Shape> = z.discriminatedUnion("type", [
  z.object({ ...ShapeBaseFields, type: z.literal("rectangle"), content: z.string() }),
  z.object({ ...ShapeBaseFields, type: z.literal("ellipse"), content: z.string() }),
  z.object({ ...ShapeBaseFields, type: z.literal("diamond"), content: z.string() }),
  z.object({ ...ShapeBaseFields, type: z.literal("text"), content: z.string() }),
  z.object({ ...ShapeBaseFields, type: z.literal("stickyNote"), content: z.string(), color: StickyColorSchema }),
  z.object({
    ...ShapeBaseFields,
    type: z.literal("image"),
    imageData: z.string(),
    alt: z.string().optional(),
    crop: ImageCropSchema.optional(),
    flip: z.tuple([MirrorSchema, MirrorSchema]).optional(),
  }),
  z.object({ ...ShapeBaseFields, type: z.literal("freedraw"), points: z.array(PointPair) }),
  z.object({ ...ShapeBaseFields, type: z.literal("line"), points: z.array(PointPair), arrowType: ArrowTypeSchema.optional(), label: z.string().optional() }),
]);

// ─── Connection / Group / Viewport / Scene ───────────────────────

export const ConnectionSchema: z.ZodType<Connection> = z.object({
  id: z.string().min(1),
  fromShapeId: z.string().min(1),
  toShapeId: z.string().min(1),
  label: z.string().optional(),
  arrowType: z.enum(["none", "simple", "triangle", "dot"]),
  style: z.object({
    stroke: z.string(),
    strokeWidth: z.number().nonnegative(),
    strokeStyle: StrokeStyleSchema,
    rounded: z.boolean().optional(),
  }),
  waypoints: z.array(PointPair).optional(),
});

export const GroupSchema: z.ZodType<Group> = z.object({
  id: z.string().min(1),
  shapeIds: z.array(z.string()),
  parentGroupId: z.string().nullable(),
});

export const ViewportSchema = z.object({
  x: z.number(),
  y: z.number(),
  zoom: z.number().min(0.1).max(10),
});

export const SceneSchema: z.ZodType<Scene> = z.object({
  shapes: z.array(ShapeSchema),
  connections: z.array(ConnectionSchema),
  groups: z.array(GroupSchema),
  viewport: ViewportSchema,
  schemaVersion: z.literal(1),
  drawioXml: z.string().optional(),
});

// ─── Inputs ──────────────────────────────────────────────────────

const AddShapeBaseFields = {
  x: z.number(),
  y: z.number(),
  width: z.number().positive(),
  height: z.number().positive(),
  rotation: z.number().optional(),
  zIndex: z.number().int().optional(),
  locked: z.boolean().optional(),
  style: ShapeStyleSchema,
};

export const AddShapeInputSchema = z.discriminatedUnion("type", [
  z.object({ ...AddShapeBaseFields, type: z.literal("rectangle"), content: z.string() }),
  z.object({ ...AddShapeBaseFields, type: z.literal("ellipse"), content: z.string() }),
  z.object({ ...AddShapeBaseFields, type: z.literal("diamond"), content: z.string() }),
  z.object({ ...AddShapeBaseFields, type: z.literal("text"), content: z.string() }),
  z.object({ ...AddShapeBaseFields, type: z.literal("stickyNote"), content: z.string(), color: StickyColorSchema }),
  z.object({ ...AddShapeBaseFields, type: z.literal("image"), imageData: z.string(), alt: z.string().optional() }),
  z.object({ ...AddShapeBaseFields, type: z.literal("freedraw"), points: z.array(PointPair) }),
  z.object({ ...AddShapeBaseFields, type: z.literal("line"), points: z.array(PointPair), arrowType: ArrowTypeSchema.optional(), label: z.string().optional() }),
]);

export const UpdateShapePatchSchema = z
  .object({
    x: z.number().optional(),
    y: z.number().optional(),
    width: z.number().positive().optional(),
    height: z.number().positive().optional(),
    rotation: z.number().optional(),
    zIndex: z.number().int().optional(),
    locked: z.boolean().optional(),
    style: ShapeStyleSchema.partial().optional(),
    groupIds: z.array(z.string()).optional(),
    content: z.string().optional(),
    imageData: z.string().optional(),
    alt: z.string().optional(),
    points: z.array(PointPair).optional(),
    color: StickyColorSchema.optional(),
  })
  .strict();

export const AddConnectionInputSchema = z.object({
  fromShapeId: z.string().min(1),
  toShapeId: z.string().min(1),
  label: z.string().optional(),
  arrowType: z.enum(["none", "simple", "triangle", "dot"]).optional(),
  style: z
    .object({
      stroke: z.string(),
      strokeWidth: z.number().nonnegative(),
      strokeStyle: StrokeStyleSchema,
      rounded: z.boolean(),
    })
    .partial()
    .optional(),
  waypoints: z.array(PointPair).optional(),
});

// ─── Invariant checks (run after every mutation) ─────────────────

export type SceneViolation =
  | { code: "SCENE_TOO_LARGE"; size: number }
  | { code: "IMAGE_TOO_LARGE"; shapeId: string; size: number }
  | { code: "CONNECTION_INVALID"; connectionId: string; missingShapeId: string }
  | { code: "GROUP_CYCLE"; groupId: string }
  | { code: "GROUP_MEMBER_MISSING"; groupId: string; shapeId: string };

export function checkSceneInvariants(scene: Scene): SceneViolation | null {
  // 1. Size cap (after serialization)
  const serialized = JSON.stringify(scene);
  if (serialized.length > SCENE_SIZE_CAP_BYTES) {
    return { code: "SCENE_TOO_LARGE", size: serialized.length };
  }

  const shapeIds = new Set(scene.shapes.map((s) => s.id));
  const groupIds = new Set(scene.groups.map((g) => g.id));

  // 2. Image size cap
  for (const shape of scene.shapes) {
    if (shape.type === "image") {
      const decoded = decodeBase64Length(shape.imageData);
      if (decoded > IMAGE_DECODE_CAP_BYTES) {
        return { code: "IMAGE_TOO_LARGE", shapeId: shape.id, size: decoded };
      }
    }
  }

  // 3. Connection FK
  for (const c of scene.connections) {
    if (!shapeIds.has(c.fromShapeId)) return { code: "CONNECTION_INVALID", connectionId: c.id, missingShapeId: c.fromShapeId };
    if (!shapeIds.has(c.toShapeId)) return { code: "CONNECTION_INVALID", connectionId: c.id, missingShapeId: c.toShapeId };
  }

  // 4. Group member FK
  for (const g of scene.groups) {
    for (const sid of g.shapeIds) {
      if (!shapeIds.has(sid)) return { code: "GROUP_MEMBER_MISSING", groupId: g.id, shapeId: sid };
    }
  }

  // 5. Group parent cycle
  for (const g of scene.groups) {
    let cursor: string | null = g.parentGroupId;
    const seen = new Set<string>([g.id]);
    while (cursor) {
      if (seen.has(cursor)) return { code: "GROUP_CYCLE", groupId: g.id };
      seen.add(cursor);
      const next = scene.groups.find((x) => x.id === cursor);
      cursor = next?.parentGroupId ?? null;
      if (cursor && !groupIds.has(cursor)) break;
    }
  }

  return null;
}

function decodeBase64Length(dataUrl: string): number {
  const commaIdx = dataUrl.indexOf(",");
  const b64 = commaIdx >= 0 ? dataUrl.slice(commaIdx + 1) : dataUrl;
  // base64 4 chars → 3 bytes; account for padding
  const padding = b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0;
  return Math.floor((b64.length * 3) / 4) - padding;
}

export const DEFAULT_SHAPE_STYLE = {
  fill: "transparent",
  stroke: "#2E2E2E",
  strokeWidth: 2,
  strokeStyle: "solid" as const,
  opacity: 1,
  fontSize: 14,
  fontFamily: "Inter",
  textAlign: "center" as const,
  verticalAlign: "middle" as const,
};

export const DEFAULT_CONNECTION_STYLE = {
  stroke: "#888884",
  strokeWidth: 2,
  strokeStyle: "solid" as const,
};

export const EMPTY_SCENE: Scene = {
  shapes: [],
  connections: [],
  groups: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  schemaVersion: 1,
};
