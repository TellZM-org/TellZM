"use client";

import type { WhiteboardSnapshotPayload } from "@axon/shared-types";
import { DrawioPreview } from "./DrawioPreview";

/**
 * Read-only preview of a whiteboard / diagram snapshot.
 *
 * For DIAGRAM snapshots that carry a `drawioXml` payload, we mount a real
 * read-only drawio iframe so users see the diagram exactly as it was. For
 * WHITEBOARD snapshots (excalidraw) and legacy DIAGRAM snapshots without a
 * drawioXml, we fall back to the captured SVG thumbnail + structural summary.
 *
 * Scene shape varies by editor (excalidraw / drawio / custom) — we cast to a
 * loose shape once at the JSON boundary.
 */
export function WhiteboardDiffView({ payload }: { payload: WhiteboardSnapshotPayload }) {
  // Loose cast at the Json boundary — different editors store slightly different shapes.
  const scene = payload.scene as unknown as {
    shapes?: unknown[];
    connections?: unknown[];
    drawioXml?: string;
  };

  const hasDrawioXml =
    payload.entityType === "DIAGRAM" &&
    typeof scene?.drawioXml === "string" &&
    scene.drawioXml.length > 0;

  if (hasDrawioXml) {
    return (
      <div className="h-full flex flex-col">
        <header className="px-6 py-3 border-b border-border bg-surface">
          <h1 className="text-lg font-semibold text-text">{payload.title}</h1>
          <div className="text-xs text-text-muted mt-0.5">Diagram · read-only preview</div>
        </header>
        <div className="flex-1 min-h-0">
          <DrawioPreview drawioXml={scene.drawioXml as string} />
        </div>
      </div>
    );
  }

  // Fallback: thumbnail + stats (existing behavior, unchanged)
  const shapeCount = Array.isArray(scene?.shapes) ? scene.shapes.length : 0;
  const connectionCount = Array.isArray(scene?.connections) ? scene.connections.length : 0;

  return (
    <div className="h-full overflow-y-auto p-6 max-w-3xl mx-auto">
      <h1 className="text-2xl font-semibold text-text mb-4">{payload.title}</h1>
      {payload.thumbnailSvg ? (
        <div className="bg-surface border border-border rounded p-3 mb-4">
          {/* The stored preview is shown as an image, never inserted as
              markup: an SVG loaded through <img> runs no script, so text
              that only claims to be an SVG cannot add elements to the page. */}
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            src={svgImageSrc(payload.thumbnailSvg)}
            alt={`Preview of this version of ${payload.title}`}
            className="block max-w-full h-auto mx-auto"
          />
        </div>
      ) : (
        <div className="text-text-muted text-sm italic mb-4">
          No thumbnail captured for this version.
        </div>
      )}
      <dl className="grid grid-cols-2 gap-2 text-sm">
        <dt className="text-text-muted">Kind</dt>
        <dd className="text-text">{payload.entityType}</dd>
        <dt className="text-text-muted">Shapes</dt>
        <dd className="text-text">{shapeCount}</dd>
        <dt className="text-text-muted">Connections</dt>
        <dd className="text-text">{connectionCount}</dd>
      </dl>
    </div>
  );
}

function svgImageSrc(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}
