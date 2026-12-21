/**
 * Feature 057 — bridge between platform Shape/Connection model and Excalidraw's
 * internal element format.
 *
 * The platform's structured-shape API is the public contract; Excalidraw's
 * element format is an implementation detail that may change between versions.
 * This bridge translates in both directions:
 *   platformToExcalidraw(scene) → ExcalidrawElement[]   (for editor render)
 *   excalidrawToPlatform(elements) → Scene              (on save)
 *
 * Mapping notes:
 *   - Words in a shape (`content`) or on a connection (`label`) → a text
 *     element of their own, bound to it (`containerId` / `boundElements`):
 *     Excalidraw keeps them apart, the platform keeps them together. The text
 *     has to be wrapped and centred, which only Excalidraw can do: `bindText`.
 *   - Connection → arrow element with startBinding/endBinding
 *   - Arrow that does not join two shapes → line shape with an `arrowType`
 *   - StickyNote → rectangle element with the platform color encoded into the
 *     shape's strokeColor/backgroundColor (Excalidraw has no native sticky type)
 *   - Group  → membership encoded into element.groupIds[]
 *   - Image  → "image" element; its bytes are in Excalidraw's list of files,
 *     see `whiteboard-images.ts`.
 */
import { STICKY_FILL, readableTextColor } from "@axon/shared-types";
import type {
  ArrowType,
  LineShape,
  Scene,
  Shape,
  Connection,
  ConnectionId,
  ShapeId,
  Group,
  ShapeStyle,
  ImageCrop,
} from "@axon/shared-types";
import type { BoardImage } from "./whiteboard-images";

/* eslint-disable @typescript-eslint/no-explicit-any */
type ExEl = Record<string, any>;

/** What Excalidraw's `convertToExcalidrawElements` needs to know about the words of an element. */
type Label = {
  text: string;
  fontSize: number;
  fontFamily: number;
  textAlign: string;
  verticalAlign: string;
  strokeColor: string;
};

/** Excalidraw's `convertToExcalidrawElements`: the element and, wrapped and centred in it, its text. */
export type ConvertSkeleton = (skeleton: any, opts: { regenerateIds: boolean }) => readonly ExEl[];

type LoadOptions = {
  convert: ConvertSkeleton;
  /** The elements on the canvas now: a text keeps its id, so one being typed in is not swapped out. */
  current?: readonly ExEl[];
  /** The file an image is in. */
  fileIdOf?: (imageData: string) => string;
};

export function platformToExcalidraw(scene: Scene, { convert, current = [], fileIdOf }: LoadOptions): { elements: ExEl[]; appState: { viewBackgroundColor: string; zoom: { value: number } } } {
  const elements: ExEl[] = [];
  const textIds = new Map(current.filter((el) => el.containerId && !el.isDeleted).map((el) => [el.containerId, el.id]));
  const push = (el: ExEl, label: Label | null) => {
    const id = textIds.get(el.id) ?? `${el.id}-text`;
    // Someone has just opened the shape to type in it: its text is there, still empty.
    const empty = label ? undefined : current.find((t) => t.containerId === el.id && !t.isDeleted && !t.text);
    if (empty) elements.push({ ...el, boundElements: [{ type: "text", id: empty.id }] }, empty);
    else elements.push(...(label ? withText(el, label, id, convert) : [el]));
  };
  for (const s of scene.shapes) push(shapeToEl(s, fileIdOf), shapeLabel(s));
  for (const c of scene.connections) push(connectionToEl(c, scene), arrowLabel(c.label));
  return {
    elements,
    appState: {
      viewBackgroundColor: "#FFFFFF",
      zoom: { value: scene.viewport.zoom },
    },
  };
}

function withText(el: ExEl, label: Label, id: string, convert: ConvertSkeleton): ExEl[] {
  const { type, x, y, width, height, angle, points } = el;
  const made = convert([{ type, id: el.id, x, y, width, height, angle, ...(points ? { points } : {}), label }], { regenerateIds: false });
  const text = made.find((m) => m.type === "text");
  if (!text) return [el];
  // A box too small for its words has been made larger.
  const box = type === "arrow" ? {} : { width: made[0]?.width ?? width, height: made[0]?.height ?? height };
  return [
    { ...el, ...box, boundElements: [{ type: "text", id }] },
    { ...text, id, containerId: el.id, groupIds: el.groupIds, opacity: el.opacity, locked: el.locked },
  ];
}

function shapeLabel(s: Shape): Label | null {
  if (s.type === "line") return arrowLabel(s.label);
  if (s.type !== "rectangle" && s.type !== "ellipse" && s.type !== "diamond" && s.type !== "stickyNote") return null;
  if (!s.content?.trim()) return null;
  return {
    text: s.content,
    fontSize: s.style.fontSize ?? 14,
    fontFamily: fontOf(s.style),
    textAlign: s.style.textAlign ?? "center",
    verticalAlign: s.style.verticalAlign ?? "middle",
    strokeColor: s.style.textColor ?? readableTextColor(fillOf(s)),
  };
}

function arrowLabel(label: string | undefined): Label | null {
  if (!label?.trim()) return null;
  return { text: label, fontSize: 14, fontFamily: 1, textAlign: "center", verticalAlign: "middle", strokeColor: "#1e1e1e" };
}

/** The editor saves a font as the number Excalidraw gives it; any other name gets the default. */
function fontOf(style: ShapeStyle): number {
  return /^[1-9]$/.test(style.fontFamily ?? "") ? Number(style.fontFamily) : 1;
}

function fillOf(s: Shape): string {
  return s.type === "stickyNote" ? (STICKY_FILL[s.color] ?? STICKY_FILL.yellow) : s.style.fill;
}

function shapeToEl(s: Shape, fileIdOf?: LoadOptions["fileIdOf"]): ExEl {
  const base = {
    id: s.id,
    type: excalidrawTypeFor(s.type),
    x: s.x,
    y: s.y,
    width: s.width,
    height: s.height,
    angle: s.rotation,
    strokeColor: s.style.stroke,
    backgroundColor: fillOf(s),
    fillStyle: "solid",
    strokeWidth: s.style.strokeWidth,
    strokeStyle: s.style.strokeStyle,
    roughness: 1,
    roundness: roundnessOf(s.type, s.style.rounded),
    opacity: Math.round(s.style.opacity * 100),
    groupIds: s.groupIds,
    seed: hashStr(s.id),
    versionNonce: 1,
    isDeleted: false,
    locked: s.locked,
    boundElements: [],
  };
  if (s.type === "rectangle" || s.type === "ellipse" || s.type === "diamond" || s.type === "stickyNote") {
    return base;
  }
  if (s.type === "text") {
    return { ...base, text: s.content, fontSize: s.style.fontSize ?? 14, fontFamily: fontOf(s.style), textAlign: s.style.textAlign ?? "center", verticalAlign: s.style.verticalAlign ?? "middle" };
  }
  if (s.type === "image") {
    return { ...base, fileId: fileIdOf?.(s.imageData) ?? s.id, status: "saved", scale: s.flip ?? [1, 1], crop: s.crop ?? null };
  }
  if (s.type === "line" && s.arrowType) {
    return { ...base, type: "arrow", points: s.points, startArrowhead: null, endArrowhead: arrowhead(s.arrowType), startBinding: null, endBinding: null };
  }
  if (s.type === "freedraw" || s.type === "line") {
    return { ...base, points: s.points, lastCommittedPoint: null, simulatePressure: true, pressures: [] };
  }
  return base;
}

/** Excalidraw's own two ways: a fixed radius for a box, a curve for the rest. */
function roundnessOf(type: string, rounded: boolean | undefined): { type: number } | null {
  if (!rounded) return null;
  return { type: type === "rectangle" || type === "stickyNote" || type === "image" ? 3 : 2 };
}

function excalidrawTypeFor(t: Shape["type"]): string {
  if (t === "stickyNote") return "rectangle";
  return t;
}

function connectionToEl(c: Connection, scene: Scene): ExEl {
  const from = scene.shapes.find((s) => s.id === c.fromShapeId);
  const to = scene.shapes.find((s) => s.id === c.toShapeId);
  const bends = c.waypoints ?? [];
  const a = centre(from);
  const b = centre(to);
  const start = from ? edgeTowards(from, bends[0] ?? b) : a;
  const end = to ? edgeTowards(to, bends[bends.length - 1] ?? a) : b;
  // Shapes that touch or overlap leave no room between their edges.
  const joinsEdges = bends.length > 0 || (end[0] - start[0]) * (b[0] - a[0]) + (end[1] - start[1]) * (b[1] - a[1]) > 0;
  const path = [joinsEdges ? start : a, ...bends, joinsEdges ? end : b];
  const [fx, fy] = path[0]!;
  const points = path.map(([x, y]) => [x - fx, y - fy]);
  const [tx, ty] = path[path.length - 1]!;
  return {
    id: c.id,
    type: "arrow",
    x: fx,
    y: fy,
    width: tx - fx,
    height: ty - fy,
    angle: 0,
    strokeColor: c.style.stroke,
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: c.style.strokeWidth,
    strokeStyle: c.style.strokeStyle,
    roughness: 1,
    roundness: roundnessOf("arrow", c.style.rounded),
    opacity: 100,
    groupIds: [],
    seed: hashStr(c.id),
    versionNonce: 1,
    isDeleted: false,
    locked: false,
    points,
    startArrowhead: null,
    endArrowhead: arrowhead(c.arrowType),
    startBinding: from ? { elementId: c.fromShapeId, focus: 0, gap: 4 } : null,
    endBinding: to ? { elementId: c.toShapeId, focus: 0, gap: 4 } : null,
    boundElements: [],
  };
}

const ARROW_GAP = 4;
type Point = [number, number];

function centre(s: Shape | undefined): Point {
  return s ? [s.x + s.width / 2, s.y + s.height / 2] : [0, 0];
}

/** Where a line from the middle of `s` to `target` leaves the shape: an arrow must not run through its words. */
function edgeTowards(s: Shape, target: Point): Point {
  const [cx, cy] = centre(s);
  const [dx, dy] = [target[0] - cx, target[1] - cy];
  const length = Math.hypot(dx, dy);
  if (length === 0) return [cx, cy];
  const [u, v] = [Math.abs(dx) / (s.width / 2), Math.abs(dy) / (s.height / 2)];
  const reach = s.type === "ellipse" ? Math.hypot(u, v) : s.type === "diamond" ? u + v : Math.max(u, v);
  const t = 1 / reach + ARROW_GAP / length;
  return [cx + dx * t, cy + dy * t];
}

function arrowhead(type: ArrowType): string | null {
  return type === "none" ? null : type === "simple" ? "arrow" : type;
}

function arrowTypeOf(el: ExEl): ArrowType {
  if (!el.endArrowhead) return "none";
  return el.endArrowhead === "dot" ? "dot" : el.endArrowhead === "arrow" ? "simple" : "triangle";
}

export function excalidrawToPlatform(elements: ExEl[], existingScene: Scene, imageOf?: ImageOf): Scene {
  const shapes: Shape[] = [];
  const connections: Connection[] = [];
  const groupSet = new Map<string, Set<string>>();

  const live = elements.filter((el) => !el.isDeleted);
  const ids = new Set(live.map((el) => el.id));
  const isBound = (el: ExEl) => el.type === "text" && el.containerId && ids.has(el.containerId);
  const texts = new Map(live.filter(isBound).map((el) => [el.containerId as string, el]));
  const arrows: ExEl[] = [];

  for (const el of live) {
    if (isBound(el)) continue; // saved as the words of its container
    if (el.type === "arrow") {
      arrows.push(el);
      continue;
    }
    const s = elToShape(el, existingScene, texts.get(el.id), imageOf);
    if (!s) continue;
    shapes.push(s);
    for (const g of el.groupIds ?? []) {
      const set = groupSet.get(g) ?? new Set<string>();
      set.add(el.id);
      groupSet.set(g, set);
    }
  }

  const shapeIds = new Set(shapes.map((s) => s.id));
  for (const el of arrows) {
    const joins = shapeIds.has(el.startBinding?.elementId) && shapeIds.has(el.endBinding?.elementId);
    if (joins) connections.push(elToConnection(el, texts.get(el.id)));
    else shapes.push(elToFreeArrow(el, existingScene, texts.get(el.id)));
  }

  const groups: Group[] = Array.from(groupSet.entries()).map(([id, ids]) => ({
    id,
    shapeIds: Array.from(ids),
    parentGroupId: existingScene.groups.find((g) => g.id === id)?.parentGroupId ?? null,
  }));

  return {
    shapes,
    connections,
    groups,
    viewport: existingScene.viewport,
    schemaVersion: 1,
    ...(existingScene.drawioXml !== undefined ? { drawioXml: existingScene.drawioXml } : {}),
  };
}

/** The words as they were typed; `text` has Excalidraw's line breaks in it. */
function wordsOf(text: ExEl | undefined): string {
  return text ? (text.originalText ?? text.text ?? "") : "";
}

/** The image in a file; none while it is being made smaller. */
type ImageOf = (fileId: unknown) => BoardImage | undefined;

function elToShape(el: ExEl, existingScene: Scene, bound?: ExEl, imageOf?: ImageOf): Shape | null {
  const platformType = ((): Shape["type"] | null => {
    switch (el.type) {
      case "rectangle":
        return inferStickyOrRect(el, existingScene);
      case "ellipse":
      case "diamond":
      case "text":
      case "image":
      case "freedraw":
      case "line":
        return el.type;
      default:
        return null;
    }
  })();
  if (!platformType) return null;

  const prior = existingScene.shapes.find((s) => s.id === el.id);
  // A shape without words keeps the text style it had, for the next ones.
  const font: ExEl = bound ?? (el.type === "text" ? el : (prior?.style ?? {}));
  const ink = bound?.strokeColor;
  const textColor = bound ? (ink === readableTextColor(el.backgroundColor ?? "transparent") ? undefined : ink) : prior?.style.textColor;
  const style: ShapeStyle = {
    fill: el.backgroundColor ?? "transparent",
    stroke: el.strokeColor ?? "#2E2E2E",
    strokeWidth: el.strokeWidth ?? 2,
    strokeStyle: (el.strokeStyle ?? "solid") as ShapeStyle["strokeStyle"],
    opacity: typeof el.opacity === "number" ? el.opacity / 100 : 1,
    fontSize: font.fontSize,
    fontFamily: font.fontFamily ? String(font.fontFamily) : undefined,
    textAlign: font.textAlign,
    verticalAlign: font.verticalAlign,
    ...(textColor ? { textColor } : {}),
    ...(el.roundness ? { rounded: true } : {}),
  };

  const base = {
    id: el.id as ShapeId,
    groupIds: (el.groupIds ?? []) as string[],
    x: el.x,
    y: el.y,
    // A flat or upright line has no height or width, and the API refuses a scene with a shape of no size.
    width: Math.max(Math.abs(el.width), 1),
    height: Math.max(Math.abs(el.height), 1),
    rotation: el.angle ?? 0,
    zIndex: prior?.zIndex ?? 0,
    locked: !!el.locked,
    style,
  };

  if (platformType === "rectangle" || platformType === "ellipse" || platformType === "diamond") {
    return { ...base, type: platformType, content: wordsOf(bound) };
  }
  if (platformType === "text") return { ...base, type: "text", content: el.text ?? "" };
  if (platformType === "stickyNote") {
    return { ...base, type: "stickyNote", content: wordsOf(bound), color: prior?.type === "stickyNote" ? prior.color : "yellow" };
  }
  if (platformType === "image") {
    const before = prior?.type === "image" ? prior : undefined;
    const image = imageOf?.(el.fileId);
    const imageData = image?.imageData ?? before?.imageData;
    // Just added, and not ready to be saved: the board is saved again when it is.
    if (imageData === undefined) return null;
    const flip: [1 | -1, 1 | -1] = [el.scale?.[0] < 0 ? -1 : 1, el.scale?.[1] < 0 ? -1 : 1];
    return {
      ...base,
      type: "image",
      imageData,
      alt: before?.alt,
      ...(el.crop ? { crop: scaleCrop(el.crop, image?.scale ?? 1) } : {}),
      ...(flip.includes(-1) ? { flip } : {}),
    };
  }
  if (platformType === "freedraw") return { ...base, type: "freedraw", points: (el.points ?? []) as Array<[number, number]> };
  if (platformType === "line") return { ...base, type: "line", points: (el.points ?? []) as Array<[number, number]> };
  return null;
}

function scaleCrop(crop: ImageCrop, by: number): ImageCrop {
  return {
    x: crop.x * by,
    y: crop.y * by,
    width: crop.width * by,
    height: crop.height * by,
    naturalWidth: crop.naturalWidth * by,
    naturalHeight: crop.naturalHeight * by,
  };
}

function inferStickyOrRect(el: ExEl, existing: Scene): "rectangle" | "stickyNote" {
  // If we previously stored this id as a stickyNote, keep it.
  const prior = existing.shapes.find((s) => s.id === el.id);
  if (prior?.type === "stickyNote") return "stickyNote";
  return "rectangle";
}

function elToFreeArrow(el: ExEl, existingScene: Scene, bound?: ExEl): LineShape {
  const line = elToShape({ ...el, type: "line", groupIds: [] }, existingScene) as LineShape;
  const label = wordsOf(bound);
  return { ...line, arrowType: arrowTypeOf(el), ...(label ? { label } : {}) };
}

function elToConnection(el: ExEl, bound?: ExEl): Connection {
  const bends = ((el.points ?? []) as Point[]).slice(1, -1).map(([x, y]): Point => [el.x + x, el.y + y]);
  const label = wordsOf(bound);
  return {
    id: el.id as ConnectionId,
    fromShapeId: (el.startBinding?.elementId ?? "") as ShapeId,
    toShapeId: (el.endBinding?.elementId ?? "") as ShapeId,
    ...(label ? { label } : {}),
    arrowType: arrowTypeOf(el),
    style: {
      stroke: el.strokeColor ?? "#888884",
      strokeWidth: el.strokeWidth ?? 2,
      strokeStyle: (el.strokeStyle ?? "solid") as Connection["style"]["strokeStyle"],
      ...(el.roundness ? { rounded: true } : {}),
    },
    ...(bends.length > 0 ? { waypoints: bends } : {}),
  };
}

function hashStr(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
  return Math.abs(h);
}
