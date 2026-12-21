/**
 * The images of one open whiteboard.
 *
 * Excalidraw keeps an image apart from its element: the element has a `fileId`,
 * the bytes are in a list of files. The platform keeps them together, as a data
 * URL in the shape. The API takes 500 KB for an image and 5 MB for a board, so a
 * larger image is made smaller first, and is part of the board once that is done.
 */
import type { ImageShape, Scene } from "@axon/shared-types";

/** Room for about 15 images on a board. */
export const MAX_IMAGE_BYTES = 250 * 1024;

/** `scale`: the saved size against the size on the canvas. A crop is counted in pixels of the image. */
export type BoardImage = { imageData: string; scale: number };
export type CanvasFile = { id: string; mimeType: string; dataURL: string; created: number };
export type ShrinkImage = (dataUrl: string, maxBytes: number) => Promise<{ dataUrl: string; scale: number }>;

export class WhiteboardImages {
  private readonly byFile = new Map<string, BoardImage>();
  private readonly ids = new Map<string, string>();
  private readonly started = new Set<string>();

  constructor(private readonly shrink: ShrinkImage = shrinkImage) {}

  get(fileId: unknown): BoardImage | undefined {
    return typeof fileId === "string" ? this.byFile.get(fileId) : undefined;
  }

  /** The file of a saved image: the same bytes give the same id, other bytes another one. */
  fileIdOf(imageData: string): string {
    const known = this.ids.get(imageData);
    if (known) return known;
    const id = `img-${imageData.length}-${hash(imageData)}`;
    this.ids.set(imageData, id);
    this.byFile.set(id, { imageData, scale: 1 });
    return id;
  }

  /** What Excalidraw needs to draw the images of a saved board. */
  filesOf(scene: Scene): CanvasFile[] {
    const files = new Map<string, CanvasFile>();
    for (const shape of scene.shapes) {
      const dataURL = shape.type === "image" ? toDataUrl(shape) : null;
      if (shape.type !== "image" || !dataURL) continue;
      const id = this.fileIdOf(shape.imageData);
      files.set(id, { id, mimeType: dataURL.slice(5, dataURL.search(/[;,]/)), dataURL, created: 1 });
    }
    return [...files.values()];
  }

  /**
   * Takes in the images that were added on the canvas. One that has to be made
   * smaller comes later: `onReady` is called then. True while one is under way.
   */
  collect(
    elements: readonly Record<string, unknown>[],
    files: Record<string, { dataURL?: string } | undefined>,
    on: { ready: () => void; failed: () => void },
  ): boolean {
    let waiting = false;
    for (const el of elements) {
      if (el.type !== "image" || el.isDeleted || typeof el.fileId !== "string") continue;
      const id = el.fileId;
      const dataUrl = files[id]?.dataURL;
      if (!dataUrl || this.byFile.has(id) || this.started.has(id)) continue;
      if (bytesOf(dataUrl) <= MAX_IMAGE_BYTES) {
        this.add(id, { imageData: dataUrl, scale: 1 });
        continue;
      }
      this.started.add(id); // also after a failure: the canvas reports the image again at every change
      waiting = true;
      this.shrink(dataUrl, MAX_IMAGE_BYTES).then((small) => {
        this.add(id, { imageData: small.dataUrl, scale: small.scale });
        on.ready();
      }, on.failed);
    }
    return waiting;
  }

  private add(id: string, image: BoardImage): void {
    this.byFile.set(id, image);
    // The canvas can go on with its own file, unless a crop would be off.
    if (image.scale === 1) this.ids.set(image.imageData, id);
  }
}

/** Only image data: an address in here would make everyone who opens the board fetch it. */
function toDataUrl({ imageData }: ImageShape): string | null {
  if (/^data:image\/[\w.+-]+[;,]/.test(imageData)) return imageData;
  const start = Object.entries({ iVBOR: "png", "/9j/": "jpeg", R0lGOD: "gif", UklGR: "webp" }).find(([magic]) => imageData.startsWith(magic));
  return start ? `data:image/${start[1]};base64,${imageData}` : null;
}

function bytesOf(dataUrl: string): number {
  return Math.floor(((dataUrl.length - dataUrl.indexOf(",") - 1) * 3) / 4);
}

/** 53 bits (cyrb53): enough to tell the images of one board apart. */
function hash(s: string): string {
  let a = 0xdeadbeef;
  let b = 0x41c6ce57;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    a = Math.imul(a ^ c, 2654435761);
    b = Math.imul(b ^ c, 1597334677);
  }
  a = Math.imul(a ^ (a >>> 16), 2246822507) ^ Math.imul(b ^ (b >>> 13), 3266489909);
  b = Math.imul(b ^ (b >>> 16), 2246822507) ^ Math.imul(a ^ (a >>> 13), 3266489909);
  return (4294967296 * (2097151 & b) + (a >>> 0)).toString(36);
}

async function shrinkImage(dataUrl: string, maxBytes: number): Promise<{ dataUrl: string; scale: number }> {
  const image = new Image();
  image.src = dataUrl;
  await image.decode();
  for (const factor of [1, 0.75, 0.5, 0.35, 0.2]) {
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(image.naturalWidth * factor));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * factor));
    const ctx = canvas.getContext("2d");
    if (!ctx) break;
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    let small = canvas.toDataURL("image/webp", 0.85);
    if (!small.startsWith("data:image/webp")) {
      // This browser cannot write WebP. JPEG has no transparency: white, not black.
      ctx.globalCompositeOperation = "destination-over";
      ctx.fillStyle = "#FFFFFF";
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      small = canvas.toDataURL("image/jpeg", 0.85);
    }
    if (bytesOf(small) <= maxBytes) return { dataUrl: small, scale: canvas.width / image.naturalWidth };
  }
  throw new Error("The image could not be made small enough");
}
