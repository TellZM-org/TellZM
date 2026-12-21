// 065 — MCP tools can now broadcast.
//
// The gap this closes is invisible by nature: the write always succeeded, so
// nothing failed and no error was logged — a viewer simply kept seeing stale
// state. These tests assert the emission itself, because that is the only
// observable difference.
import { describe, it, expect, vi } from "vitest";

// The service is mocked at module scope: ES module exports are read-only
// bindings, so assigning over them at runtime throws. These cases are about
// whether the TOOL emits, not about what the service does.
vi.mock("../../../diagram/whiteboard.service.js", () => ({
  moveWhiteboardToFolder: vi.fn(async () => ({ ok: true, data: { id: "wb_9" } })),
  createWhiteboardInLibrary: vi.fn(async () => ({
    ok: true,
    data: { whiteboard: { id: "wb_new", title: "New board", ownerId: "u_1" } },
  })),
}));

import { emitFromTool, type ToolContext } from "../types.js";

function fakeCtx(overrides: Partial<ToolContext> = {}): {
  ctx: ToolContext;
  emitted: Array<{ ws: string; event: string; payload: unknown }>;
} {
  const emitted: Array<{ ws: string; event: string; payload: unknown }> = [];
  const socketService = {
    emitToWorkspace: (ws: string, event: string, payload: unknown) => {
      emitted.push({ ws, event, payload });
    },
  };
  const ctx = {
    // The whiteboard tools first check that the board belongs to the
    // connection's workspace (spec 078); the stub answers that it does.
    prisma: {
      whiteboard: { findFirst: async (args: { where: { id: string } }) => ({ id: args.where.id }) },
    } as unknown as ToolContext["prisma"],
    connection: { workspaceId: "ws_1", userId: "u_1" },
    socketService,
    ...overrides,
  } as unknown as ToolContext;
  return { ctx, emitted };
}

describe("065 emitFromTool", () => {
  it("broadcasts to the connection's workspace", () => {
    const { ctx, emitted } = fakeCtx();
    emitFromTool(ctx, "whiteboard:updated", { whiteboardId: "wb_1", deltaType: "folder" });

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.ws).toBe("ws_1");
    expect(emitted[0]?.event).toBe("whiteboard:updated");
    expect(emitted[0]?.payload).toEqual({ whiteboardId: "wb_1", deltaType: "folder" });
  });

  it("prefers an explicit workspaceId in the payload over the connection's", () => {
    // A tool acting on something in a different workspace must broadcast where
    // the change actually happened, not where the caller connected.
    const { ctx, emitted } = fakeCtx();
    emitFromTool(ctx, "whiteboard:created", { whiteboardId: "wb_1", workspaceId: "ws_other" });
    expect(emitted[0]?.ws).toBe("ws_other");
  });

  it("is a no-op without a socket, and does NOT throw", () => {
    // The MCP host is also built headlessly (tests, any non-HTTP path). A
    // missing socket must degrade to "no broadcast", never to a failed write —
    // the write has already committed by the time this runs.
    const { ctx } = fakeCtx({ socketService: null });
    expect(() => emitFromTool(ctx, "whiteboard:updated", { whiteboardId: "wb_1" })).not.toThrow();
  });

  it("swallows a broken socket rather than failing the tool call", () => {
    const throwing = {
      emitToWorkspace: () => {
        throw new Error("socket is gone");
      },
    };
    const { ctx } = fakeCtx({ socketService: throwing as unknown as ToolContext["socketService"] });
    // The alternative — letting this propagate — would turn a successful,
    // already-persisted write into an error the agent reports as a failure,
    // and it would very likely retry it.
    expect(() => emitFromTool(ctx, "whiteboard:updated", { whiteboardId: "wb_1" })).not.toThrow();
  });
});

describe("065 the diagram tools actually call it", () => {
  it("move_whiteboard_to_folder emits the same event the REST route does", async () => {
    // Matched to the route deliberately: a browser must not be able to tell
    // which path made the change.
    const { getDiagramsTools } = await import("../diagrams.tools.js");
    const move = getDiagramsTools().find((t) => t.name === "move_whiteboard_to_folder");
    expect(move).toBeTruthy();

    const { ctx, emitted } = fakeCtx();
    await move!.handler({ whiteboardId: "wb_9", folderId: "root" }, ctx);

    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.event).toBe("whiteboard:updated");
    expect(emitted[0]?.payload).toMatchObject({ whiteboardId: "wb_9", deltaType: "folder" });
  });

  it("create_whiteboard_in_library emits whiteboard:created", async () => {
    const { getDiagramsTools } = await import("../diagrams.tools.js");
    const create = getDiagramsTools().find((t) => t.name === "create_whiteboard_in_library");
    const { ctx, emitted } = fakeCtx();
    await create!.handler({ title: "New board" }, ctx);

    expect(emitted[0]?.event).toBe("whiteboard:created");
    expect(emitted[0]?.payload).toMatchObject({ whiteboardId: "wb_new", location: "library" });
  });
});
