/**
 * project.create_from_template (spec 080, T085): the new project has the template's sections and tasks; a
 * template of another workspace is refused and creates nothing; a dry run writes nothing. The tasks the
 * instantiation creates publish with the run's origin, so they can chain. Runs against the test database.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { publishWorkflowEvents } from "../../../../services/workflow/events.js";
import { projectCreateFromTemplate } from "../project-from-template.js";
import { contextIn, eventFor, seedRunIn, sfx, type RunIn } from "./create-actions-fixtures.js";

vi.mock("../../../../services/workflow/events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../services/workflow/events.js")>();
  return {
    ...actual,
    publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
  };
});

const publish = vi.mocked(publishWorkflowEvents);

let world: TwoWorkspaceWorld;
let run: RunIn;
let templateId: string;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  publish.mockClear();
  // A project template in workspace B: one section with two tasks.
  const template = await prisma.template.create({
    data: {
      workspaceId: world.b.workspace.id,
      name: `Launch ${sfx()}`,
      structure: {
        sections: [
          {
            key: "plan",
            name: "Plan",
            sortOrder: 1,
            tasks: [
              { key: "brief", title: "Write brief", status: "todo", priority: "MEDIUM", sortOrder: 1 },
              { key: "review", title: "Review brief", status: "todo", priority: "MEDIUM", sortOrder: 2 },
            ],
          },
        ],
      },
      variables: [],
    },
  });
  templateId = template.id;
  run = await seedRunIn(world.b.workspace.id, world.b.owner.id);
});

function ctxForB(config: unknown) {
  return contextIn(run, world.b.workspace.id, world.b.owner.id, config, {
    event: eventFor(world.b.workspace.id, world.b.owner.id, { kind: "none", id: null }),
  });
}

describe("project.create_from_template", () => {
  it("creates the project with the template's sections and tasks, under the given name", async () => {
    const result = await projectCreateFromTemplate.run(ctxForB({ templateId, name: "Spring launch" }));

    expect(result.status).toBe("succeeded");
    const projectId = String(result.status === "succeeded" ? result.outputs?.["projectId"] : "");
    const project = await prisma.project.findUniqueOrThrow({ where: { id: projectId } });
    expect(project.name).toBe("Spring launch");
    expect(project.workspaceId).toBe(world.b.workspace.id);
    expect(await prisma.section.count({ where: { projectId } })).toBe(1);
    expect(await prisma.task.count({ where: { projectId } })).toBe(2);
  });

  it("the tasks it creates publish with the run's origin, so they can chain", async () => {
    const ctx = ctxForB({ templateId, name: "Spring launch" });

    await projectCreateFromTemplate.run(ctx);

    expect(publish).toHaveBeenCalled();
    for (const call of publish.mock.calls) {
      expect(call[2]).toEqual(ctx.source.origin);
    }
  });

  it("refuses a template of another workspace, and creates no project", async () => {
    const otherRun = await seedRunIn(world.a.workspace.id, world.a.owner.id);
    const before = await prisma.project.count({ where: { workspaceId: world.a.workspace.id } });
    const ctx = contextIn(otherRun, world.a.workspace.id, world.a.owner.id, { templateId, name: "Stolen" }, {
      event: eventFor(world.a.workspace.id, world.a.owner.id, { kind: "none", id: null }),
    });

    const result = await projectCreateFromTemplate.run(ctx);

    expect(result).toMatchObject({ status: "failed", plainReason: "That project template is not in this workspace" });
    expect(await prisma.project.count({ where: { workspaceId: world.a.workspace.id } })).toBe(before);
  });

  it("a dry run names the project it would create and writes nothing", async () => {
    const before = await prisma.project.count({ where: { workspaceId: world.b.workspace.id } });

    const result = await projectCreateFromTemplate.plan(ctxForB({ templateId, name: "Spring launch" }));

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true, projectName: "Spring launch" } });
    expect(await prisma.project.count({ where: { workspaceId: world.b.workspace.id } })).toBe(before);
    expect(publish).not.toHaveBeenCalled();
  });
});
