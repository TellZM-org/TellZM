/**
 * Feature 057 — drawio (mxGraph) service for the alternative whiteboard
 * renderer. Stores XML in `Whiteboard.scene.drawioXml`; coexists with the
 * Excalidraw structured shape model on the same row.
 *
 * Validation is deliberately lightweight — drawio's XML is large and
 * extensible, so we only check structural sanity (well-formed mxfile or
 * mxGraphModel root) and the 5MB size cap. The drawio editor itself enforces
 * deeper schema rules.
 */
import zlib from "node:zlib";
import type { PrismaClient, Prisma } from "@prisma/client";
import type {
  Scene,
  DrawioPageMeta,
  GetDrawioOutput,
  AppendDrawioPageInput,
} from "@axon/shared-types";
import type { ServiceResult } from "./whiteboard.service.js";
import { canEditWhiteboard, getWhiteboardAccess } from "../../lib/whiteboard-permissions.js";
import { fireAndForget } from "../../lib/fire-and-forget.js";
import { recordSnapshot } from "../entity-snapshot/entity-snapshot.service.js";
import { SCENE_SIZE_CAP_BYTES } from "./shape-validation.js";

type Ctx = { userId: string };

export const EMPTY_DRAWIO_XML =
  '<mxfile host="axon" type="embed"><diagram id="default" name="Page-1"><mxGraphModel dx="1000" dy="600" grid="1" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="1" pageScale="1" pageWidth="850" pageHeight="1100" math="0" shadow="0"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel></diagram></mxfile>';

/**
 * Inspect the XML and pull out per-page metadata. Tolerant of whitespace,
 * attribute order, and CDATA. Drawio's mxfile container is well-defined
 * enough that string regex is reliable here; we keep an XML parser dep out
 * of the API surface.
 */
export function parseDrawioPages(xml: string): DrawioPageMeta[] {
  const out: DrawioPageMeta[] = [];
  const diagramRe = /<diagram\b([^>]*)>/gi;
  let match: RegExpExecArray | null;
  let index = 0;
  while ((match = diagramRe.exec(xml)) !== null) {
    index += 1;
    const attrs = match[1] ?? "";
    const idMatch = /\bid="([^"]*)"/.exec(attrs);
    const nameMatch = /\bname="([^"]*)"/.exec(attrs);
    out.push({
      id: idMatch?.[1] ?? `page-${index}`,
      name: nameMatch?.[1] ?? `Page-${index}`,
      index,
    });
  }
  return out;
}

/**
 * Decompress a single <diagram> body if drawio stored it compressed.
 * drawio's compressed form is `base64( deflateRaw( encodeURIComponent(xml) ) )`;
 * the uncompressed form is raw `<mxGraphModel>…` (when the editor is configured
 * with `compressXml: false`). A body that already starts with `<` (raw XML) or
 * is empty is returned untouched, and anything that fails to inflate/decode is
 * left as-is — so this is safe and idempotent on already-normal content.
 */
function decompressDiagramBody(body: string): string {
  const trimmed = body.trim();
  if (trimmed.length === 0 || trimmed.startsWith("<")) return body;
  try {
    const inflated = zlib.inflateRawSync(Buffer.from(trimmed, "base64")).toString("utf8");
    return decodeURIComponent(inflated);
  } catch {
    return body;
  }
}

/**
 * Normalize drawio XML so every <diagram> body is the readable, uncompressed
 * mxGraphModel. Applied on read (so the MCP tools and editor always get plain
 * XML) and on write (so nothing is persisted compressed). Idempotent.
 */
export function normalizeDrawioXml(xml: string): string {
  return xml.replace(
    /(<diagram\b[^>]*>)([\s\S]*?)(<\/diagram>)/gi,
    (_full, open: string, innerBody: string, close: string) =>
      `${open}${decompressDiagramBody(innerBody)}${close}`,
  );
}

/** Quick structural validity check — accept either <mxfile> or bare <mxGraphModel>. */
export function looksLikeDrawioXml(xml: string): boolean {
  const trimmed = xml.trim();
  if (trimmed.length === 0) return false;
  // Allow a leading XML declaration before the root element.
  const stripped = trimmed.replace(/^<\?xml[^?]*\?>\s*/i, "");
  return /^<mxfile\b/i.test(stripped) || /^<mxGraphModel\b/i.test(stripped);
}

function isDrawioEmpty(xml: string): boolean {
  // The default skeleton has exactly two <mxCell>s (id=0 and id=1).
  const cellCount = (xml.match(/<mxCell\b/g) ?? []).length;
  return cellCount <= 2;
}

async function loadEditableWhiteboard(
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
  // drawio XML ops only apply to kind=diagram. Whiteboards (Excalidraw) use the
  // structured shape API; mutating drawioXml on them would store data the
  // Excalidraw editor never reads.
  if (wb.kind !== "diagram") {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "This is an Excalidraw whiteboard. Use the structured shape API (add_shape, add_connection, etc.) instead of drawio XML tools.",
      },
    };
  }
  return { ok: true, data: wb.scene as unknown as Scene };
}

async function loadViewableWhiteboard(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
): Promise<ServiceResult<Scene>> {
  const access = await getWhiteboardAccess(prisma, ctx.userId, whiteboardId);
  if (access === "NONE") return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  const wb = await prisma.whiteboard.findUnique({
    where: { id: whiteboardId },
    select: { scene: true, deletedAt: true, kind: true },
  });
  if (!wb || wb.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  if (wb.kind !== "diagram") {
    return {
      ok: false,
      error: {
        code: "VALIDATION_ERROR",
        message: "This row is not a drawio diagram. drawio tools only apply to kind=diagram rows.",
      },
    };
  }
  return { ok: true, data: wb.scene as unknown as Scene };
}

async function persistDrawio(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  scene: Scene,
  newXml: string,
): Promise<{ ok: true } | { ok: false; error: { code: string; message: string } }> {
  if (!looksLikeDrawioXml(newXml)) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "XML must start with <mxfile> or <mxGraphModel>" } };
  }
  const next: Scene = { ...scene, drawioXml: newXml };
  const serialized = JSON.stringify(next);
  if (serialized.length > SCENE_SIZE_CAP_BYTES) {
    return { ok: false, error: { code: "SCENE_TOO_LARGE", message: `Scene exceeds 5MB cap (got ${serialized.length} bytes)` } };
  }
  await prisma.whiteboard.update({
    where: { id: whiteboardId },
    data: {
      scene: next as unknown as Prisma.InputJsonValue,
      // Authoritative MCP write: bump the concurrency revision so an open
      // browser tab's next full-scene export (carrying the pre-write revision)
      // is rejected as STALE rather than clobbering this content.
      sceneRevision: { increment: 1 },
    },
  });
  // No new thumbnail: the server cannot draw drawio XML, so one from here said
  // "Empty whiteboard". The web editor uploads its own when the board is opened.
  // Fire-and-forget debounced snapshot — captures the post-mutation diagram state.
  fireAndForget(recordSnapshot(prisma, {
    entityType: "DIAGRAM",
    entityId: whiteboardId,
    source: "USER",
    authorId: ctx.userId,
  }), "diagram:drawio-snapshot");
  return { ok: true };
}

// ─── Public service API ──────────────────────────────────────────

export async function getDrawioXml(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
): Promise<ServiceResult<GetDrawioOutput>> {
  const sceneRes = await loadViewableWhiteboard(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as ServiceResult<GetDrawioOutput>;
  // Always hand back the uncompressed form — legacy rows (or any save that
  // bypassed the editor's compressXml:false) may hold a compressed <diagram>
  // body that would otherwise reach the MCP tools as an unreadable blob.
  const xml = normalizeDrawioXml(sceneRes.data.drawioXml ?? EMPTY_DRAWIO_XML);
  return {
    ok: true,
    data: {
      whiteboardId,
      xml,
      pages: parseDrawioPages(xml),
      isEmpty: isDrawioEmpty(xml),
    },
  };
}

export async function setDrawioXml(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  xml: string,
): Promise<ServiceResult<GetDrawioOutput>> {
  const sceneRes = await loadEditableWhiteboard(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as ServiceResult<GetDrawioOutput>;
  // Never store compressed: normalize the incoming XML, and persist/return the
  // normalized form so the diagram is readable at rest and to every reader.
  const normalized = normalizeDrawioXml(xml);
  const persistRes = await persistDrawio(prisma, ctx, whiteboardId, sceneRes.data, normalized);
  if (!persistRes.ok) return persistRes;
  return {
    ok: true,
    data: {
      whiteboardId,
      xml: normalized,
      pages: parseDrawioPages(normalized),
      isEmpty: isDrawioEmpty(normalized),
    },
  };
}

export async function clearDrawioXml(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
): Promise<ServiceResult<GetDrawioOutput>> {
  return setDrawioXml(prisma, ctx, whiteboardId, EMPTY_DRAWIO_XML);
}

export async function appendDrawioPage(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  input: AppendDrawioPageInput,
): Promise<ServiceResult<GetDrawioOutput>> {
  const sceneRes = await loadEditableWhiteboard(prisma, ctx, whiteboardId);
  if (!sceneRes.ok) return sceneRes as ServiceResult<GetDrawioOutput>;
  const scene = sceneRes.data;
  const current = scene.drawioXml ?? EMPTY_DRAWIO_XML;
  if (!looksLikeDrawioXml(current)) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "Current drawio XML is malformed" } };
  }

  const name = (input.name ?? "").trim();
  if (name.length < 1 || name.length > 80) {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "name must be 1–80 chars" } };
  }

  const pageId = `p-${Date.now().toString(36)}`;
  const content =
    input.content ??
    '<mxGraphModel dx="1000" dy="600" grid="1" gridSize="10"><root><mxCell id="0"/><mxCell id="1" parent="0"/></root></mxGraphModel>';
  const escapedName = name.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const newDiagram = `<diagram id="${pageId}" name="${escapedName}">${content}</diagram>`;

  let nextXml: string;
  if (/<\/mxfile\s*>/i.test(current)) {
    // Insert before closing </mxfile>
    nextXml = current.replace(/<\/mxfile\s*>/i, `${newDiagram}</mxfile>`);
  } else if (/<mxGraphModel\b/i.test(current.trim().replace(/^<\?xml[^?]*\?>\s*/i, ""))) {
    // Bare mxGraphModel — wrap in mxfile and append the new diagram
    nextXml = `<mxfile host="axon" type="embed"><diagram id="page-1" name="Page-1">${current}</diagram>${newDiagram}</mxfile>`;
  } else {
    return { ok: false, error: { code: "VALIDATION_ERROR", message: "Cannot append page to malformed XML" } };
  }

  // Normalize the whole document — the pre-existing pages may have been stored
  // compressed, and we never want to persist a compressed body.
  const normalized = normalizeDrawioXml(nextXml);
  const persistRes = await persistDrawio(prisma, ctx, whiteboardId, scene, normalized);
  if (!persistRes.ok) return persistRes;
  return {
    ok: true,
    data: {
      whiteboardId,
      xml: normalized,
      pages: parseDrawioPages(normalized),
      isEmpty: isDrawioEmpty(normalized),
    },
  };
}

export async function listDrawioPages(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
): Promise<ServiceResult<{ pages: DrawioPageMeta[] }>> {
  const r = await getDrawioXml(prisma, ctx, whiteboardId);
  if (!r.ok) return r;
  return { ok: true, data: { pages: r.data.pages } };
}
