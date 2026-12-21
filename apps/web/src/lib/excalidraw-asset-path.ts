/** Absolute path from the site root; works on nested routes (spec 081 T079). */
export const EXCALIDRAW_ASSET_PATH = "/vendor/excalidraw/";

export function ensureExcalidrawAssetPath(): void {
  if (typeof window === "undefined") return;
  if (!window.EXCALIDRAW_ASSET_PATH) {
    window.EXCALIDRAW_ASSET_PATH = EXCALIDRAW_ASSET_PATH;
  }
}

declare global {
  interface Window {
    EXCALIDRAW_ASSET_PATH?: string | string[];
  }
}