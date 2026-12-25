/**
 * Spec 080, T032: the task routes no longer emit. The service publishes, so a PATCH sends
 * exactly one `task:updated` to the workspace, with the request's socket left out.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import Fastify, { type FastifyInstance, type FastifyRequest } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { getRealtimeSocketService } from "../../lib/realtime-slot.js";
import tasksRoute from "../tasks.route.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "./authz-harness.js";

vi.mock("../../lib/realtime-slot.js", () => ({ getRealtimeSocketService: vi.fn() }));
vi.mock("../../services/outbound-events/event-bus.js", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("../../services/workflow/events.js", () => ({
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

const SENDER = "socket-of-the-sender";
let world: TwoWorkspaceWorld;
let app: FastifyInstance;
let emitToProject: ReturnType<typeof vi.fn>;
let taskId = "";

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  const owner = world.a.owner;
  const project = await prisma.project.create({
    data: { workspaceId: world.a.workspace.id, name: "P", slug: `p-${Math.random().toString(36).slice(2, 8)}` },
  });
  const task = await prisma.task.create({
    data: { projectId: project.id, workspaceId: world.a.workspace.id, title: "T", status: "todo", creatorId: owner.id },
  });
  taskId = task.id;

  emitToProject = vi.fn();
  vi.mocked(getRealtimeSocketService).mockReturnValue({ emitToProject } as never);

  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.decorateRequest("authKind", null);
  app.addHook("onRequest", async (request: FastifyRequest) => {
    request.user = await prisma.user.findUnique({ where: { id: owner.id } });
    request.authKind = "clerk";
  });
  await app.register(tasksRoute);
  await app.ready();
});

describe("PATCH /tasks/:taskId", () => {
  it("sends exactly one task:updated, and not to the sender", async () => {
    const res = await app.inject({
      method: "PATCH",
      url: `/tasks/${taskId}`,
      payload: { status: "done" },
      headers: { "x-socket-id": SENDER },
    });
    expect(res.statusCode, res.body).toBe(200);

    const updated = emitToProject.mock.calls.filter((c) => c[2] === "task:updated");
    expect(updated).toHaveLength(1);
    expect(updated[0]).toEqual([world.a.workspace.id, { projectId: expect.any(String), taskIds: [taskId] }, "task:updated", { taskId, changes: { status: "done" } }, SENDER]);
  });
});
