import { describe, expect, it } from "vitest";
import type { Scene } from "@axon/shared-types";
import { SceneSchema } from "../shape-validation.js";

/** Zod drops a field it does not know without a word, and a save would then lose it. */
describe("SceneSchema", () => {
  it("keeps every field the whiteboard editor saves", () => {
    const base = { groupIds: [], x: 0, y: 0, width: 80, height: 40, rotation: 0, zIndex: 0, locked: false };
    const style = { fill: "#fff", stroke: "#000", strokeWidth: 1, strokeStyle: "solid" as const, opacity: 1, fontSize: 14, fontFamily: "1", textAlign: "left" as const, verticalAlign: "top" as const, textColor: "#111", rounded: true };
    const scene: Scene = {
      shapes: [
        { ...base, id: "r", type: "rectangle", content: "Words", style },
        { ...base, id: "i", type: "image", imageData: "data:image/png;base64,AA==", alt: "A", crop: { x: 1, y: 2, width: 3, height: 4, naturalWidth: 5, naturalHeight: 6 }, flip: [-1, 1], style },
        { ...base, id: "l", type: "line", points: [[0, 0], [5, 5]], arrowType: "simple", label: "to", style },
      ],
      connections: [{ id: "c", fromShapeId: "r", toShapeId: "i", label: "then", arrowType: "dot", waypoints: [[1, 1]], style: { stroke: "#000", strokeWidth: 1, strokeStyle: "dashed", rounded: true } }],
      groups: [],
      viewport: { x: 0, y: 0, zoom: 1 },
      schemaVersion: 1,
    };
    expect(SceneSchema.parse(scene)).toEqual(scene);
  });
});
