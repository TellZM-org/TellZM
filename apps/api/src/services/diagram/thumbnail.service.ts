/**
 * Feature 057 — generate a compact SVG thumbnail of a whiteboard scene.
 *
 * Used by the library grid and embed chooser. Stored on local disk via
 * thumbnail-storage.service; served as a static SVG by /thumbnails/:id.svg.
 * Capped at 100KB; falls back to a minimal placeholder if the scene is empty
 * or the rendered SVG would exceed the cap.
 *
 * The scene reaches this renderer straight from the Whiteboard.scene JSON
 * column (public self-heal in thumbnails.route.ts) behind a blind cast, so
 * stored rows — not the Zod write path — are the trust boundary. Every
 * scene-derived value is therefore coerced at the point of insertion:
 * numerics must be finite numbers, colours must match a strict pattern,
 * and anything that lands in an attribute is escaped on top. A crafted
 * scene can degrade the drawing, never the markup.
 */
import { STICKY_FILL, readableTextColor } from "@axon/shared-types";
import type { Scene, Shape, Connection, ShapeStyle } from "@axon/shared-types";

const THUMBNAIL_CAP_BYTES = 100 * 1024;
const THUMBNAIL_VIEWBOX_PADDING = 20;

const DEFAULT_FILL = "transparent";
const DEFAULT_STROKE = "#2E2E2E";
const DEFAULT_CONNECTION_STROKE = "#888884";

// Strict CSS-colour accept-list: hex (3-8 digits), CSS named colours
// (letters), or rgb()/rgba()/hsl()/hsla() with numeric components only.
// Anything else — including values that could carry markup or URL schemes —
// falls back to the default.
const COLOR_PATTERN =
  /^(#[0-9a-fA-F]{3,8}|[a-zA-Z]+|rgba?\(\s*[\d.]+\s*(,\s*[\d.%]+\s*){1,3}\)|hsla?\(\s*[\d.]+(deg)?\s*(,\s*[\d.%]+\s*){1,3}\))$/;

/** Coerce a scene-supplied numeric to a finite number, else the fallback. */
function num(value: unknown, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Accept a scene-supplied colour only when it matches the strict pattern. */
function color(value: unknown, fallback: string): string {
  if (typeof value !== "string" || !COLOR_PATTERN.test(value)) return fallback;
  return value;
}

export function generateThumbnailSvg(scene: Scene): string {
  const shapes: Shape[] = Array.isArray(scene.shapes)
    ? scene.shapes.filter((s): s is Shape => s !== null && typeof s === "object")
    : [];
  const connections: Connection[] = Array.isArray(scene.connections)
    ? scene.connections.filter((c): c is Connection => c !== null && typeof c === "object")
    : [];

  if (shapes.length === 0) {
    return EMPTY_THUMBNAIL;
  }

  // Compute bounding box of shapes (coerced values only)
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const s of shapes) {
    const x = num(s.x, 0);
    const y = num(s.y, 0);
    const width = num(s.width, 0);
    const height = num(s.height, 0);
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x + width);
    maxY = Math.max(maxY, y + height);
  }
  const w = Math.max(1, maxX - minX) + THUMBNAIL_VIEWBOX_PADDING * 2;
  const h = Math.max(1, maxY - minY) + THUMBNAIL_VIEWBOX_PADDING * 2;
  const ox = minX - THUMBNAIL_VIEWBOX_PADDING;
  const oy = minY - THUMBNAIL_VIEWBOX_PADDING;

  const svgShapes: string[] = [];
  for (const s of shapes) {
    const x = num(s.x, 0);
    const y = num(s.y, 0);
    const width = num(s.width, 0);
    const height = num(s.height, 0);
    const cx = x + width / 2;
    const cy = y + height / 2;
    const fill = color(s.type === "stickyNote" ? (STICKY_FILL[s.color] ?? STICKY_FILL.yellow) : s.style?.fill, DEFAULT_FILL);
    const stroke = color(s.style?.stroke, DEFAULT_STROKE);
    const sw = Math.max(1, num(s.style?.strokeWidth, 1));
    const paint = `fill="${escapeAttr(fill)}" ${strokeAttrs(stroke, sw, s.style?.strokeStyle)}`;
    if (s.type === "rectangle" || s.type === "stickyNote") {
      svgShapes.push(`<rect x="${x}" y="${y}" width="${width}" height="${height}" ${paint}/>`);
    } else if (s.type === "ellipse") {
      svgShapes.push(`<ellipse cx="${cx}" cy="${cy}" rx="${width / 2}" ry="${height / 2}" ${paint}/>`);
    } else if (s.type === "diamond") {
      svgShapes.push(`<polygon points="${cx},${y} ${x + width},${cy} ${cx},${y + height} ${x},${cy}" ${paint}/>`);
    } else if (s.type === "text") {
      svgShapes.push(words(s.content, { x, y, width, height }, s.style, stroke));
    } else if (s.type === "image") {
      svgShapes.push(`<rect x="${x}" y="${y}" width="${width}" height="${height}" fill="#E5E7EB" ${strokeAttrs(stroke, sw)}/>`);
    } else if (s.type === "line" || s.type === "freedraw") {
      const rawPoints: unknown[] = Array.isArray(s.points) ? s.points : [];
      const pts = rawPoints.slice(0, 50).map((p): Point => [x + num(Array.isArray(p) ? p[0] : undefined, 0), y + num(Array.isArray(p) ? p[1] : undefined, 0)]);
      if (pts.length >= 2) {
        const d = `M ${pts[0]} ` + pts.slice(1).map((p) => `L ${p}`).join(" ");
        svgShapes.push(`<path d="${d}" fill="none" ${strokeAttrs(stroke, sw, s.style?.strokeStyle)}/>`);
        if (s.type === "line" && s.arrowType && s.arrowType !== "none") svgShapes.push(arrowhead(pts[pts.length - 2]!, pts[pts.length - 1]!, stroke, sw));
      }
    }
    if (s.type === "rectangle" || s.type === "stickyNote" || s.type === "ellipse" || s.type === "diamond") {
      // An ellipse or a diamond has less room for words than its box.
      const inset = s.type === "ellipse" ? 0.15 : s.type === "diamond" ? 0.25 : 0;
      const box = { x: x + width * inset, y, width: width * (1 - 2 * inset), height };
      svgShapes.push(words(s.content, box, { textAlign: "center", ...s.style }, color(s.style?.textColor, readableTextColor(fill))));
    }
  }

  const byId = new Map(shapes.map((s) => [s.id, s]));
  for (const c of connections) {
    const from = byId.get(c.fromShapeId);
    const to = byId.get(c.toShapeId);
    if (!from || !to) continue;
    const start = edgeTowards(from, centre(to));
    const end = edgeTowards(to, centre(from));
    const stroke = color(c.style?.stroke, DEFAULT_CONNECTION_STROKE);
    const sw = num(c.style?.strokeWidth, 1);
    svgShapes.push(`<line x1="${start[0]}" y1="${start[1]}" x2="${end[0]}" y2="${end[1]}" ${strokeAttrs(stroke, sw, c.style?.strokeStyle)}/>`);
    if (c.arrowType !== "none") svgShapes.push(arrowhead(start, end, stroke, sw));
    const middle = { x: (start[0] + end[0]) / 2 - 60, y: (start[1] + end[1]) / 2 - 16, width: 120, height: 16 };
    svgShapes.push(words(c.label, middle, { textAlign: "center" }, readableTextColor("")));
  }

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${ox} ${oy} ${w} ${h}" width="320" height="200" preserveAspectRatio="xMidYMid meet"><rect x="${ox}" y="${oy}" width="${w}" height="${h}" fill="#FFFFFF"/>${svgShapes.join("")}</svg>`;

  if (svg.length > THUMBNAIL_CAP_BYTES) {
    return EMPTY_THUMBNAIL; // fall back if too dense
  }
  return svg;
}

type Point = [number, number];
type Box = { x: number; y: number; width: number; height: number };

const LINE_HEIGHT = 1.25;
/** Width of an average letter, in font sizes: a server cannot measure text. */
const LETTER_WIDTH = 0.52;
const MAX_LINES = 40;

/** The words of a shape, broken into lines that fit its box. */
function words(content: unknown, box: Box, style: Partial<ShapeStyle> | undefined, ink: string): string {
  if (typeof content !== "string" || !content.trim()) return "";
  const size = Math.min(Math.max(num(style?.fontSize, 14), 1), 400);
  const room = Math.max(1, Math.floor(box.width / (size * LETTER_WIDTH)));
  // Control characters are not allowed in XML, not even escaped.
  const lines = content.slice(0, 2000).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "").split("\n").flatMap((line) => wrap(line, room)).slice(0, MAX_LINES);
  const align = style?.textAlign === "center" ? "middle" : style?.textAlign === "right" ? "end" : "start";
  const x = align === "middle" ? box.x + box.width / 2 : align === "end" ? box.x + box.width : box.x;
  const step = size * LINE_HEIGHT;
  const top = box.y + box.height / 2 - ((lines.length - 1) * step) / 2;
  const spans = lines.map((line, i) => `<tspan x="${x}" y="${top + i * step}" dy="0.35em">${escapeAttr(line)}</tspan>`).join("");
  return `<text text-anchor="${align}" font-family="Helvetica, Arial, sans-serif" font-size="${size}" fill="${escapeAttr(ink)}">${spans}</text>`;
}

function wrap(line: string, room: number): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of line.split(/\s+/)) {
    if (current && current.length + 1 + word.length > room) {
      lines.push(current);
      current = word;
    } else {
      current = current ? `${current} ${word}` : word;
    }
  }
  return [...lines, current];
}

function strokeAttrs(stroke: string, width: number, strokeStyle?: unknown): string {
  const dash = strokeStyle === "dashed" ? ' stroke-dasharray="8 6"' : strokeStyle === "dotted" ? ' stroke-dasharray="2 4"' : "";
  return `stroke="${escapeAttr(stroke)}" stroke-width="${width}"${dash}`;
}

function arrowhead(from: Point, to: Point, stroke: string, width: number): string {
  const angle = (Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI;
  return `<path d="M -12,-6 L 0,0 L -12,6" fill="none" ${strokeAttrs(stroke, width)} transform="translate(${to[0]} ${to[1]}) rotate(${angle})"/>`;
}

function centre(s: Shape): Point {
  return [num(s.x, 0) + num(s.width, 0) / 2, num(s.y, 0) + num(s.height, 0) / 2];
}

/** Where a line from the middle of `s` to `target` leaves its box. */
function edgeTowards(s: Shape, target: Point): Point {
  const [cx, cy] = centre(s);
  const [dx, dy] = [target[0] - cx, target[1] - cy];
  const reach = Math.max(Math.abs(dx) / Math.max(num(s.width, 0) / 2, 0.5), Math.abs(dy) / Math.max(num(s.height, 0) / 2, 0.5));
  // Overlapping shapes: the line goes from middle to middle.
  return reach <= 1 ? [cx, cy] : [cx + dx / reach, cy + dy / reach];
}

/** A preview drawn before 2026-12-19: dark, and without the words. */
export function isOldThumbnail(svg: string): boolean {
  return /^<svg [^>]*width="320" height="200"[^>]*><rect [^>]*fill="#1A1A1A"\/>/.test(svg);
}

function escapeAttr(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const EMPTY_THUMBNAIL =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 320 200" width="320" height="200"><rect width="320" height="200" fill="#FFFFFF"/><text x="160" y="100" text-anchor="middle" dominant-baseline="middle" fill="#6b7280" font-family="Inter" font-size="14">Empty whiteboard</text></svg>';
