/** Spec 086: the tasks of a template go at random to people who can work on them. */
import { expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import { instantiateTemplate } from "../template-instantiation.service.js";

vi.mock("../workflow/events.js", () => ({ publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })) }));
vi.mock("../outbound-events/event-bus.js", () => ({ emitEvent: vi.fn(async () => undefined) }));

it("random assignment leaves out guests and people whose role shows no projects", async () => {
  const w = await closedProjectWorld();
  const tasks = Array.from({ length: 30 }, (_, i) => ({ key: `t${i}`, title: `Task ${i}`, status: "todo", priority: "NONE", sortOrder: i }));
  const template = await prisma.template.create({
    data: { workspaceId: w.workspaceId, name: "Launch", structure: { sections: [{ key: "s", name: "Start", sortOrder: 0, tasks }] } },
  });
  const made = await instantiateTemplate(prisma, template.id, w.olaf.id, {
    workspaceId: w.workspaceId, name: "Launch 1", variables: {}, componentChoices: {}, assignRandomly: true,
  });
  if ("error" in made) throw new Error(made.message);

  const rows = await prisma.task.findMany({ where: { title: { startsWith: "Task " }, project: { name: "Launch 1" } }, select: { assigneeId: true } });
  expect(rows).toHaveLength(30);
  const allowed = [w.olaf.id, w.lena.id, w.tarek.id];
  expect(rows.filter((row) => row.assigneeId === null || !allowed.includes(row.assigneeId))).toEqual([]);
});
