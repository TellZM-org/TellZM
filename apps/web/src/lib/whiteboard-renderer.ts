/**
 * Feature 057 — picks the appropriate renderer (Excalidraw vs drawio) for a
 * whiteboard. Used by the standalone editor page, the inline whiteboard block,
 * and the embed block so they all behave consistently.
 *
 * Auto-detection rules:
 *   1. If only Excalidraw has data        → "excalidraw"
 *   2. If only drawio has data            → "drawio"
 *   3. If both have data                  → user preference (localStorage),
 *                                            falling back to "excalidraw"
 *   4. If neither has data                → user preference, fallback "excalidraw"
 *
 * Whether the user can toggle (and see both options) depends on whether
 * switching would discard work — when both formats hold data, the toggle is
 * always shown because no data is lost on switch.
 */
import type { Scene } from "@axon/shared-types";

export type Renderer = "excalidraw" | "drawio";

export const RENDERER_STORAGE_KEY = "axon:whiteboard:renderer";

export function readPreferredRenderer(): Renderer {
  if (typeof window === "undefined") return "excalidraw";
  const stored = window.localStorage.getItem(RENDERER_STORAGE_KEY);
  return stored === "drawio" ? "drawio" : "excalidraw";
}

export function writePreferredRenderer(r: Renderer): void {
  if (typeof window === "undefined") return;
  window.localStorage.setItem(RENDERER_STORAGE_KEY, r);
}

export function hasExcalidrawContent(scene: Scene): boolean {
  return scene.shapes.length > 0 || scene.connections.length > 0;
}

export function hasDrawioContent(scene: Scene): boolean {
  const xml = scene.drawioXml;
  if (!xml || xml.length === 0) return false;
  // Empty mxfile/mxGraphModel skeletons count as "no content".
  // Heuristic: at least one mxCell beyond the default 0/1 layer cells.
  // The default empty doc has exactly two: <mxCell id="0"/> and <mxCell id="1" parent="0"/>
  const cellCount = (xml.match(/<mxCell\b/g) ?? []).length;
  return cellCount > 2;
}

export function chooseRenderer(scene: Scene): Renderer {
  const hasEx = hasExcalidrawContent(scene);
  const hasDr = hasDrawioContent(scene);
  if (hasEx && !hasDr) return "excalidraw";
  if (hasDr && !hasEx) return "drawio";
  return readPreferredRenderer();
}
