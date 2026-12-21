/**
 * The whiteboard converter: what goes to Excalidraw comes back unchanged. It
 * used to drop the words in shapes and on connections, so opening a board
 * erased them, and to turn a free arrow into a connection to nothing, which
 * made the API refuse every save of the board. The real editor was driven with
 * the same cases in a browser when this was written.
 */
import { describe, expect, it } from "vitest";
import type { Scene, Shape } from "@axon/shared-types";
import { excalidrawToPlatform, platformToExcalidraw, type ConvertSkeleton } from "../excalidraw-bridge";

/** Stands in for `convertToExcalidrawElements`: breaks lines like it does, and makes a small box larger. */
const convert: ConvertSkeleton = (skeleton) => {
  const [el] = skeleton;
  return [{ ...el, height: Math.max(el.height, 30) }, { ...el.label, type: "text", id: "random", originalText: el.label.text, text: el.label.text.replace(" ", "\n") }];
};
const style = (more: Partial<Shape["style"]> = {}): Shape["style"] => ({ fill: "#dbeafe", stroke: "#1e1e1e", strokeWidth: 2, strokeStyle: "solid", opacity: 1, ...more });
const base = (id: string, x = 0) => ({ id, groupIds: [], x, y: 0, width: 100, height: 60, rotation: 0, zIndex: 0, locked: false, style: style() });
const scene = (shapes: Shape[], connections: Scene["connections"] = []): Scene => ({ shapes, connections, groups: [], viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1 });
const reopen = (s: Scene) => {
  const { elements } = platformToExcalidraw(s, { convert });
  return { elements, saved: excalidrawToPlatform(elements, s) };
};
const line = { strokeColor: "#1e1e1e", strokeWidth: 2, strokeStyle: "solid", opacity: 100, groupIds: [] };

describe("words in shapes", () => {
  it.each([
    { ...base("a"), type: "rectangle", content: "Plan the launch" },
    { ...base("a"), type: "ellipse", content: "Two\nlines" },
    { ...base("a"), type: "diamond", content: "Good?" },
    { ...base("a"), type: "stickyNote", content: "Call the printer", color: "pink" },
  ] as Shape[])("$type: shown as a text of the shape, and kept by a save", (shape) => {
    const { elements, saved } = reopen(scene([shape]));
    expect(elements).toHaveLength(2);
    expect(elements[0]!.boundElements).toEqual([{ type: "text", id: elements[1]!.id }]);
    expect(elements[1]).toMatchObject({ type: "text", containerId: "a" });
    expect(saved.shapes).toHaveLength(1);
    expect(saved.shapes[0]).toMatchObject({ type: shape.type, content: (shape as { content: string }).content });
    expect(reopen(saved).saved).toEqual(saved);
  });

  it("typed in the editor: the words become the shape's, with their look", () => {
    const { elements } = platformToExcalidraw(scene([{ ...base("a"), type: "rectangle", content: "" }]), { convert });
    expect(elements).toHaveLength(1);
    const typed = { ...line, id: "t1", type: "text", containerId: "a", text: "New\nwords", originalText: "New words", fontSize: 20, fontFamily: 5, textAlign: "left", verticalAlign: "top", strokeColor: "#e03131", x: 1, y: 1, width: 9, height: 9 };
    const saved = excalidrawToPlatform([...elements, typed], scene([]));
    expect(saved.shapes).toHaveLength(1);
    expect(saved.shapes[0]).toMatchObject({ content: "New words", style: { fontSize: 20, fontFamily: "5", textAlign: "left", verticalAlign: "top", textColor: "#e03131" } });
    const again = platformToExcalidraw(saved, { convert, current: [typed] }).elements[1]!;
    expect(again).toMatchObject({ id: "t1", fontFamily: 5, strokeColor: "#e03131" });
  });

  it("about to be typed: the empty text of an open shape stays when the board is drawn again", () => {
    const typing = { ...line, id: "t1", type: "text", containerId: "a", text: "" };
    const { elements } = platformToExcalidraw(scene([{ ...base("a"), type: "rectangle", content: "" }]), { convert, current: [typing] });
    expect(elements).toMatchObject([{ id: "a", boundElements: [{ type: "text", id: "t1" }] }, { id: "t1", text: "" }]);
  });

  it("removed in the editor: the shape is empty, and a text without its shape stands alone", () => {
    const s = scene([{ ...base("a"), type: "rectangle", content: "Old" }]);
    const [box, text] = platformToExcalidraw(s, { convert }).elements as [Record<string, unknown>, Record<string, unknown>];
    expect(excalidrawToPlatform([box, { ...text, isDeleted: true }], s).shapes).toMatchObject([{ id: "a", content: "" }]);
    expect(excalidrawToPlatform([{ ...box, isDeleted: true }, { ...text, x: 0, y: 0, width: 5, height: 5 }], s).shapes).toMatchObject([{ type: "text" }]);
  });

  it("can be read on the fill: dark ink on light, white on dark", () => {
    const inks = (fill: string) => platformToExcalidraw(scene([{ ...base("a"), type: "rectangle", content: "x", style: style({ fill }) }]), { convert }).elements[1]!.strokeColor;
    expect(["#fff", "transparent", "#FFF59D", "#1A1A1A", "#000"].map(inks)).toEqual(["#1e1e1e", "#1e1e1e", "#1e1e1e", "#ffffff", "#ffffff"]);
  });

  it("stay out of the groups: the API refuses a group with an unknown member", () => {
    const grouped = { ...base("a"), groupIds: ["g"], type: "rectangle" as const, content: "x" };
    const { elements } = platformToExcalidraw(scene([grouped]), { convert });
    expect(elements[1]!.groupIds).toEqual(["g"]);
    const frame = { ...line, id: "f", type: "frame", groupIds: ["g"], x: 0, y: 0, width: 1, height: 1 };
    expect(excalidrawToPlatform([...elements, frame], scene([])).groups).toEqual([{ id: "g", shapeIds: ["a"], parentGroupId: null }]);
  });
});

describe("arrows and lines", () => {
  const two: Shape[] = [{ ...base("a"), type: "rectangle", content: "" }, { ...base("b", 300), type: "rectangle", content: "" }];
  const c = { id: "c", fromShapeId: "a", toShapeId: "b", arrowType: "simple" as const, style: { stroke: "#495057", strokeWidth: 2, strokeStyle: "solid" as const } };

  it("a connection keeps its label and its bends, and stops at the edge of its shapes", () => {
    const s = scene(two, [{ ...c, label: "then", waypoints: [[200, -50]] }]);
    expect(reopen(s).saved.connections).toEqual(s.connections);
    const arrow = reopen(scene(two, [c])).elements.find((el) => el.type === "arrow")!;
    expect([arrow.x, arrow.x + arrow.width]).toEqual([104, 296]);
  });

  it("an arrow that joins fewer than two shapes is kept as an arrow, not as a connection", () => {
    const arrow = { ...line, id: "f", type: "arrow", x: 5, y: 5, width: 80, height: 0, points: [[0, 0], [80, 0]], startBinding: { elementId: "a" }, endBinding: null, endArrowhead: "arrow" };
    const saved = excalidrawToPlatform([...platformToExcalidraw(scene(two), { convert }).elements, arrow], scene(two));
    expect(saved.connections).toEqual([]);
    expect(saved.shapes[2]).toMatchObject({ id: "f", type: "line", arrowType: "simple", height: 1 });
    expect(reopen(saved).elements.at(-1)).toMatchObject({ type: "arrow", endArrowhead: "arrow", points: [[0, 0], [80, 0]] });
    expect(reopen(saved).saved).toEqual(saved);
  });

  it("a flat line has a size the API accepts", () => {
    const flat = { ...line, id: "l", type: "line", x: 0, y: 0, width: 200, height: 0, points: [[0, 0], [200, 0]] };
    expect(excalidrawToPlatform([flat], scene([])).shapes[0]).toMatchObject({ width: 200, height: 1 });
  });
});

it("round corners and curved arrows are kept", () => {
  const round = style({ rounded: true });
  const board = scene(
    [{ ...base("a"), type: "rectangle", content: "", style: round }, { ...base("b", 300), type: "diamond", content: "", style: round }, { ...base("c", 600), type: "rectangle", content: "" }],
    [{ id: "ab", fromShapeId: "a", toShapeId: "b", arrowType: "simple", style: { stroke: "#1e1e1e", strokeWidth: 2, strokeStyle: "solid", rounded: true } }],
  );
  const { elements, saved } = reopen(board);
  expect(elements.map((el) => el.roundness?.type)).toEqual([3, 2, undefined, 2]);
  expect(saved.shapes.map((s) => s.style.rounded)).toEqual([true, true, undefined]);
  expect(saved.connections[0]!.style.rounded).toBe(true);
});
