// 066 Phase 2, Task 4 — MCP Excalidraw scene/shape tools broadcast their
// deltas to the board room, so an agent's edits appear live in open browsers.
//
// Mirrors tool-emit.test.ts (065)'s shape: a unit suite for the emit helper
// itself, plus a thin "the diagram tools actually call it" suite that proves
// the wiring, not just the helper in isolation.
import { describe, it, expect, vi } from "vitest";

// Mocked at module scope: ES module exports are read-only bindings, so
// assigning over them at runtime throws. These cases are about whether the
// TOOL emits the delta it got back, not about what the service computes.
vi.mock("../../../diagram/scene.service.js", () => ({
  addShape: vi.fn(async () => ({
    ok: true,
    data: { delta: { kind: "shape_added", shape: { id: "shape_1" } }, shape: { id: "shape_1" } },
  })),
  deleteShapes: vi.fn(async () => ({
    ok: true,
    data: {
      delta: { kind: "shapes_deleted", shapeIds: ["shape_1"], droppedConnections: [] },
      droppedConnections: [],
      skipped: [],
    },
  })),
  replaceWhiteboardScene: vi.fn(async () => ({
    ok: true,
    data: { delta: { kind: "scene_replaced", scene: { shapes: [], connections: [], groups: [] } } },
  })),
}));

// drawio changes are opaque XML — the service returns { whiteboardId, xml, pages },
// with no delta of its own. The tools construct the bodyless "scene_replaced"
// marker themselves, matching the REST route's drawio-save emit exactly.
vi.mock("../../../diagram/drawio.service.js", () => ({
  setDrawioXml: vi.fn(async () => ({
    ok: true,
    data: { whiteboardId: "wb1", xml: "<mxfile></mxfile>", pages: [] },
  })),
  clearDrawioXml: vi.fn(async () => ({
    ok: true,
    data: { whiteboardId: "wb1", xml: "<mxfile></mxfile>", pages: [] },
  })),
  appendDrawioPage: vi.fn(async () => ({
    ok: true,
    data: { whiteboardId: "wb1", xml: "<mxfile></mxfile>", pages: [{ id: "p2", name: "Page 2" }] },
  })),
}));

import { emitSceneFromTool, type ToolContext } from "../types.js";

function fakeCtx(overrides: Partial<ToolContext> = {}): {
  ctx: ToolContext;
  emitted: Array<{ whiteboardId: string; event: string; payload: unknown }>;
} {
  const emitted: Array<{ whiteboardId: string; event: string; payload: unknown }> = [];
  const socketService = {
    emitToWhiteboard: (whiteboardId: string, event: string, payload: unknown) => {
      emitted.push({ whiteboardId, event, payload });
    },
  };
  const ctx = {
    // The tools first check that the board belongs to the connection's
    // workspace (spec 078); the stub answers that it does.
    prisma: {
      whiteboard: { findFirst: async () => ({ id: "wb1" }) },
    } as unknown as ToolContext["prisma"],
    connection: { workspaceId: "ws_1", userId: "u_1" },
    socketService,
    ...overrides,
  } as unknown as ToolContext;
  return { ctx, emitted };
}

describe("066 emitSceneFromTool", () => {
  it("broadcasts whiteboard:scene_changed to the board room with the delta", () => {
    const { ctx, emitted } = fakeCtx();
    const delta = { kind: "shape_added", shape: { id: "shape_1" } };

    emitSceneFromTool(ctx, "wb1", delta);

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.whiteboardId).toBe("wb1");
    expect(emitted[0]?.event).toBe("whiteboard:scene_changed");
    expect(emitted[0]?.payload).toEqual({ whiteboardId: "wb1", actorId: "u_1", delta });
  });

  it("also emits a drawio_resync(mcp_edit) for a full-scene replacement (068 US4)", () => {
    const { ctx, emitted } = fakeCtx();

    emitSceneFromTool(ctx, "wb1", { kind: "scene_replaced" });

    // scene_changed first, then the drawio reset-to-truth signal.
    expect(emitted).toHaveLength(2);
    expect(emitted[0]?.event).toBe("whiteboard:scene_changed");
    expect(emitted[1]?.event).toBe("whiteboard:drawio_resync");
    expect(emitted[1]?.payload).toEqual({ whiteboardId: "wb1", reason: "mcp_edit" });
  });

  it("does NOT emit a drawio_resync for a mergeable (Excalidraw) delta", () => {
    const { ctx, emitted } = fakeCtx();

    emitSceneFromTool(ctx, "wb1", { kind: "shape_added", shape: { id: "s1" } });

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.event).toBe("whiteboard:scene_changed");
  });

  it("is a no-op without a socket, and does NOT throw", () => {
    // The MCP host is also built headlessly (tests, any non-HTTP path). A
    // missing socket must degrade to "no broadcast", never to a failed write —
    // the write has already committed by the time this runs.
    const { ctx } = fakeCtx({ socketService: null });
    expect(() => emitSceneFromTool(ctx, "wb1", { kind: "shape_added", shape: {} })).not.toThrow();
  });

  it("swallows a broken socket rather than failing the tool call", () => {
    const throwing = {
      emitToWhiteboard: () => {
        throw new Error("socket is gone");
      },
    };
    const { ctx } = fakeCtx({ socketService: throwing as unknown as ToolContext["socketService"] });
    expect(() => emitSceneFromTool(ctx, "wb1", { kind: "shape_added", shape: {} })).not.toThrow();
  });
});

describe("066 the diagram scene/shape tools actually call it", () => {
  it("add_shape emits whiteboard:scene_changed with the service's delta", async () => {
    const { getDiagramsTools } = await import("../diagrams.tools.js");
    const addShape = getDiagramsTools().find((t) => t.name === "add_shape");
    expect(addShape).toBeTruthy();

    const { ctx, emitted } = fakeCtx();
    const result = await addShape!.handler({ whiteboardId: "wb1", shape: { type: "rectangle" } }, ctx);

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.whiteboardId).toBe("wb1");
    expect(emitted[0]?.event).toBe("whiteboard:scene_changed");
    expect(emitted[0]?.payload).toMatchObject({
      whiteboardId: "wb1",
      actorId: "u_1",
      delta: { kind: "shape_added", shape: { id: "shape_1" } },
    });
    // The tool must still return the service's result unchanged.
    expect(result).toEqual({ delta: { kind: "shape_added", shape: { id: "shape_1" } }, shape: { id: "shape_1" } });
  });

  it("delete_shape emits the shapes_deleted delta", async () => {
    const { getDiagramsTools } = await import("../diagrams.tools.js");
    const deleteShape = getDiagramsTools().find((t) => t.name === "delete_shape");
    const { ctx, emitted } = fakeCtx();
    await deleteShape!.handler({ whiteboardId: "wb1", shapeIds: ["shape_1"] }, ctx);

    expect(emitted[0]?.payload).toMatchObject({
      delta: { kind: "shapes_deleted", shapeIds: ["shape_1"] },
    });
  });

  it("replace_whiteboard_scene emits the scene_replaced delta", async () => {
    const { getDiagramsTools } = await import("../diagrams.tools.js");
    const replaceScene = getDiagramsTools().find((t) => t.name === "replace_whiteboard_scene");
    const { ctx, emitted } = fakeCtx();
    await replaceScene!.handler({ whiteboardId: "wb1", scene: {} }, ctx);

    expect(emitted[0]?.event).toBe("whiteboard:scene_changed");
    expect(emitted[0]?.payload).toMatchObject({ delta: { kind: "scene_replaced" } });
  });
});

describe("066 Phase 3 the drawio tools broadcast the bodyless scene_replaced marker", () => {
  it("set_drawio_xml emits whiteboard:scene_changed with delta { kind: 'scene_replaced' }", async () => {
    const { getDiagramsTools } = await import("../diagrams.tools.js");
    const setDrawioXml = getDiagramsTools().find((t) => t.name === "set_drawio_xml");
    expect(setDrawioXml).toBeTruthy();

    const { ctx, emitted } = fakeCtx();
    const result = await setDrawioXml!.handler({ whiteboardId: "wb1", xml: "<mxfile></mxfile>" }, ctx);

    // Feature 068 US4 — a scene_replaced drawio write also emits a
    // reset-to-truth signal so open co-edit canvases reload the new XML.
    expect(emitted).toHaveLength(2);
    expect(emitted[0]?.whiteboardId).toBe("wb1");
    expect(emitted[0]?.event).toBe("whiteboard:scene_changed");
    expect(emitted[0]?.payload).toEqual({
      whiteboardId: "wb1",
      actorId: "u_1",
      delta: { kind: "scene_replaced" },
    });
    expect(emitted[1]?.event).toBe("whiteboard:drawio_resync");
    expect(emitted[1]?.payload).toEqual({ whiteboardId: "wb1", reason: "mcp_edit" });
    // The tool must still return the service's result unchanged.
    expect(result).toEqual({ whiteboardId: "wb1", xml: "<mxfile></mxfile>", pages: [] });
  });

  it("clear_drawio_xml emits whiteboard:scene_changed with delta { kind: 'scene_replaced' }", async () => {
    const { getDiagramsTools } = await import("../diagrams.tools.js");
    const clearDrawioXml = getDiagramsTools().find((t) => t.name === "clear_drawio_xml");
    expect(clearDrawioXml).toBeTruthy();

    const { ctx, emitted } = fakeCtx();
    const result = await clearDrawioXml!.handler({ whiteboardId: "wb1" }, ctx);

    // Feature 068 US4 — a scene_replaced drawio write also emits a
    // reset-to-truth signal so open co-edit canvases reload the new XML.
    expect(emitted).toHaveLength(2);
    expect(emitted[0]?.whiteboardId).toBe("wb1");
    expect(emitted[0]?.event).toBe("whiteboard:scene_changed");
    expect(emitted[0]?.payload).toEqual({
      whiteboardId: "wb1",
      actorId: "u_1",
      delta: { kind: "scene_replaced" },
    });
    expect(emitted[1]?.event).toBe("whiteboard:drawio_resync");
    expect(emitted[1]?.payload).toEqual({ whiteboardId: "wb1", reason: "mcp_edit" });
    expect(result).toEqual({ whiteboardId: "wb1", xml: "<mxfile></mxfile>", pages: [] });
  });

  it("append_drawio_page emits whiteboard:scene_changed with delta { kind: 'scene_replaced' }", async () => {
    const { getDiagramsTools } = await import("../diagrams.tools.js");
    const appendDrawioPage = getDiagramsTools().find((t) => t.name === "append_drawio_page");
    expect(appendDrawioPage).toBeTruthy();

    const { ctx, emitted } = fakeCtx();
    const result = await appendDrawioPage!.handler({ whiteboardId: "wb1", name: "Page 2" }, ctx);

    // Feature 068 US4 — a scene_replaced drawio write also emits a
    // reset-to-truth signal so open co-edit canvases reload the new XML.
    expect(emitted).toHaveLength(2);
    expect(emitted[0]?.whiteboardId).toBe("wb1");
    expect(emitted[0]?.event).toBe("whiteboard:scene_changed");
    expect(emitted[0]?.payload).toEqual({
      whiteboardId: "wb1",
      actorId: "u_1",
      delta: { kind: "scene_replaced" },
    });
    expect(emitted[1]?.event).toBe("whiteboard:drawio_resync");
    expect(emitted[1]?.payload).toEqual({ whiteboardId: "wb1", reason: "mcp_edit" });
    expect(result).toEqual({
      whiteboardId: "wb1",
      xml: "<mxfile></mxfile>",
      pages: [{ id: "p2", name: "Page 2" }],
    });
  });
});
