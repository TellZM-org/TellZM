import { describe, expect, it } from "vitest";
import { z } from "zod";
import { workflowV2 } from "@axon/shared-types";

type TriggerType = workflowV2.TriggerType;
type WorkflowEvent = workflowV2.WorkflowEvent;
type TriggerDefinition = workflowV2.TriggerDefinition;

const { TRIGGERS, TRIGGER_TYPES } = workflowV2;

/** One valid config per trigger. Record over every key, so a new trigger without a sample fails to compile. */
const SAMPLE: Record<TriggerType, unknown> = {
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

/** The roots a condition field or placeholder may start with (contracts/catalogue.md). */
const KNOWN_ROOTS = [
  "task",
  "before",
  "after",
  "changed",
  "actor",
  "entry",
  "record",
  "form",
  "process",
  "node",
  "event",
  "page",
  "project",
  "member",
  "webhook",
  "schedule",
];

function startsWithKnownRoot(path: string): boolean {
  return KNOWN_ROOTS.some((root) => path === root || path.startsWith(`${root}.`));
}

function event(type: TriggerType, patch: Partial<WorkflowEvent> = {}): WorkflowEvent {
  return {
    eventId: "evt-1",
    type,
    workspaceId: "ws1",
    actorId: "u1",
    item: { kind: "task", id: "t1" },
    data: {},
    ...patch,
  };
}

/** The keys a schema declares, following a discriminated union's variants. */
function schemaKeys(schema: TriggerDefinition["configSchema"]): string[] {
  if (schema instanceof z.ZodObject) return Object.keys(schema.shape);
  if (schema instanceof z.ZodDiscriminatedUnion) {
    const keys = new Set<string>();
    for (const option of schema.options) {
      if (!(option instanceof z.ZodObject)) throw new Error("unexpected variant kind for a trigger config");
      for (const key of Object.keys(option.shape)) keys.add(key);
    }
    return [...keys];
  }
  throw new Error("unexpected schema kind for a trigger config");
}

describe("trigger samples", () => {
  it.each([...TRIGGER_TYPES])("%s: the sample config parses", (type) => {
    expect(TRIGGERS[type].configSchema.safeParse(SAMPLE[type]).success).toBe(true);
  });
});

describe("trigger keys", () => {
  it.each([...TRIGGER_TYPES])("%s: the definition's type is its key", (key) => {
    expect(TRIGGERS[key].type).toBe(key);
  });
});

describe("trigger shape", () => {
  it.each([...TRIGGER_TYPES])("%s: configFields keys equal the schema keys", (type) => {
    const definition = TRIGGERS[type];
    const fieldKeys = definition.configFields.map((field) => field.key).sort();
    expect(fieldKeys).toEqual(schemaKeys(definition.configSchema).sort());
  });

  it.each([...TRIGGER_TYPES])("%s: every config field is valid and any dependsOn names a field", (type) => {
    const fields = TRIGGERS[type].configFields;
    const keys = fields.map((field) => field.key);
    for (const field of fields) {
      expect(workflowV2.ConfigFieldSchema.safeParse(field).success).toBe(true);
      if (field.dependsOn !== undefined) expect(keys).toContain(field.dependsOn);
    }
  });

  it.each([...TRIGGER_TYPES])("%s: describe returns plain words for the sample config", (type) => {
    const text = TRIGGERS[type].describe(SAMPLE[type]);
    expect(text.length).toBeGreaterThan(10);
    expect(text).toMatch(/^[A-Z]/);
    expect(text).not.toMatch(/[_{}]/);
  });

  it.each([...TRIGGER_TYPES])("%s: condition fields have a known root and a valid kind", (type) => {
    for (const field of TRIGGERS[type].conditionFields(SAMPLE[type])) {
      expect(startsWithKnownRoot(field.path)).toBe(true);
      expect(workflowV2.ConditionFieldSchema.safeParse(field).success).toBe(true);
      expect(workflowV2.parsePath(field.path.endsWith(".*") ? field.path.slice(0, -2) : field.path)).not.toBeNull();
    }
  });

  it.each([...TRIGGER_TYPES])("%s: placeholders are paths under a known root", (type) => {
    for (const path of TRIGGERS[type].placeholders(SAMPLE[type])) {
      expect(startsWithKnownRoot(path)).toBe(true);
      expect(workflowV2.parsePath(path.endsWith(".*") ? path.slice(0, -2) : path)).not.toBeNull();
    }
  });

  it("a change trigger offers its before, after and changed fields", () => {
    const paths = TRIGGERS["task.status_changed"].conditionFields(SAMPLE["task.status_changed"]).map((f) => f.path);
    expect(paths).toEqual(expect.arrayContaining(["before.status", "after.status", "changed", "task.status"]));
  });

  it("describes a schedule in words", () => {
    // The sample's days are 1 (Monday) and 3 (Wednesday), in JavaScript numbering.
    expect(TRIGGERS.schedule.describe(SAMPLE.schedule)).toBe("Every Monday, Wednesday at 09:00 (Europe/London)");
  });

  it("describes a status change with its statuses", () => {
    expect(TRIGGERS["task.status_changed"].describe(SAMPLE["task.status_changed"])).toBe(
      // A status code reads as its label ("done" is "Done"), 080 walk UI-D2.
      "When a task's status changes from In review to Done",
    );
  });
});

type Case = {
  name: string;
  type: TriggerType;
  config: unknown;
  patch?: Partial<WorkflowEvent>;
  expected: boolean;
};

const CASES: Case[] = [
  // task.created
  { name: "created: project matches", type: "task.created", config: { projectId: "p1" }, patch: { after: { projectId: "p1" } }, expected: true },
  { name: "created: other project does not", type: "task.created", config: { projectId: "p1" }, patch: { after: { projectId: "p9" } }, expected: false },
  { name: "created: section filter", type: "task.created", config: { sectionId: "s1" }, patch: { after: { sectionId: "s2" } }, expected: false },
  { name: "created: the chosen section matches", type: "task.created", config: { sectionId: "s1" }, patch: { after: { sectionId: "s1" } }, expected: true },
  { name: "created: a subtask is left out by default", type: "task.created", config: {}, patch: { after: { isSubtask: true } }, expected: false },
  { name: "created: a subtask counts when asked", type: "task.created", config: { includeSubtasks: true }, patch: { after: { isSubtask: true } }, expected: true },
  { name: "created: no filter matches", type: "task.created", config: {}, patch: { after: { projectId: "p1" } }, expected: true },
  { name: "created: falls back to the event's project when after has none", type: "task.created", config: { projectId: "p1" }, patch: { projectId: "p1", after: {} }, expected: true },
  { name: "created: the event's other project does not match", type: "task.created", config: { projectId: "p1" }, patch: { projectId: "p9", after: {} }, expected: false },

  // task.status_changed
  { name: "status: from matches", type: "task.status_changed", config: { fromStatus: "review" }, patch: { before: { status: "review" }, after: { status: "done" } }, expected: true },
  { name: "status: from differs", type: "task.status_changed", config: { fromStatus: "review" }, patch: { before: { status: "todo" }, after: { status: "done" } }, expected: false },
  { name: "status: to matches", type: "task.status_changed", config: { toStatus: "done" }, patch: { before: { status: "todo" }, after: { status: "done" } }, expected: true },
  { name: "status: to differs", type: "task.status_changed", config: { toStatus: "done" }, patch: { before: { status: "todo" }, after: { status: "doing" } }, expected: false },
  { name: "status: no filter matches", type: "task.status_changed", config: {}, patch: { before: { status: "todo" }, after: { status: "doing" } }, expected: true },
  { name: "assigned: a null assignee never matches", type: "task.assigned", config: {}, patch: { after: { assigneeId: null } }, expected: false },
  { name: "assigned: a null assignee never matches the anyone filter", type: "task.assigned", config: { toUserId: "anyone" }, patch: { after: { assigneeId: null } }, expected: false },
  { name: "assigned: a null assignee never matches a named member", type: "task.assigned", config: { toUserId: "u2" }, patch: { after: { assigneeId: null } }, expected: false },

  // task.completed and the other filterless triggers
  { name: "completed: the status becomes done", type: "task.completed", config: {}, patch: { before: { status: "doing" }, after: { status: "done" } }, expected: true },
  { name: "completed: the status is todo, not done", type: "task.completed", config: {}, patch: { before: { status: "doing" }, after: { status: "todo" } }, expected: false },
  { name: "completed: it was already done before", type: "task.completed", config: {}, patch: { before: { status: "done" }, after: { status: "done" } }, expected: false },
  { name: "completed: no before state, the after status decides", type: "task.completed", config: {}, patch: { after: { status: "done" } }, expected: true },
  { name: "due date changed: no filter", type: "task.due_date_changed", config: {}, expected: true },
  { name: "deleted: no filter", type: "task.deleted", config: {}, expected: true },
  { name: "subtask added: no filter", type: "subtask.added", config: {}, expected: true },
  { name: "checklist: no filter", type: "checklist.all_completed", config: {}, expected: true },
  { name: "overdue: no filter", type: "task.overdue", config: {}, expected: true },

  // task.assigned
  { name: "assigned: the member matches", type: "task.assigned", config: { toUserId: "u2" }, patch: { after: { assigneeId: "u2" } }, expected: true },
  { name: "assigned: another member does not", type: "task.assigned", config: { toUserId: "u2" }, patch: { after: { assigneeId: "u3" } }, expected: false },
  { name: "assigned: anyone matches anyone", type: "task.assigned", config: { toUserId: "anyone" }, patch: { after: { assigneeId: "u3" } }, expected: true },
  { name: "assigned: no filter matches", type: "task.assigned", config: {}, patch: { after: { assigneeId: "u3" } }, expected: true },
  { name: "assigned: an unchanged assignee with a before does not match", type: "task.assigned", config: {}, patch: { before: { assigneeId: "u3" }, after: { assigneeId: "u3" } }, expected: false },
  { name: "assigned: a changed assignee with a before matches", type: "task.assigned", config: {}, patch: { before: { assigneeId: "u2" }, after: { assigneeId: "u3" } }, expected: true },

  // task.priority_changed
  { name: "priority: to matches", type: "task.priority_changed", config: { toPriority: "HIGH" }, patch: { after: { priority: "HIGH" } }, expected: true },
  { name: "priority: to differs", type: "task.priority_changed", config: { toPriority: "HIGH" }, patch: { after: { priority: "LOW" } }, expected: false },

  // task.entered_section (both keys are required)
  { name: "entered section: project and section match", type: "task.entered_section", config: { projectId: "p1", sectionId: "s2" }, patch: { after: { projectId: "p1", sectionId: "s2" } }, expected: true },
  { name: "entered section: other section", type: "task.entered_section", config: { projectId: "p1", sectionId: "s2" }, patch: { after: { projectId: "p1", sectionId: "s4" } }, expected: false },
  { name: "entered section: other project", type: "task.entered_section", config: { projectId: "p1", sectionId: "s2" }, patch: { after: { projectId: "p9", sectionId: "s2" } }, expected: false },
  { name: "entered section: a config without its keys never matches", type: "task.entered_section", config: {}, patch: { after: { projectId: "p1", sectionId: "s2" } }, expected: false },

  // task.moved
  { name: "moved: to project matches", type: "task.moved", config: { toProjectId: "p2" }, patch: { after: { projectId: "p2" } }, expected: true },
  { name: "moved: to project differs", type: "task.moved", config: { toProjectId: "p2" }, patch: { after: { projectId: "p1" } }, expected: false },
  { name: "moved: to section differs", type: "task.moved", config: { toSectionId: "s3" }, patch: { after: { sectionId: "s4" } }, expected: false },
  { name: "moved: matching to section matches", type: "task.moved", config: { toSectionId: "s3" }, patch: { after: { sectionId: "s3" } }, expected: true },
  { name: "moved: project falls back to the event's project", type: "task.moved", config: { toProjectId: "p2" }, patch: { projectId: "p2", after: { sectionId: "s1" } }, expected: true },
  { name: "moved: a different fallback project does not match", type: "task.moved", config: { toProjectId: "p2" }, patch: { projectId: "p1", after: { sectionId: "s1" } }, expected: false },
  { name: "moved: the same project and section with a before does not match", type: "task.moved", config: {}, patch: { before: { projectId: "p1", sectionId: "s1" }, after: { projectId: "p1", sectionId: "s1" } }, expected: false },
  { name: "moved: a changed section with a before matches", type: "task.moved", config: {}, patch: { before: { projectId: "p1", sectionId: "s1" }, after: { projectId: "p1", sectionId: "s2" } }, expected: true },
  { name: "moved: a changed project with a before matches", type: "task.moved", config: { toProjectId: "p2" }, patch: { before: { projectId: "p1", sectionId: "s1" }, after: { projectId: "p2", sectionId: "s1" } }, expected: true },

  // tag.added, comment.added, task.field_changed, task.due_soon
  { name: "tag: the tag matches", type: "tag.added", config: { tagId: "tg1" }, patch: { data: { tagId: "tg1" } }, expected: true },
  { name: "tag: another tag does not", type: "tag.added", config: { tagId: "tg1" }, patch: { data: { tagId: "tg2" } }, expected: false },
  { name: "tag: no filter matches", type: "tag.added", config: {}, patch: { data: { tagId: "tg2" } }, expected: true },
  { name: "comment: a mentioned member matches", type: "comment.added", config: { mentionsUserId: "u2" }, patch: { data: { mentionedUserIds: ["u2", "u5"] } }, expected: true },
  { name: "comment: someone else mentioned does not", type: "comment.added", config: { mentionsUserId: "u2" }, patch: { data: { mentionedUserIds: ["u5"] } }, expected: false },
  { name: "comment: no filter matches", type: "comment.added", config: {}, patch: { data: {} }, expected: true },
  { name: "field: the field matches", type: "task.field_changed", config: { fieldId: "cf1" }, patch: { data: { fieldId: "cf1" } }, expected: true },
  { name: "field: another field does not", type: "task.field_changed", config: { fieldId: "cf1" }, patch: { data: { fieldId: "cf2" } }, expected: false },
  { name: "due soon: the same day count matches", type: "task.due_soon", config: { days: 2 }, patch: { data: { days: 2 } }, expected: true },
  { name: "due soon: another day count does not", type: "task.due_soon", config: { days: 2 }, patch: { data: { days: 7 } }, expected: false },
  { name: "due soon: an event without a count never matches", type: "task.due_soon", config: { days: 2 }, patch: { data: {} }, expected: false },
  { name: "due soon: a count that is not a number never matches", type: "task.due_soon", config: { days: 2 }, patch: { data: { days: "2" } }, expected: false },

  // schedule
  { name: "schedule: the tick decides, so it matches", type: "schedule", config: { frequency: "daily", time: "08:30", timeZone: "UTC" }, patch: { item: { kind: "none", id: null } }, expected: true },

  // webhook.received
  { name: "webhook: the endpoint matches", type: "webhook.received", config: { endpointId: "ep1" }, patch: { item: { kind: "webhook", id: "ep1" } }, expected: true },
  { name: "webhook: a null item id never matches", type: "webhook.received", config: { endpointId: "ep1" }, patch: { item: { kind: "webhook", id: null } }, expected: false },
  { name: "webhook: another endpoint does not",type: "webhook.received", config: { endpointId: "ep1" }, patch: { item: { kind: "webhook", id: "ep2" } }, expected: false },

  // forms
  { name: "form: the form matches", type: "form.submitted", config: { formId: "f1" }, patch: { item: { kind: "submission", id: "s1" }, data: { formId: "f1" } }, expected: true },
  { name: "form: another form does not", type: "form.submitted", config: { formId: "f1" }, patch: { item: { kind: "submission", id: "s1" }, data: { formId: "f2" } }, expected: false },
  { name: "submission status: form and status match", type: "form.submission_status_changed", config: { formId: "f1", toStatus: "approved" }, patch: { data: { formId: "f1" }, after: { status: "approved" } }, expected: true },
  { name: "submission status: other status does not", type: "form.submission_status_changed", config: { formId: "f1", toStatus: "approved" }, patch: { data: { formId: "f1" }, after: { status: "rejected" } }, expected: false },
  { name: "submission status: other form does not", type: "form.submission_status_changed", config: { formId: "f1" }, patch: { data: { formId: "f2" }, after: { status: "approved" } }, expected: false },

  // form processes
  { name: "process completed: no template filter matches", type: "form_process.instance_completed", config: {}, patch: { item: { kind: "process", id: "pi1" }, data: { templateId: "pt9" } }, expected: true },
  { name: "process completed: the template matches", type: "form_process.instance_completed", config: { templateId: "pt1" }, patch: { item: { kind: "process", id: "pi1" }, data: { templateId: "pt1" } }, expected: true },
  { name: "process completed: another template does not", type: "form_process.instance_completed", config: { templateId: "pt1" }, patch: { item: { kind: "process", id: "pi1" }, data: { templateId: "pt2" } }, expected: false },
  { name: "step started: template and step match", type: "form_process.node_entered", config: { templateId: "pt1", nodeId: "n1" }, patch: { item: { kind: "process", id: "pi1" }, data: { templateId: "pt1", nodeId: "n1" } }, expected: true },
  { name: "step started: another step does not", type: "form_process.node_entered", config: { templateId: "pt1", nodeId: "n1" }, patch: { item: { kind: "process", id: "pi1" }, data: { templateId: "pt1", nodeId: "n2" } }, expected: false },
  { name: "step started: another template does not", type: "form_process.node_entered", config: { templateId: "pt1" }, patch: { item: { kind: "process", id: "pi1" }, data: { templateId: "pt2", nodeId: "n1" } }, expected: false },
  { name: "step completed: the template matches with no step filter", type: "form_process.node_completed", config: { templateId: "pt1" }, patch: { item: { kind: "process", id: "pi1" }, data: { templateId: "pt1", nodeId: "n9" } }, expected: true },
  { name: "step completed: another template does not", type: "form_process.node_completed", config: { templateId: "pt1" }, patch: { item: { kind: "process", id: "pi1" }, data: { templateId: "pt2", nodeId: "n1" } }, expected: false },
  { name: "step completed: the chosen step matches", type: "form_process.node_completed", config: { templateId: "pt1", nodeId: "n1" }, patch: { item: { kind: "process", id: "pi1" }, data: { templateId: "pt1", nodeId: "n1" } }, expected: true },
  { name: "step completed: another step does not", type: "form_process.node_completed", config: { templateId: "pt1", nodeId: "n1" }, patch: { item: { kind: "process", id: "pi1" }, data: { templateId: "pt1", nodeId: "n2" } }, expected: false },

  // space entries
  { name: "entry created: the space matches", type: "space_entry.created", config: { spaceId: "sp1" }, patch: { item: { kind: "entry", id: "e1" }, data: { spaceId: "sp1" } }, expected: true },
  { name: "entry created: another space does not", type: "space_entry.created", config: { spaceId: "sp1" }, patch: { item: { kind: "entry", id: "e1" }, data: { spaceId: "sp2" } }, expected: false },
  { name: "entry updated: a chosen field changed", type: "space_entry.updated", config: { spaceId: "sp1", fieldIds: ["fld1"] }, patch: { item: { kind: "entry", id: "e1" }, data: { spaceId: "sp1" }, changed: ["fld1"] }, expected: true },
  { name: "entry updated: another field changed", type: "space_entry.updated", config: { spaceId: "sp1", fieldIds: ["fld1"] }, patch: { item: { kind: "entry", id: "e1" }, data: { spaceId: "sp1" }, changed: ["fld9"] }, expected: false },
  { name: "entry updated: no field list matches any change", type: "space_entry.updated", config: { spaceId: "sp1" }, patch: { item: { kind: "entry", id: "e1" }, data: { spaceId: "sp1" }, changed: ["fld9"] }, expected: true },
  { name: "entry status: from and to match", type: "space_entry.status_changed", config: { spaceId: "sp1", fromStatus: "open", toStatus: "closed" }, patch: { item: { kind: "entry", id: "e1" }, data: { spaceId: "sp1" }, before: { status: "open" }, after: { status: "closed" } }, expected: true },
  { name: "entry status: another from status does not match", type: "space_entry.status_changed", config: { spaceId: "sp1", fromStatus: "open", toStatus: "closed" }, patch: { item: { kind: "entry", id: "e1" }, data: { spaceId: "sp1" }, before: { status: "review" }, after: { status: "closed" } }, expected: false },
  { name: "entry status: another space does not", type: "space_entry.status_changed", config: { spaceId: "sp1", fromStatus: "open", toStatus: "closed" }, patch: { item: { kind: "entry", id: "e1" }, data: { spaceId: "sp2" }, before: { status: "open" }, after: { status: "closed" } }, expected: false },
  { name: "entry status: the to status differs",type: "space_entry.status_changed", config: { spaceId: "sp1", fromStatus: "open", toStatus: "closed" }, patch: { item: { kind: "entry", id: "e1" }, data: { spaceId: "sp1" }, before: { status: "open" }, after: { status: "open" } }, expected: false },

  // table records
  { name: "record: the table and the field changed", type: "record.field_changed", config: { tableId: "tb1", fieldId: "f1" }, patch: { item: { kind: "record", id: "r1" }, data: { tableId: "tb1" }, changed: ["f1"] }, expected: true },
  { name: "record: another field changed", type: "record.field_changed", config: { tableId: "tb1", fieldId: "f1" }, patch: { item: { kind: "record", id: "r1" }, data: { tableId: "tb1" }, changed: ["f2"] }, expected: false },
  { name: "record: another table", type: "record.field_changed", config: { tableId: "tb1", fieldId: "f1" }, patch: { item: { kind: "record", id: "r1" }, data: { tableId: "tb2" }, changed: ["f1"] }, expected: false },

  // calendar
  { name: "calendar: the sub-calendar matches", type: "calendar.event_created", config: { subCalendarId: "c1" }, patch: { item: { kind: "event", id: "ev1" }, data: { subCalendarId: "c1" } }, expected: true },
  { name: "calendar: another sub-calendar does not", type: "calendar.event_created", config: { subCalendarId: "c1" }, patch: { item: { kind: "event", id: "ev1" }, data: { subCalendarId: "c2" } }, expected: false },
  { name: "calendar: no filter matches", type: "calendar.event_created", config: {}, patch: { item: { kind: "event", id: "ev1" }, data: {} }, expected: true },

  // pages
  { name: "page published: the page matches", type: "page.published", config: { pageId: "pg1" }, patch: { item: { kind: "page", id: "pg1" } }, expected: true },
  { name: "page published: another page does not", type: "page.published", config: { pageId: "pg1" }, patch: { item: { kind: "page", id: "pg2" } }, expected: false },
  { name: "page updated: no page filter matches", type: "page.updated", config: {}, patch: { item: { kind: "page", id: "pg2" } }, expected: true },
  { name: "page updated: another page does not", type: "page.updated", config: { pageId: "pg1" }, patch: { item: { kind: "page", id: "pg2" } }, expected: false },

  // project and member
  { name: "project created: no filter", type: "project.created", config: {}, patch: { item: { kind: "project", id: "pr1" } }, expected: true },
  { name: "member joined: no filter", type: "member.joined", config: {}, patch: { item: { kind: "member", id: "m1" } }, expected: true },
];

describe("trigger matches", () => {
  it.each(CASES)("$name", ({ type, config, patch, expected }) => {
    expect(TRIGGERS[type].matches(config, event(type, patch))).toBe(expected);
  });
});

describe("trigger parseConfig and matchesParsed", () => {
  // The parsed path must agree with `matches` for every case, so the publisher can
  // parse a rule once and match each event against the parsed value.
  it.each(CASES)("$name: matchesParsed on the parsed config equals matches", ({ type, config, patch }) => {
    const definition = TRIGGERS[type];
    const e = event(type, patch);
    const parsed = definition.parseConfig(config);
    if (!parsed.ok) {
      // Some CASES are invalid configs on purpose: such a rule never matches, and the
      // publisher skips it before matching (it is never handed to matchesParsed).
      expect(definition.matches(config, e)).toBe(false);
      return;
    }
    expect(definition.matchesParsed(parsed.value, e)).toBe(definition.matches(config, e));
  });

  it.each([...TRIGGER_TYPES])("%s: matchesParsed equals matches on the sample config", (type) => {
    const definition = TRIGGERS[type];
    const e = event(type);
    const parsed = definition.parseConfig(SAMPLE[type]);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(definition.matchesParsed(parsed.value, e)).toBe(definition.matches(SAMPLE[type], e));
  });

  it("parseConfig reports a config that does not parse, and matches agrees it never matches", () => {
    const definition = TRIGGERS["webhook.received"];
    const e = event("webhook.received", { item: { kind: "webhook", id: "ep1" } });
    expect(definition.parseConfig({})).toEqual({ ok: false });
    expect(definition.matches({}, e)).toBe(false);
  });
});

describe("a trigger with a config that does not parse", () => {
  it("never matches and describes itself as its label", () => {
    const definition = TRIGGERS["webhook.received"];
    expect(definition.matches({}, event("webhook.received", { item: { kind: "webhook", id: "ep1" } }))).toBe(false);
    expect(definition.describe({})).toBe(definition.label);
  });
});

// The change triggers: the ones whose event carries a before and an after state.
// Listed by hand, so that a new change trigger must be added here on purpose.
const CHANGE_TRIGGERS: readonly TriggerType[] = [
  "task.status_changed",
  "task.completed",
  "task.assigned",
  "task.priority_changed",
  "task.due_date_changed",
  "task.entered_section",
  "task.moved",
  "task.field_changed",
  "space_entry.updated",
  "space_entry.status_changed",
  "record.field_changed",
  "form.submission_status_changed",
];

const NON_CHANGE_TRIGGERS = TRIGGER_TYPES.filter((type) => !CHANGE_TRIGGERS.includes(type));

describe("change triggers and the before, after and changed fields", () => {
  it.each([...CHANGE_TRIGGERS])("%s offers before.*, after.* and changed", (type) => {
    const paths = TRIGGERS[type].conditionFields(SAMPLE[type]).map((field) => field.path);
    expect(paths.some((path) => path.startsWith("before."))).toBe(true);
    expect(paths.some((path) => path.startsWith("after."))).toBe(true);
    expect(paths).toContain("changed");
  });

  it.each([...NON_CHANGE_TRIGGERS])("%s offers no before, after or changed field", (type) => {
    const paths = TRIGGERS[type].conditionFields(SAMPLE[type]).map((field) => field.path);
    expect(paths.some((path) => path.startsWith("before.") || path.startsWith("after."))).toBe(false);
    expect(paths).not.toContain("changed");
  });
});

describe("configFields required flags against the schema", () => {
  it.each([...TRIGGER_TYPES])("%s: required is true exactly when the schema rejects the config without the key", (type) => {
    const sample = SAMPLE[type];
    if (typeof sample !== "object" || sample === null) throw new Error(`${type}: the sample must be an object`);
    for (const field of TRIGGERS[type].configFields) {
      // schedule's days and dayOfMonth are required only in one frequency's variant,
      // so the flag cannot be read off the sample for them; the schedule tests cover them.
      if (type === "schedule" && (field.key === "days" || field.key === "dayOfMonth")) continue;
      const without: Record<string, unknown> = { ...sample };
      delete without[field.key];
      const rejected = !TRIGGERS[type].configSchema.safeParse(without).success;
      expect(rejected, `${type}.${field.key}`).toBe(field.required);
    }
  });
});
