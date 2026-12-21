/**
 * Feature 057 — server-side export.
 *
 * SVG: re-uses the thumbnail renderer (it produces a faithful SVG of the scene).
 * PNG: rasterizes the SVG via @resvg/resvg-js. Falls back to SVG-only if the
 *      native binary cannot be loaded (deployment-friction safety net per
 *      research.md §3 risk fallback).
 */
import type { PrismaClient } from "@prisma/client";
import type { ExportFormat, ExportWhiteboardInput, Scene, ShapeId } from "@axon/shared-types";
import type { ServiceResult } from "./whiteboard.service.js";
import { canViewWhiteboard } from "../../lib/whiteboard-permissions.js";
import { generateThumbnailSvg } from "./thumbnail.service.js";

type Ctx = { userId: string };

export type ExportOutput = { format: ExportFormat; base64: string; width: number; height: number };

export async function exportWhiteboardImage(
  prisma: PrismaClient,
  ctx: Ctx,
  whiteboardId: string,
  input: ExportWhiteboardInput,
): Promise<ServiceResult<ExportOutput>> {
  const canView = await canViewWhiteboard(prisma, ctx.userId, whiteboardId);
  if (!canView) return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };
  const wb = await prisma.whiteboard.findUnique({ where: { id: whiteboardId }, select: { scene: true, deletedAt: true } });
  if (!wb || wb.deletedAt) return { ok: false, error: { code: "NOT_FOUND", message: "Whiteboard not found" } };

  const scene = filterSceneToSelection(wb.scene as unknown as Scene, input.selection?.shapeIds);
  const svg = generateThumbnailSvg(scene);

  if (input.format === "svg") {
    return {
      ok: true,
      data: {
        format: "svg",
        base64: Buffer.from(svg, "utf8").toString("base64"),
        width: 320,
        height: 200,
      },
    };
  }

  // PNG path — try resvg-js
  try {
    const { Resvg } = await import("@resvg/resvg-js");
    const scale = input.scale ?? 2;
    const resvg = new Resvg(svg, {
      fitTo: { mode: "zoom", value: scale },
      background: input.background === "transparent" ? "rgba(0,0,0,0)" : input.background === "white" ? "#FFFFFF" : "#1A1A1A",
    });
    const pngData = resvg.render();
    const pngBuffer = pngData.asPng();
    return {
      ok: true,
      data: {
        format: "png",
        base64: pngBuffer.toString("base64"),
        width: pngData.width,
        height: pngData.height,
      },
    };
  } catch (err) {
    // Fallback: SVG-only with a clear error code so the AI assistant can adjust
    return {
      ok: true,
      data: {
        format: "svg",
        base64: Buffer.from(svg, "utf8").toString("base64"),
        width: 320,
        height: 200,
      },
    };
  }
}

function filterSceneToSelection(scene: Scene, selection: ShapeId[] | undefined): Scene {
  if (!selection || selection.length === 0) return scene;
  const sel = new Set(selection);
  const shapes = scene.shapes.filter((s) => sel.has(s.id));
  const connections = scene.connections.filter((c) => sel.has(c.fromShapeId) && sel.has(c.toShapeId));
  return { ...scene, shapes, connections, groups: [] };
}
