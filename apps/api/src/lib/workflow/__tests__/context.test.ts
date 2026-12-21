/**
 * Run context builders (spec 080, T023, R7). Runs against the test database.
 *
 * Every trigger type gets a context from a fixture event. Each non-wildcard condition
 * field the trigger offers must be a key of `values` (its value may be null). The DB
 * cases check that task custom fields expand, that a soft-deleted item is missing, and
 * that a task.deleted run reads the state the event carries.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { buildRunContext, resolverFor } from "../context.js";

type TriggerType = workflowV2.TriggerType;
type WorkflowEvent = workflowV2.WorkflowEvent;

const { TRIGGERS, TRIGGER_TYPES } = workflowV2;

const sfx = (): string => Math.random().toString(36).slice(2, 9);

/** One valid config per trigger, as the trigger tests use them. */
const SAMPLE: Record<TriggerType, Record<string, unknown>> = {
  "task.created": { projectId: "p1", sectionId: "s1", includeSubtasks: false },
  "task.status_changed": { fromStatus: "In review", toStatus: "done" },
  "task.completed": {},
  "task.assigned": { toUserId: "u2" },
  "task.priority_changed": { toPriority: "HIGH" },
  "task.due_date_changed": {},
  "task.entered_section": { projectId: "p1", sectionId: "s2" },
  "task.moved": { toProjectId: "p2", toSectionId: "s3" },
  "task.deleted": {},
  "subtask.added": {},
  "tag.added": { tagId: "tag1" },
  "comment.added": { mentionsUserId: "u2" },
  "task.field_changed": { fieldId: "cf1" },
  "checklist.all_completed": {},
  "task.due_soon": { days: 2 },
  "task.overdue": {},
  schedule: { frequency: "weekly", days: [1, 3], time: "09:00", timeZone: "Europe/London" },
  "webhook.received": { endpointId: "ep1" },
  "form.submitted": { formId: "f1" },
  "form.submission_status_changed": { formId: "f1", toStatus: "approved" },
  "form_process.instance_completed": {},
  "form_process.node_entered": { templateId: "pt1", nodeId: "n1" },
  "form_process.node_completed": { templateId: "pt1" },
  "space_entry.created": { spaceId: "sp1" },
  "space_entry.updated": { spaceId: "sp1", fieldIds: ["fld1"] },
  "space_entry.status_changed": { spaceId: "sp1", fromStatus: "open", toStatus: "closed" },
  "record.field_changed": { tableId: "tb1", fieldId: "fld2" },
  "calendar.event_created": { subCalendarId: "cal1" },
  "page.published": { pageId: "pg1" },
  "page.updated": {},
  "project.created": {},
  "member.joined": {},
};

/**
 * A fixture event for a trigger. The item id names no row, so every item-backed
 * context reports itemMissing, and the values are still built for every path.
 */
function fixtureEvent(type: TriggerType, workspaceId: string): WorkflowEvent {
  return {
    eventId: `fixture:${type}`,
    type,
    workspaceId,
    projectId: null,
    actorId: null,
    item: { kind: TRIGGERS[type].itemKind, id: "item-that-does-not-exist" },
    before: { status: "todo", title: "Old title", dueDate: "2026-03-01" },
    after: { status: "done", title: "New title", dueDate: "2026-03-02T10:00:00Z", customFields: { size: "L" } },
    changed: ["status"],
    data: {
      body: { name: "Ada" },
      headers: { "x-sig": "1" },
      time: "2026-03-01T09:00:00.000Z",
      node: { name: "Review" },
      values: { f1: "yes" },
    },
  };
}

describe("T023: run context per trigger", () => {
  let world: TwoWorkspaceWorld;

  // Seeded per test: the global setup wipes the database before every test (resetDb).
  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  for (const type of TRIGGER_TYPES) {
    it(`${type}: every non-wildcard condition field is a key of values`, async () => {
      const workspaceId = world.b.workspace.id;
      const context = await buildRunContext(prisma, {
        rule: { trigger: { type, config: SAMPLE[type] } },
        workflow: { name: "Workflow", workspaceId },
        event: fixtureEvent(type, workspaceId),
      });

      // A config that does not parse offers no fields, which would pass this vacuously.
      expect(context.fields.length).toBeGreaterThan(0);
      for (const field of context.fields) {
        if (field.path.endsWith(".*")) continue;
        expect(Object.hasOwn(context.values, field.path), `${type}: ${field.path}`).toBe(true);
      }
    });
  }

  it("the timezone defaults to the workspace's zone, UTC here", async () => {
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "task.overdue", config: {} } },
      workflow: { name: "Workflow", workspaceId: world.b.workspace.id },
      event: fixtureEvent("task.overdue", world.b.workspace.id),
    });
    expect(context.timeZone).toBe("UTC");
  });

  it("a date field from a queued event with an offset becomes a Date; a bare day stays a string", async () => {
    const workspaceId = world.b.workspace.id;
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "task.status_changed", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: fixtureEvent("task.status_changed", workspaceId),
    });
    expect(context.values["after.dueDate"]).toBeInstanceOf(Date);
    expect(context.values["before.dueDate"]).toBe("2026-03-01");
  });
});

describe("T023: task items from the database", () => {
  let world: TwoWorkspaceWorld;
  let workspaceId: string;

  // Seeded per test: the global setup wipes the database before every test (resetDb).
  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    workspaceId = world.b.workspace.id;
  });

  async function makeTask(title: string): Promise<{ id: string; fieldId: string; tagId: string; projectId: string }> {
    const project = await prisma.project.create({
      data: { workspaceId, name: `P ${title}`, slug: `ctx-${sfx()}` },
    });
    const field = await prisma.customField.create({
      data: { projectId: project.id, name: "Size", type: "TEXT" },
    });
    // A second custom field with no value on this task: it must not expand.
    await prisma.customField.create({ data: { projectId: project.id, name: "Team", type: "TEXT" } });
    const task = await prisma.task.create({
      data: {
        projectId: project.id,
        workspaceId,
        title,
        status: "todo",
        priority: "HIGH",
        creatorId: world.b.owner.id,
        dueDate: new Date("2026-03-02T00:00:00Z"),
      },
    });
    await prisma.customFieldValue.create({ data: { customFieldId: field.id, taskId: task.id, value: "L" } });
    const tag = await prisma.tag.create({ data: { workspaceId, name: `t-${sfx()}`, color: "#111111" } });
    await prisma.taskTag.create({ data: { taskId: task.id, tagId: tag.id } });
    return { id: task.id, fieldId: field.id, tagId: tag.id, projectId: project.id };
  }

  it("loads the task with its tags and custom fields, and expands only the fields that have values", async () => {
    const task = await makeTask("Ship it");
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "task.status_changed", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: {
        eventId: `evt-${sfx()}`,
        type: "task.status_changed",
        workspaceId,
        actorId: world.b.owner.id,
        item: { kind: "task", id: task.id },
        before: { status: "todo" },
        after: { status: "done" },
        changed: ["status"],
        data: {},
      },
    });

    expect(context.itemMissing).toBe(false);
    expect(context.task?.id).toBe(task.id);
    expect(context.values["task.title"]).toBe("Ship it");
    expect(context.values["task.priority"]).toBe("HIGH");
    expect(context.values["task.tags"]).toEqual([task.tagId]);
    expect(context.values["task.dueDate"]).toBeInstanceOf(Date);
    expect(context.values["task.isSubtask"]).toBe(false);
    expect(context.values[`task.customFields.${task.fieldId}`]).toBe("L");

    const customKeys = Object.keys(context.values).filter((key) => key.startsWith("task.customFields."));
    expect(customKeys).toEqual([`task.customFields.${task.fieldId}`]);

    const owner = await prisma.user.findUniqueOrThrow({ where: { id: world.b.owner.id } });
    expect(context.values["actor.id"]).toBe(world.b.owner.id);
    expect(context.values["actor.name"]).toBe(owner.name);
  });

  it("a soft-deleted task is missing for a task.created run", async () => {
    const task = await makeTask("Gone soon");
    await prisma.task.update({ where: { id: task.id }, data: { deletedAt: new Date() } });

    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "task.created", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: {
        eventId: `evt-${sfx()}`,
        type: "task.created",
        workspaceId,
        actorId: null,
        item: { kind: "task", id: task.id },
        data: {},
      },
    });
    expect(context.itemMissing).toBe(true);
    expect(context.task).toBeUndefined();
  });

  it("a task.deleted run reads the task's last state from event.after", async () => {
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "task.deleted", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: {
        eventId: `evt-${sfx()}`,
        type: "task.deleted",
        workspaceId,
        actorId: null,
        item: { kind: "task", id: "task-deleted-long-ago" },
        after: { title: "Gone", status: "todo" },
        data: {},
      },
    });
    expect(context.itemMissing).toBe(false);
    expect(context.values["task.title"]).toBe("Gone");
  });

  it("a task.deleted run with no after state is missing", async () => {
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "task.deleted", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: {
        eventId: `evt-${sfx()}`,
        type: "task.deleted",
        workspaceId,
        actorId: null,
        item: { kind: "task", id: "task-with-no-state" },
        data: {},
      },
    });
    expect(context.itemMissing).toBe(true);
  });
});

describe("T023: resolverFor", () => {
  let world: TwoWorkspaceWorld;

  // Seeded per test: the global setup wipes the database before every test (resetDb).
  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  it("takes each path's kind from the trigger's fields, and a wildcard's kind for the paths it covers", async () => {
    const workspaceId = world.b.workspace.id;
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "task.status_changed", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: fixtureEvent("task.status_changed", workspaceId),
    });
    const resolve = resolverFor(context);

    expect(resolve("task.dueDate").kind).toBe("date");
    expect(resolve("task.status").kind).toBe("choice");
    expect(resolve("task.customFields.anything").kind).toBe("text");
    expect(resolve("changed").kind).toBe("changed");
  });

  it("returns the value a path has, and null for a path with no value or no field", async () => {
    const workspaceId = world.b.workspace.id;
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "task.status_changed", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: fixtureEvent("task.status_changed", workspaceId),
    });
    const resolve = resolverFor(context);

    expect(resolve("after.status").value).toBe("done");
    expect(resolve("task.assigneeId").value).toBeNull();
    expect(resolve("nothing.offered")).toEqual({ kind: "text", value: null });
  });
});

describe("T023 / point 11: names come only from members of the workspace", () => {
  let world: TwoWorkspaceWorld;

  // Seeded per test: the global setup wipes the database before every test (resetDb).
  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  it("an actor who is not a member of the workflow's workspace has no name in the context", async () => {
    const workspaceId = world.b.workspace.id;
    const outsider = await prisma.user.create({
      data: { clerkId: `ctx-${sfx()}`, email: `outsider-${sfx()}@local`, name: "Outsider" },
    });

    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "task.overdue", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: { ...fixtureEvent("task.overdue", workspaceId), actorId: outsider.id },
    });

    expect(context.values["actor.id"]).toBe(outsider.id);
    expect(context.values["actor.name"]).toBeNull();
  });

  it("an actor who is an active member of the workspace has their name", async () => {
    const workspaceId = world.b.workspace.id;
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "task.overdue", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: { ...fixtureEvent("task.overdue", workspaceId), actorId: world.b.owner.id },
    });

    const owner = await prisma.user.findUniqueOrThrow({ where: { id: world.b.owner.id } });
    expect(context.values["actor.name"]).toBe(owner.name);
  });
});

describe("T023 / ruling 7: trimmed events reload the data they dropped", () => {
  let world: TwoWorkspaceWorld;

  // Seeded per test: the global setup wipes the database before every test (resetDb).
  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  it("a trimmed webhook event reloads the stored body from its delivery (data.deliveryId)", async () => {
    const workspaceId = world.b.workspace.id;
    const endpoint = await prisma.webhookEndpoint.create({
      data: { workspaceId, name: "Orders", secret: "s", events: [] },
    });
    const delivery = await prisma.webhookDelivery.create({
      data: { endpointId: endpoint.id, event: "order.created", payload: { order: 7, total: "9.50" } },
    });

    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "webhook.received", config: { endpointId: endpoint.id } } },
      workflow: { name: "Workflow", workspaceId },
      event: {
        eventId: `evt-${sfx()}`,
        type: "webhook.received",
        workspaceId,
        actorId: null,
        // item.id is the endpoint (the trigger filter matches it); the delivery travels in data.
        item: { kind: "webhook", id: endpoint.id },
        changed: [],
        data: { deliveryId: delivery.id },
        trimmed: true,
      },
    });

    expect(context.itemMissing).toBe(false);
    expect(context.values["webhook"]).toMatchObject({ body: { order: 7, total: "9.50" } });
  });

  it("a trimmed webhook event whose delivery is gone keeps the body the event still carries", async () => {
    const workspaceId = world.b.workspace.id;
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "webhook.received", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: {
        eventId: `evt-${sfx()}`,
        type: "webhook.received",
        workspaceId,
        actorId: null,
        item: { kind: "webhook", id: "endpoint-any" },
        changed: [],
        data: { deliveryId: "delivery-deleted-since", body: { kept: true } },
        trimmed: true,
      },
    });

    expect(context.itemMissing).toBe(false);
    expect(context.values["webhook"]).toMatchObject({ body: { kept: true } });
  });

  it("a trimmed record event reads its values from the database, not from the dropped data", async () => {
    const workspaceId = world.b.workspace.id;
    const table = await prisma.baseTable.create({
      data: { workspaceId, name: "Leads", createdById: world.b.owner.id },
    });
    const row = await prisma.baseRecord.create({
      data: { tableId: table.id, values: { title: "Kept" }, createdById: world.b.owner.id },
    });

    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "record.field_changed", config: { tableId: table.id, fieldId: "f" } } },
      workflow: { name: "Workflow", workspaceId },
      event: {
        eventId: `evt-${sfx()}`,
        type: "record.field_changed",
        workspaceId,
        actorId: null,
        item: { kind: "record", id: row.id },
        changed: [],
        data: { values: { title: "stale" } },
        trimmed: true,
      },
    });

    expect(context.itemMissing).toBe(false);
    expect(context.values["record"]).toMatchObject({ values: { title: "Kept" } });
  });

  it("a trimmed record event whose row is gone keeps the values its data still carries", async () => {
    const workspaceId = world.b.workspace.id;
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "record.field_changed", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: {
        eventId: `evt-${sfx()}`,
        type: "record.field_changed",
        workspaceId,
        actorId: null,
        item: { kind: "record", id: "record-deleted-since" },
        changed: [],
        data: { values: { title: "From event" } },
        trimmed: true,
      },
    });

    expect(context.itemMissing).toBe(false);
    expect(context.values["record"]).toMatchObject({ values: { title: "From event" } });
  });

  it("an untrimmed record event whose row is gone stays missing", async () => {
    const workspaceId = world.b.workspace.id;
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "record.field_changed", config: {} } },
      workflow: { name: "Workflow", workspaceId },
      event: {
        eventId: `evt-${sfx()}`,
        type: "record.field_changed",
        workspaceId,
        actorId: null,
        item: { kind: "record", id: "record-deleted-since" },
        changed: [],
        data: { values: { title: "From event" } },
      },
    });

    expect(context.itemMissing).toBe(true);
  });
});
