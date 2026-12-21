/**
 * Thumbnail escaping tests (spec 078, T070 item 1).
 *
 * The thumbnail renderer runs on data read straight out of the Whiteboard.scene
 * JSON column behind a public route (thumbnails.route.ts self-heal path). The
 * write path validates scenes with Zod, but stored rows are the trust boundary
 * here: a crafted or stale row may carry strings where the type says "number".
 * The renderer must therefore coerce every scene-derived value at the point of
 * insertion:
 *
 *   - numeric fields → finite numbers only (fallback on anything else)
 *   - colours → strict pattern or default
 *   - attribute values → escapeAttr even after validation
 *
 * Controls: the benign scene renders with its words, and the empty-scene
 * fallback must stay put. An attack case only counts when its
 * control passes.
 */
import { describe, it, expect } from "vitest";
import { generateThumbnailSvg, isOldThumbnail } from "../thumbnail.service.js";
import type { Scene } from "@axon/shared-types";

const benignScene: Scene = {
  shapes: [
    { id: "shp_r1", groupIds: [], x: 10, y: 20, width: 100, height: 50, rotation: 0, zIndex: 0, locked: false,
      type: "rectangle", content: "Hello",
      style: { fill: "#dbeafe", stroke: "#1e1e1e", strokeWidth: 2, strokeStyle: "solid", opacity: 1 } },
    { id: "shp_e1", groupIds: [], x: 150, y: 30, width: 80, height: 40, rotation: 0, zIndex: 1, locked: false,
      type: "ellipse", content: "",
      style: { fill: "transparent", stroke: "#64748b", strokeWidth: 1, strokeStyle: "dashed", opacity: 1 } },
    { id: "shp_d1", groupIds: [], x: 300, y: 10, width: 60, height: 60, rotation: 0, zIndex: 2, locked: false,
      type: "diamond", content: "",
      style: { fill: "#fef3c7", stroke: "#fbbf24", strokeWidth: 1.5, strokeStyle: "solid", opacity: 1 } },
    { id: "shp_t1", groupIds: [], x: 0, y: 100, width: 120, height: 30, rotation: 0, zIndex: 3, locked: false,
      type: "text", content: "Plain note",
      style: { fill: "transparent", stroke: "#2E2E2E", strokeWidth: 1, strokeStyle: "solid", opacity: 1 } },
    { id: "shp_f1", groupIds: [], x: 200, y: 120, width: 20, height: 20, rotation: 0, zIndex: 4, locked: false,
      type: "freedraw", points: [[0, 0], [10, 5], [20, 10]],
      style: { fill: "transparent", stroke: "#f87171", strokeWidth: 2, strokeStyle: "solid", opacity: 1 } },
  ],
  connections: [
    { id: "con_1", fromShapeId: "shp_r1", toShapeId: "shp_e1", arrowType: "simple",
      style: { stroke: "#888884", strokeWidth: 2, strokeStyle: "solid" } },
  ],
  groups: [],
  viewport: { x: 0, y: 0, zoom: 1 },
  schemaVersion: 1,
};

/**
 * A scene as a crafted/stale DB row could hold it: strings in fields the
 * Scene type declares numeric, hostile text content, hostile colours. Built
 * as a plain JSON literal and cast through JSON round-trip — the runtime
 * contract is "whatever JSON.parse can produce", not the TS type.
 */
function attackScene(): Scene {
  const raw = {
    shapes: [
      // Text content + a string smuggled into x (declared number).
      { id: "shp_tx", groupIds: [], x: '0" onload="alert(1)', y: 0, width: 10, height: 10,
        rotation: 0, zIndex: 0, locked: false, type: "text", content: "</text><script>alert(1)</script>",
        style: { fill: "#dbeafe", stroke: "#2E2E2E", strokeWidth: 1, strokeStyle: "solid", opacity: 1 } },
      // Hostile colour value.
      { id: "shp_rx", groupIds: [], x: 0, y: 0, width: 10, height: 10,
        rotation: 0, zIndex: 1, locked: false, type: "rectangle", content: "",
        style: { fill: 'red" onload="alert(1)', stroke: "#2E2E2E", strokeWidth: 1, strokeStyle: "solid", opacity: 1 } },
      // javascript: URL where a colour goes (Scene carries no href fields).
      { id: "shp_rj", groupIds: [], x: 0, y: 0, width: 10, height: 10,
        rotation: 0, zIndex: 2, locked: false, type: "rectangle", content: "",
        style: { fill: "javascript:alert(1)", stroke: "#2E2E2E", strokeWidth: 1, strokeStyle: "solid", opacity: 1 } },
      // String smuggled into a freedraw point pair + hostile stroke.
      { id: "shp_fd", groupIds: [], x: 0, y: 0, width: 10, height: 10,
        rotation: 0, zIndex: 3, locked: false, type: "freedraw",
        points: [['5" onload="alert(1)', 5], [10, 10]],
        style: { fill: "transparent", stroke: "javascript:alert(1)", strokeWidth: 1, strokeStyle: "solid", opacity: 1 } },
    ],
    connections: [
      // String smuggled into connection strokeWidth + hostile stroke.
      { id: "con_1", fromShapeId: "shp_rx", toShapeId: "shp_rj", arrowType: "simple",
        style: { stroke: "javascript:alert(1)", strokeWidth: '2" onload="alert(1)', strokeStyle: "solid" } },
    ],
    groups: [],
    viewport: { x: 0, y: 0, zoom: 1 },
    schemaVersion: 1,
  };
  return JSON.parse(JSON.stringify(raw)) as Scene;
}

describe("generateThumbnailSvg escaping", () => {
  it("CONTROL: benign scene renders its shapes and its words", () => {
    const svg = generateThumbnailSvg(benignScene);
    expect(svg).toContain('<rect x="10" y="20" width="100" height="50" fill="#dbeafe" stroke="#1e1e1e" stroke-width="2"/>');
    expect(svg).toContain(">Hello</tspan>");
    expect(svg).toContain(">Plain note</tspan>");
    expect(svg).toContain('<path d="M 200,120 L 210,125 L 220,130"');
  });

  it("CONTROL: empty scene falls back to the static placeholder", () => {
    const svg = generateThumbnailSvg({ shapes: [], connections: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1 });
    expect(svg).toContain("Empty whiteboard");
    expect(svg).not.toContain("onload=");
  });

  it("CONTROL: benign named and hex colours survive rendering", () => {
    const scene: Scene = {
      ...benignScene,
      shapes: [
        { ...benignScene.shapes[0]!, style: { ...benignScene.shapes[0]!.style, fill: "yellow", stroke: "#fbbf24" } },
      ],
      connections: [],
    };
    const svg = generateThumbnailSvg(scene);
    expect(svg).toContain('fill="yellow"');
    expect(svg).toContain('stroke="#fbbf24"');
  });

  it("attack scene: hostile text, colour and numeric payloads inject nothing", () => {
    const svg = generateThumbnailSvg(attackScene());
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("onload=");
    expect(svg).not.toContain("javascript:");
    expect(svg).toContain("&lt;script&gt;");
  });

  it("values of the wrong type in the text fields draw nothing and break nothing", () => {
    const odd = JSON.parse(JSON.stringify(benignScene));
    odd.shapes[0].content = { a: 1 };
    odd.shapes[1] = { ...odd.shapes[1], content: "x", style: { fontSize: '9" onload="a', textAlign: '"><script>', textColor: 'red" onload="a' } };
    odd.shapes[2].style = null;
    odd.connections[0].label = ["<script>"];
    const svg = generateThumbnailSvg(odd);
    expect(svg).toMatch(/^<svg .*<\/svg>$/);
    expect(svg).not.toMatch(/<script|onload=|NaN|undefined|Infinity/);
  });
});

describe("what a preview shows", () => {
  const one = (shape: object, connections: Scene["connections"] = []) =>
    generateThumbnailSvg({ ...benignScene, shapes: [{ ...benignScene.shapes[0]!, ...shape } as Scene["shapes"][number], benignScene.shapes[1]!], connections });

  it("is drawn on white, like the board", () => {
    expect(one({})).toMatch(/^<svg [^>]*><rect [^>]*fill="#FFFFFF"\/>/);
    expect(isOldThumbnail(one({ style: { ...benignScene.shapes[0]!.style, fill: "#1A1A1A" } }))).toBe(false);
  });

  it("a sticky note has its own colour, and long words are broken into lines", () => {
    const svg = one({ type: "stickyNote", color: "pink", content: "Call the printer before Friday noon" });
    expect(svg).toContain('fill="#F8BBD0"');
    expect(svg.match(/<tspan/g)!.length).toBeGreaterThan(1);
  });

  it("words are light on a dark shape, unless they have a colour", () => {
    const dark = { ...benignScene.shapes[0]!.style, fill: "#1A1A1A" };
    expect(one({ style: dark })).toContain('fill="#ffffff"><tspan');
    expect(one({ style: { ...dark, textColor: "#e03131" } })).toContain('fill="#e03131"><tspan');
  });

  it("a connection stops at its shapes, with its arrow and its label", () => {
    const svg = one({}, [{ ...benignScene.connections[0]!, label: "then" }]);
    expect(svg).toContain('<line x1="110"');
    expect(svg).toContain("rotate(");
    expect(svg).toContain(">then</tspan>");
  });
});
