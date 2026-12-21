import { describe, it, expect, vi } from "vitest";
import Fastify from "fastify";
// emitScene is module-private; export it for test or assert via a thin wrapper.
// If not exported, add `export` to emitScene in diagrams.route.ts (it is an
// internal helper; exporting is harmless and makes this testable).
import diagramsRoute, { emitScene } from "../diagrams.route.js";
import { prisma } from "../../__tests__/setup.js";

describe("emitScene", () => {
  it("targets the whiteboard room, not the workspace room", () => {
    const emitToWhiteboard = vi.fn();
    const fastify = { socketService: { emitToWhiteboard } } as never;
    emitScene(fastify, "wb1", "whiteboard:scene_changed", { delta: 1 });
    expect(emitToWhiteboard).toHaveBeenCalledWith("wb1", "whiteboard:scene_changed", { delta: 1 }, undefined);
  });

  it("forwards excludeSocketId to emitToWhiteboard", () => {
    const emitToWhiteboard = vi.fn();
    const fastify = { socketService: { emitToWhiteboard } } as never;
    emitScene(fastify, "wb1", "whiteboard:scene_changed", { delta: 1 }, "sock1");
    expect(emitToWhiteboard).toHaveBeenCalledWith("wb1", "whiteboard:scene_changed", { delta: 1 }, "sock1");
  });
});

describe("PUT /whiteboards/:id/scene", () => {
  it.each([
    ["names the open editor that saved and its last change", { id: "tab-1", seq: 7 }, { id: "tab-1", seq: 7 }],
    ["leaves out a mark it cannot read", { id: "tab-1", seq: "7" }, undefined],
    ["and works without one", undefined, undefined],
  ])("%s", async (_case, editor, told) => {
    const owner = await prisma.user.create({ data: { clerkId: "scene_owner", email: "scene@local", name: "Scene" } });
    const { id: workspaceId } = await prisma.workspace.create({
      data: {
        name: "Scenes", slug: "scenes",
        company: { create: { name: "Scenes", slug: "scenes" } },
        members: { create: { userId: owner.id, role: "OWNER" } },
      },
    });
    const scene = { shapes: [], connections: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1 };
    const { id } = await prisma.whiteboard.create({ data: { workspaceId, kind: "diagram", title: "D", ownerId: owner.id, scene } });
    const emitToWhiteboard = vi.fn();
    const app = Fastify();
    app.decorate("prisma", prisma);
    app.decorate("socketService", { emitToWhiteboard } as never);
    app.addHook("onRequest", async (request) => {
      request.user = { id: owner.id } as never;
    });
    await app.register(diagramsRoute);

    const answer = await app.inject({
      method: "PUT",
      url: `/whiteboards/${id}/scene`,
      payload: { scene: { ...scene, drawioXml: "<mxfile/>" }, ifRevision: 0, editor },
    });
    await app.close();

    expect(answer.statusCode).toBe(200);
    expect(emitToWhiteboard).toHaveBeenCalledWith(id, "whiteboard:scene_changed", expect.objectContaining({ revision: 1, editor: told }), undefined);
  });
});
