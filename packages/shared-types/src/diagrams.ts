/**
 * Feature 057 — Diagram and Whiteboard Blocks
 *
 * The platform's structured shape/connection/group/layout API. Both the visual
 * editor (Excalidraw bridge) and the MCP layer mutate diagrams through these
 * types — they are the public contract.
 */

// ─── Identifiers ─────────────────────────────────────────────────

export type WhiteboardId = string; // cuid
export type ShapeId = string; // "shp_" + cuid
export type ConnectionId = string; // "con_" + cuid
export type GroupId = string; // "grp_" + cuid

// ─── Style ───────────────────────────────────────────────────────

export type StrokeStyle = "solid" | "dashed" | "dotted";
export type StickyColor = "yellow" | "pink" | "blue" | "green" | "purple" | "gray";
export type TextAlign = "left" | "center" | "right";
export type VerticalAlign = "top" | "middle" | "bottom";

export type ShapeStyle = {
  fill: string;
  stroke: string;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
  opacity: number;
  fontSize?: number;
  fontFamily?: string;
  textAlign?: TextAlign;
  verticalAlign?: VerticalAlign;
  /** Colour of the words inside a shape; unset = `readableTextColor` of its fill. A text shape uses `stroke`. */
  textColor?: string;
  /** Round corners, or a line that bends in a curve. */
  rounded?: boolean;
};

/** What the six sticky-note colours look like, in the editor and in previews. */
export const STICKY_FILL: Record<StickyColor, string> = {
  yellow: "#FFF59D",
  pink: "#F8BBD0",
  blue: "#BBDEFB",
  green: "#C8E6C9",
  purple: "#E1BEE7",
  gray: "#E0E0E0",
};

/** Ink that can be read on `fill`: white on a dark hex colour, otherwise near black (a board is white). */
export function readableTextColor(fill: string): string {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(fill)?.[1];
  if (!hex) return "#1e1e1e";
  const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
  return r * 0.299 + g * 0.587 + b * 0.114 < 128 ? "#ffffff" : "#1e1e1e";
}

// ─── Shape (discriminated union) ─────────────────────────────────

export type ShapeBase = {
  id: ShapeId;
  groupIds: GroupId[];
  x: number;
  y: number;
  width: number;
  height: number;
  rotation: number; // radians
  zIndex: number;
  locked: boolean;
  style: ShapeStyle;
};

export type RectangleShape = ShapeBase & { type: "rectangle"; content: string };
export type EllipseShape = ShapeBase & { type: "ellipse"; content: string };
export type DiamondShape = ShapeBase & { type: "diamond"; content: string };
export type TextShape = ShapeBase & { type: "text"; content: string };
export type StickyNoteShape = ShapeBase & { type: "stickyNote"; content: string; color: StickyColor };
/** The part of an image that is shown, in pixels of the image. */
export type ImageCrop = { x: number; y: number; width: number; height: number; naturalWidth: number; naturalHeight: number };
/** `imageData` is a data URL. `flip`: -1 for an axis the image is mirrored on. */
export type ImageShape = ShapeBase & { type: "image"; imageData: string; alt?: string; crop?: ImageCrop; flip?: [1 | -1, 1 | -1] };
export type FreedrawShape = ShapeBase & { type: "freedraw"; points: Array<[number, number]> };
/** `arrowType` makes it an arrow that does not join two shapes (one that does is a Connection). */
export type LineShape = ShapeBase & {
  type: "line";
  points: Array<[number, number]>;
  arrowType?: ArrowType;
  label?: string;
};

export type Shape =
  | RectangleShape
  | EllipseShape
  | DiamondShape
  | TextShape
  | StickyNoteShape
  | ImageShape
  | FreedrawShape
  | LineShape;

export type ShapeType = Shape["type"];

// ─── Connection ──────────────────────────────────────────────────

export type ArrowType = "none" | "simple" | "triangle" | "dot";

export type ConnectionStyle = {
  stroke: string;
  strokeWidth: number;
  strokeStyle: StrokeStyle;
  rounded?: boolean;
};

export type Connection = {
  id: ConnectionId;
  fromShapeId: ShapeId;
  toShapeId: ShapeId;
  label?: string;
  arrowType: ArrowType;
  style: ConnectionStyle;
  waypoints?: Array<[number, number]>;
};

// ─── Group ───────────────────────────────────────────────────────

export type Group = {
  id: GroupId;
  shapeIds: ShapeId[];
  parentGroupId: GroupId | null;
};

// ─── Scene ───────────────────────────────────────────────────────

export type Viewport = { x: number; y: number; zoom: number };

export type Scene = {
  shapes: Shape[];
  connections: Connection[];
  groups: Group[];
  viewport: Viewport;
  schemaVersion: 1;
  /**
   * Optional drawio (mxGraph) XML for the same whiteboard. When present, the
   * drawio editor uses this; the structured shape/connection model is left
   * untouched so users can switch renderers without losing the other side's
   * work. Side-by-side evaluation only — long-term we will pick one renderer.
   */
  drawioXml?: string;
};

// ─── Whiteboard ──────────────────────────────────────────────────

export type WhiteboardLocation =
  | { kind: "library" }
  | { kind: "page"; homePageId: string; homeBlockId: string };

export type WhiteboardAccessLevel = "NONE" | "VIEW" | "EDIT";

export type Whiteboard = {
  id: WhiteboardId;
  workspaceId: string;
  kind: WhiteboardKind;
  title: string;
  scene: Scene;
  /** Optimistic-concurrency revision. A durable full-scene save echoes this
   *  back as `ifRevision`; the server rejects the write (STALE_SCENE / 409) if
   *  the scene moved under it, so a stale export can't clobber newer content. */
  sceneRevision: number;
  /**
   * URL of the thumbnail SVG served from `/thumbnails/<id>.svg`. Null when no
   * thumbnail has been generated yet. Includes a `?v=<updatedAt>` cache-buster
   * so clients fetch a fresh image when the diagram changes. SVG bytes live on
   * the API's local disk (see thumbnail-storage.service); the route is public.
   */
  thumbnailUrl: string | null;
  homePageId: string | null;
  homeBlockId: string | null;
  ownerId: string;
  callerAccess: Exclude<WhiteboardAccessLevel, "NONE">;
  createdAt: string;
  updatedAt: string;
};

export type WhiteboardSummary = {
  id: WhiteboardId;
  kind: WhiteboardKind;
  title: string;
  /** See `Whiteboard.thumbnailUrl`. */
  thumbnailUrl: string | null;
  location: "page" | "library";
  homePageId: string | null;
  homePageTitle: string | null;
  ownerId: string;
  ownerName: string | null;
  callerAccess: Exclude<WhiteboardAccessLevel, "NONE">;
  /** Parent library folder, scoped to the whiteboard's kind. null = library root. */
  parentFolderId: string | null;
  createdAt: string;
  updatedAt: string;
};

// ─── Permissions ─────────────────────────────────────────────────

export type WhiteboardPermSubjectType = "USER" | "TEAM" | "WORKSPACE";
export type WhiteboardPermLevel = "VIEW" | "EDIT";

export type WhiteboardPermission = {
  id: string;
  whiteboardId: WhiteboardId;
  subjectType: WhiteboardPermSubjectType;
  subjectId: string;
  subjectLabel?: string;
  level: WhiteboardPermLevel;
  grantedById: string;
  grantedAt: string;
};

export type GrantWhiteboardPermissionInput = {
  subjectType: WhiteboardPermSubjectType;
  subjectId: string;
  level: WhiteboardPermLevel;
};

// ─── Inputs (REST + MCP) ─────────────────────────────────────────

export type CreateWhiteboardInPageInput = {
  pageId: string;
  title: string;
  kind?: WhiteboardKind;
  blockPosition?: number;
  parentBlockId?: string | null;
};

export type CreateWhiteboardInLibraryInput = {
  workspaceId?: string;
  title: string;
  kind?: WhiteboardKind;
};

export type UpdateWhiteboardTitleInput = {
  title: string;
};

export type MoveWhiteboardToPageInput = {
  pageId: string;
  blockPosition?: number;
  parentBlockId?: string | null;
};

export type AddShapeInput = Omit<ShapeBase, "id" | "groupIds" | "zIndex" | "locked"> &
  (
    | { type: "rectangle" | "ellipse" | "diamond" | "text"; content: string }
    | { type: "stickyNote"; content: string; color: StickyColor }
    | { type: "image"; imageData: string; alt?: string }
    | { type: "freedraw" | "line"; points: Array<[number, number]> }
  ) & {
    rotation?: number;
    zIndex?: number;
    locked?: boolean;
  };

export type UpdateShapePatch = Partial<
  Pick<ShapeBase, "x" | "y" | "width" | "height" | "rotation" | "zIndex" | "locked" | "style" | "groupIds">
> & {
  content?: string;
  imageData?: string;
  alt?: string;
  points?: Array<[number, number]>;
  color?: StickyColor;
};

export type AddConnectionInput = {
  fromShapeId: ShapeId;
  toShapeId: ShapeId;
  label?: string;
  arrowType?: ArrowType;
  style?: Partial<ConnectionStyle>;
  waypoints?: Array<[number, number]>;
};

export type UpdateConnectionPatch = Partial<Omit<Connection, "id">>;

export type AutoLayoutAlgorithm = "hierarchical" | "tree" | "force" | "grid";
export type AutoLayoutDirection = "TOP_DOWN" | "LEFT_RIGHT" | "RIGHT_LEFT" | "BOTTOM_UP";

export type AutoLayoutInput = {
  shapeIds?: ShapeId[];
  algorithm: AutoLayoutAlgorithm;
  options?: {
    direction?: AutoLayoutDirection;
    spacing?: number;
  };
};

export type AlignAxis = "left" | "center" | "right" | "top" | "middle" | "bottom";
export type DistributeAxis = "horizontal" | "vertical";
export type ZOrderOp = "bring_forward" | "send_backward" | "to_front" | "to_back";

export type ExportFormat = "svg" | "png";
export type ExportBackground = "white" | "transparent" | "currentTheme";

export type ExportWhiteboardInput = {
  format: ExportFormat;
  scale?: 1 | 2 | 3 | 4;
  selection?: { shapeIds: ShapeId[] };
  background?: ExportBackground;
};

export type ExportWhiteboardOutput = {
  format: ExportFormat;
  base64: string;
  width: number;
  height: number;
};

// ─── Scene deltas (socket payloads) ──────────────────────────────

export type SceneDelta =
  | { kind: "shape_added"; shape: Shape }
  | { kind: "shapes_added"; shapes: Shape[] }
  | { kind: "shape_updated"; shapeId: ShapeId; patch: UpdateShapePatch }
  | { kind: "shape_deleted"; shapeId: ShapeId; droppedConnections: ConnectionId[] }
  | { kind: "shapes_deleted"; shapeIds: ShapeId[]; droppedConnections: ConnectionId[] }
  | { kind: "shapes_repositioned"; positions: Array<{ id: ShapeId; x: number; y: number }> }
  | { kind: "connection_added"; connection: Connection }
  | { kind: "connection_updated"; connectionId: ConnectionId; patch: UpdateConnectionPatch }
  | { kind: "connection_deleted"; connectionId: ConnectionId }
  | { kind: "group_added"; group: Group; affectedShapeIds: ShapeId[] }
  | { kind: "group_deleted"; groupId: GroupId; affectedShapeIds: ShapeId[] }
  | { kind: "scene_replaced"; scene: Scene };

// ─── Socket events ───────────────────────────────────────────────

export type WhiteboardSocketEvent =
  | {
      type: "whiteboard:created";
      payload: { whiteboardId: WhiteboardId; workspaceId: string; location: "page" | "library"; title: string; ownerId: string };
    }
  | {
      type: "whiteboard:updated";
      payload: { whiteboardId: WhiteboardId; deltaType: "title"; title: string };
    }
  | { type: "whiteboard:deleted"; payload: { whiteboardId: WhiteboardId; deletedAt: string } }
  | { type: "whiteboard:restored"; payload: { whiteboardId: WhiteboardId } }
  | {
      type: "whiteboard:promoted_to_library";
      payload: { whiteboardId: WhiteboardId; removedHomeBlockId: string };
    }
  | {
      type: "whiteboard:moved_to_page";
      payload: { whiteboardId: WhiteboardId; newHomePageId: string; newHomeBlockId: string };
    }
  | { type: "whiteboard:permissions_changed"; payload: { whiteboardId: WhiteboardId } }
  | {
      type: "whiteboard:scene_changed";
      payload: { whiteboardId: WhiteboardId; actorId: string; delta: SceneDelta };
    }
  | {
      type: "whiteboard:presence_join";
      payload: { whiteboardId: WhiteboardId; userId: string; name: string; avatarUrl: string | null };
    }
  | { type: "whiteboard:presence_leave"; payload: { whiteboardId: WhiteboardId; userId: string } };

// ─── Whiteboard kind ─────────────────────────────────────────────

/**
 * Discriminator for the editor a Whiteboard row uses:
 *   - "whiteboard" → Excalidraw structured shape model
 *   - "diagram"    → drawio (mxGraph) XML
 *
 * Each kind has its own library, sidebar entry, and slash-menu block. The
 * underlying storage table is shared.
 */
export type WhiteboardKind = "whiteboard" | "diagram";

// ─── Library list query ──────────────────────────────────────────

export type WhiteboardLibraryQuery = {
  q?: string;
  location?: "page" | "library" | "any";
  kind?: WhiteboardKind;
  ownerId?: string;
  /**
   * 064 — restrict to one folder's own boards.
   *   undefined → no folder filtering (existing behaviour, unchanged)
   *   null      → boards at the library root
   *   "<id>"    → that folder's own boards, NOT its descendants'
   *
   * The three states are distinct. `undefined` must never be treated as `null`:
   * "don't filter" and "only the root" are different questions, and conflating
   * them would silently change every existing caller.
   */
  folderId?: string | null;
  cursor?: string;
  limit?: number;
  sort?: "updated_desc" | "created_desc" | "title_asc";
};

// ─── drawio (mxGraph) ────────────────────────────────────────────

/** A page (`<diagram>` element) inside a drawio mxfile. */
export type DrawioPageMeta = {
  id: string;
  name: string;
  /** 1-based index in the mxfile. */
  index: number;
};

export type GetDrawioOutput = {
  whiteboardId: WhiteboardId;
  xml: string;
  pages: DrawioPageMeta[];
  isEmpty: boolean;
};

export type SetDrawioXmlInput = {
  xml: string;
};

export type AppendDrawioPageInput = {
  /** Page name (visible tab label in drawio). */
  name: string;
  /** Optional starter mxGraphModel content. Defaults to an empty model. */
  content?: string;
};

// ─── 063: ownership transfer ────────────────────────────────────────────────

/**
 * What was transferred directly. Descendants of a folder are reported by count
 * and id list, not by widening this.
 */
export type TransferRootType = "whiteboard" | "whiteboard_folder" | "diagram_folder";

export type TransferRequest = {
  recipientId: string;
};

export type TransferResult = {
  /** Items that actually changed owner, measured from the transaction — never
   *  from the preview, which is computed earlier and can disagree. */
  movedCount: number;
  /** Descendants belonging to someone other than the source owner. Reported
   *  rather than silently omitted: a partial handover reported as complete is
   *  worse than a refusal. */
  leftBehindCount: number;
  /** Confirms the previous owner's editor access was actually written, rather
   *  than leaving the client to assume it. */
  retainedAccess: boolean;
  /** The audit row, so a caller can cite this transfer later. */
  transferId: string;
};

export type TransferPreview = {
  rootType: TransferRootType;
  sourceOwner: { id: string; name: string | null };
  movedCount: number;
  leftBehindCount: number;
  /**
   * Always true. These counts are computed outside the transaction that will
   * later do the work, so ownership can change in between. The result is the
   * fact; this is the forecast, and the UI must not present them as the same
   * thing.
   */
  isEstimate: true;
};
