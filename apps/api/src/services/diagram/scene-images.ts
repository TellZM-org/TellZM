/**
 * An image on a board is a data URL of up to 500 KB. An assistant cannot use
 * that as text, and it would fill its context: it reads a short note instead.
 * A note that comes back with a write stands for the stored image.
 */
import type { Scene, Shape } from "@axon/shared-types";

const NOTE = /^\[image[^\]]*\]$/;

export function withImageNote(shape: Shape): Shape {
  if (shape.type !== "image" || shape.imageData.length < 200) return shape;
  const type = /^data:(image\/[\w.+-]+)/.exec(shape.imageData)?.[1] ?? "image";
  return { ...shape, imageData: `[${type}, ${Math.round((shape.imageData.length * 0.75) / 1024)} KB]` };
}

export function withImageNotes<T extends { shapes: Shape[] }>(scene: T): T {
  return { ...scene, shapes: (scene.shapes ?? []).map(withImageNote) };
}

export function isImageNote(imageData: string): boolean {
  return NOTE.test(imageData);
}

export function restoreImages(incoming: Scene, stored: Scene): Scene {
  if (!incoming.shapes.some((s) => s.type === "image" && isImageNote(s.imageData))) return incoming;
  const before = new Map((stored.shapes ?? []).map((s) => [s.id, s]));
  return {
    ...incoming,
    shapes: incoming.shapes.map((s) => {
      const image = before.get(s.id);
      return s.type === "image" && isImageNote(s.imageData) && image?.type === "image" ? { ...s, imageData: image.imageData } : s;
    }),
  };
}
