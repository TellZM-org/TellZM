/**
 * Spec 080, M4: a custom field value is saved before its task-change publish runs. A publish that fails
 * is reported and never fails the save (as the submission status publish does). Runs against the test database.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { reportError } from "../../lib/instrument.js";
import { publishTaskChange } from "../task-events.js";
import { publishWorkflowEvents } from "../workflow/events.js";
import { setValue, bulkSetValues } from "../custom-field.service.js";

// A partial mock: only the publish is replaced. `taskState` (the pure state builder the service
// uses for the task.field_changed event) keeps its real implementation.
vi.mock("../task-events.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../task-events.js")>()),
  publishTaskChange: vi.fn(),
}));
// Only the workflow publish is replaced, so a test can count its calls. The events it would have sent are asserted instead.
vi.mock("../workflow/events.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../workflow/events.js")>()),
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0 })),
}));
vi.mock("../../lib/instrument.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/instrument.js")>()),
  reportError: vi.fn(),
}));

let world: TwoWorkspaceWorld;
let ownerId: string;
let workspaceId: string;
let projectId: string;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  ownerId = world.a.owner.id;
  workspaceId = world.a.workspace.id;
  const project = await prisma.project.create({
    data: { workspaceId, name: "Project", slug: `p-${Math.random().toString(36).slice(2, 8)}` },
  });
  projectId = project.id;
  vi.mocked(publishTaskChange).mockReset();
  vi.mocked(publishWorkflowEvents).mockClear();
  vi.mocked(reportError).mockClear();
});

async function makeTaskWithField() {
  const task = await prisma.task.create({
    data: { projectId, workspaceId, title: "Task", status: "todo", priority: "MEDIUM", creatorId: ownerId },
  });
  const field = await prisma.customField.create({
    data: { projectId, name: "Score", type: "NUMBER" },
  });
  return { task, field };
}

describe("M4: the custom field's publish never fails the save", () => {
  it("a publish that throws is reported, and the value is still saved and returned", async () => {
    const { task, field } = await makeTaskWithField();
    vi.mocked(publishTaskChange).mockRejectedValue(new Error("sink down"));

    const result = await setValue(prisma, task.id, field.id, ownerId, 7);

    expect(result).toMatchObject({ data: expect.anything() });
    expect("error" in result).toBe(false);
    const stored = await prisma.customFieldValue.findUnique({
      where: { customFieldId_taskId: { customFieldId: field.id, taskId: task.id } },
    });
    expect(stored?.value).toBe(7);
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), expect.objectContaining({ tags: { area: "custom-field" } }));
  });

  it("a publish that succeeds is not reported", async () => {
    const { task, field } = await makeTaskWithField();
    vi.mocked(publishTaskChange).mockResolvedValue({ enqueued: 0, chainStopped: [] });

    await setValue(prisma, task.id, field.id, ownerId, 3);

    expect(publishTaskChange).toHaveBeenCalledTimes(1);
    expect(reportError).not.toHaveBeenCalled();
  });
});

describe("I4: a bulk value write publishes task.field_changed per changed task, in one call", () => {
  async function makeTasks(count: number) {
    const field = await prisma.customField.create({ data: { projectId, name: "Score", type: "NUMBER" } });
    const tasks = await Promise.all(
      Array.from({ length: count }, (_, i) =>
        prisma.task.create({
          data: { projectId, workspaceId, title: `Task ${i}`, status: "todo", priority: "MEDIUM", creatorId: ownerId },
        }),
      ),
    );
    return { field, tasks };
  }

  it("20 tasks set at once → 20 task.field_changed events in one publish call", async () => {
    const { field, tasks } = await makeTasks(20);

    const result = await bulkSetValues(
      prisma,
      field.id,
      ownerId,
      tasks.map((t) => ({ taskId: t.id, value: 5 })),
    );

    expect("error" in result).toBe(false);
    expect(publishWorkflowEvents).toHaveBeenCalledTimes(1);
    const [, events] = vi.mocked(publishWorkflowEvents).mock.calls[0]!;
    expect(events).toHaveLength(20);
    const byTask = new Map(events.map((e) => [e.item.id, e]));
    for (const t of tasks) {
      const event = byTask.get(t.id);
      expect(event).toMatchObject({
        type: "task.field_changed",
        workspaceId,
        projectId,
        item: { kind: "task", id: t.id },
        changed: [`customFields.${field.id}`],
        data: { fieldId: field.id },
      });
      expect(event?.before).toMatchObject({ customFields: { [field.id]: null } });
      expect(event?.after).toMatchObject({ customFields: { [field.id]: 5 } });
    }
    expect(reportError).not.toHaveBeenCalled();
  });

  it("values that do not change publish nothing", async () => {
    const { field, tasks } = await makeTasks(2);
    // Both tasks already hold 5; the bulk write sets 5 again.
    await prisma.customFieldValue.createMany({
      data: tasks.map((t) => ({ customFieldId: field.id, taskId: t.id, value: 5 })),
    });

    await bulkSetValues(prisma, field.id, ownerId, tasks.map((t) => ({ taskId: t.id, value: 5 })));

    expect(publishWorkflowEvents).not.toHaveBeenCalled();
  });

  it("only the tasks whose value changed publish, and the write still stores every value", async () => {
    const { field, tasks } = await makeTasks(2);
    await prisma.customFieldValue.create({
      data: { customFieldId: field.id, taskId: tasks[0]!.id, value: 5 },
    });

    await bulkSetValues(prisma, field.id, ownerId, [
      { taskId: tasks[0]!.id, value: 5 },
      { taskId: tasks[1]!.id, value: 9 },
    ]);

    expect(publishWorkflowEvents).toHaveBeenCalledTimes(1);
    const [, events] = vi.mocked(publishWorkflowEvents).mock.calls[0]!;
    expect(events.map((e) => e.item.id)).toEqual([tasks[1]!.id]);
    const stored = await prisma.customFieldValue.findUnique({
      where: { customFieldId_taskId: { customFieldId: field.id, taskId: tasks[1]!.id } },
    });
    expect(stored?.value).toBe(9);
  });

  it("a failing publish is reported and the bulk write still stands", async () => {
    const { field, tasks } = await makeTasks(2);
    vi.mocked(publishWorkflowEvents).mockRejectedValueOnce(new Error("queue down"));

    const result = await bulkSetValues(prisma, field.id, ownerId, tasks.map((t) => ({ taskId: t.id, value: 4 })));

    expect("error" in result).toBe(false);
    expect(reportError).toHaveBeenCalledTimes(1);
    const stored = await prisma.customFieldValue.count({ where: { customFieldId: field.id, value: { equals: 4 } } });
    expect(stored).toBe(2);
  });
});
