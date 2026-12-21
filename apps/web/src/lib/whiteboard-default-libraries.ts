/**
 * Feature 057 — default Excalidraw library items bundled with every whiteboard.
 *
 * Loaded via `initialData.libraryItems` on the Excalidraw editor. They appear in
 * the editor's left-side library panel out of the box; users can drag them onto
 * the canvas. Workspace-wide shape persistence (so users can publish their own
 * shared libraries) is a future iteration — for v1, we ship a curated starter
 * pack covering 90% of common diagramming needs.
 *
 * Categories:
 *   - Flowchart   (process, decision, start/end, input/output, subprocess)
 *   - Sticky notes (yellow, pink, blue, green)
 *   - Containers  (frame, swim lane)
 *   - Architecture (client, server, database)
 */

/* eslint-disable @typescript-eslint/no-explicit-any */
type ExEl = Record<string, any>;
type LibraryItem = {
  id: string;
  status: "published" | "unpublished";
  elements: ExEl[];
  name: string;
  created: number;
};

const NOW = 1735689600000; // 2026-01-01 — fixed so library item ids are stable
let seedCounter = 1;
const seed = () => seedCounter++;

function baseEl(overrides: ExEl): ExEl {
  return {
    id: `lib-${seed()}`,
    angle: 0,
    strokeColor: "#1e1e1e",
    backgroundColor: "transparent",
    fillStyle: "solid",
    strokeWidth: 2,
    strokeStyle: "solid",
    roughness: 1,
    opacity: 100,
    groupIds: [],
    seed: seed(),
    versionNonce: seed(),
    isDeleted: false,
    boundElements: [],
    updated: NOW,
    link: null,
    locked: false,
    customData: null,
    frameId: null,
    roundness: null,
    ...overrides,
  };
}

function rect(x: number, y: number, w: number, h: number, opts: ExEl = {}): ExEl {
  return baseEl({ type: "rectangle", x, y, width: w, height: h, ...opts });
}

function ellipse(x: number, y: number, w: number, h: number, opts: ExEl = {}): ExEl {
  return baseEl({ type: "ellipse", x, y, width: w, height: h, ...opts });
}

function diamond(x: number, y: number, w: number, h: number, opts: ExEl = {}): ExEl {
  return baseEl({ type: "diamond", x, y, width: w, height: h, ...opts });
}

function text(x: number, y: number, content: string, opts: ExEl = {}): ExEl {
  return baseEl({
    type: "text",
    x,
    y,
    width: opts.width ?? Math.max(60, content.length * 9),
    height: opts.height ?? 24,
    text: content,
    fontSize: 16,
    fontFamily: 1,
    textAlign: "center",
    verticalAlign: "middle",
    baseline: 18,
    containerId: opts.containerId ?? null,
    originalText: content,
    autoResize: true,
    lineHeight: 1.25,
    ...opts,
  });
}

function rectWithText(label: string, w = 160, h = 60, fill = "transparent", round = false): ExEl[] {
  const r = rect(0, 0, w, h, {
    backgroundColor: fill,
    fillStyle: fill === "transparent" ? "solid" : "solid",
    roundness: round ? { type: 3 } : null,
  });
  const t = text(0, h / 2 - 12, label, {
    width: w,
    containerId: r.id,
    textAlign: "center",
  });
  r.boundElements = [{ type: "text", id: t.id }];
  return [r, t];
}

function diamondWithText(label: string, w = 160, h = 100): ExEl[] {
  const d = diamond(0, 0, w, h, { backgroundColor: "#fef3c7" });
  const t = text(0, h / 2 - 12, label, { width: w, containerId: d.id });
  d.boundElements = [{ type: "text", id: t.id }];
  return [d, t];
}

function ellipseWithText(label: string, w = 140, h = 60, fill = "#dcfce7"): ExEl[] {
  const e = ellipse(0, 0, w, h, { backgroundColor: fill });
  const t = text(0, h / 2 - 12, label, { width: w, containerId: e.id });
  e.boundElements = [{ type: "text", id: t.id }];
  return [e, t];
}

// Custom-shaped items (parallelogram, subprocess, database) are built from
// individual lines/rectangles since Excalidraw doesn't have native types.

function parallelogram(label: string): ExEl[] {
  // Parallelogram drawn as 4 lines + a text label
  const w = 160;
  const h = 60;
  const skew = 20;
  const points: Array<[number, number]> = [
    [skew, 0],
    [w, 0],
    [w - skew, h],
    [0, h],
    [skew, 0],
  ];
  const line = baseEl({
    type: "line",
    x: 0,
    y: 0,
    width: w,
    height: h,
    points,
    lastCommittedPoint: null,
    startBinding: null,
    endBinding: null,
    startArrowhead: null,
    endArrowhead: null,
    backgroundColor: "#e0e7ff",
    fillStyle: "solid",
  });
  const t = text(skew, h / 2 - 12, label, { width: w - skew * 2 });
  return [line, t];
}

function subprocess(label: string): ExEl[] {
  const w = 180;
  const h = 60;
  const inset = 8;
  const outer = rect(0, 0, w, h, { roundness: { type: 3 } });
  const leftBar = rect(inset, 0, 1, h, { strokeWidth: 1 });
  const rightBar = rect(w - inset - 1, 0, 1, h, { strokeWidth: 1 });
  const t = text(0, h / 2 - 12, label, { width: w });
  return [outer, leftBar, rightBar, t];
}

function databaseShape(label: string): ExEl[] {
  // Cylinder approximated: top ellipse + body rectangle + bottom ellipse arc
  const w = 100;
  const h = 120;
  const topH = 24;
  const top = ellipse(0, 0, w, topH, { backgroundColor: "#dbeafe" });
  const body = rect(0, topH / 2, w, h - topH, { strokeColor: "#1e1e1e", backgroundColor: "#dbeafe", fillStyle: "solid" });
  const bottom = ellipse(0, h - topH, w, topH, { backgroundColor: "#dbeafe" });
  const t = text(0, h / 2 - 8, label, { width: w });
  return [top, body, bottom, t];
}

function frameContainer(label: string): ExEl[] {
  const w = 360;
  const h = 220;
  const outer = rect(0, 0, w, h, { strokeColor: "#64748b", strokeStyle: "dashed", strokeWidth: 1, roundness: { type: 3 } });
  const titleBar = rect(0, 0, w, 28, { strokeColor: "#64748b", backgroundColor: "#f1f5f9", strokeWidth: 1 });
  const t = text(0, 4, label, { width: w, fontSize: 14 });
  return [outer, titleBar, t];
}

function swimLane(label: string): ExEl[] {
  const w = 80;
  const h = 320;
  const outer = rect(0, 0, w, h, { strokeColor: "#94a3b8", strokeStyle: "solid", backgroundColor: "#f8fafc", fillStyle: "solid", strokeWidth: 1 });
  const titleBar = rect(0, 0, w, 32, { strokeColor: "#94a3b8", backgroundColor: "#e2e8f0" });
  const t = text(0, 6, label, { width: w, fontSize: 12 });
  return [outer, titleBar, t];
}

function stickyNote(color: string, fill: string, content = ""): ExEl[] {
  const w = 140;
  const h = 140;
  const r = rect(0, 0, w, h, {
    backgroundColor: fill,
    fillStyle: "solid",
    strokeColor: color,
    strokeWidth: 1,
    roundness: null,
  });
  const t = text(8, 8, content || "Sticky note", { width: w - 16, height: h - 16, containerId: r.id, textAlign: "left", verticalAlign: "top", fontSize: 16 });
  r.boundElements = [{ type: "text", id: t.id }];
  return [r, t];
}

function buildItem(name: string, elements: ExEl[]): LibraryItem {
  return {
    id: `axon-default-${name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`,
    status: "published",
    elements,
    name,
    created: NOW,
  };
}

export const DEFAULT_LIBRARY_ITEMS: LibraryItem[] = [
  // Flowchart — the everyday essentials
  buildItem("Process", rectWithText("Process", 160, 60, "transparent", true)),
  buildItem("Decision", diamondWithText("Decision?")),
  buildItem("Start / End", ellipseWithText("Start", 140, 60, "#dcfce7")),
  buildItem("Input / Output", parallelogram("Input / Output")),
  buildItem("Subprocess", subprocess("Subprocess")),

  // Sticky notes
  buildItem("Sticky — Yellow", stickyNote("#fbbf24", "#fef3c7", "")),
  buildItem("Sticky — Pink", stickyNote("#f472b6", "#fce7f3", "")),
  buildItem("Sticky — Blue", stickyNote("#60a5fa", "#dbeafe", "")),
  buildItem("Sticky — Green", stickyNote("#34d399", "#dcfce7", "")),

  // Containers
  buildItem("Frame", frameContainer("Frame title")),
  buildItem("Swim lane", swimLane("Lane")),

  // Architecture basics
  buildItem("Client", rectWithText("Client", 140, 70, "#fef3c7", true)),
  buildItem("Server", rectWithText("Server", 140, 70, "#dbeafe", true)),
  buildItem("Database", databaseShape("DB")),
];
