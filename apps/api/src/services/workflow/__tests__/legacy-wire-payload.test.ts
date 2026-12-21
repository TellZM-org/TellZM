/**
 * The payload an app wire is built against (spec 080 T078). Pure: no database. One case per
 * family of old producer, plus the default for a type with no old producer.
 */
import { describe, it, expect, vi } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import { legacyWirePayload } from "../events.js";

vi.mock("../../../lib/queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/queues.js")>()),
  workflowRulesQueue: { addBulk: vi.fn() },
}));
vi.mock("../../../lib/instrument.js", () => ({ reportError: vi.fn() }));

type WorkflowEvent = workflowV2.WorkflowEvent;

const base = { eventId: "ev-1", workspaceId: "ws-1", projectId: null, actorId: "u-1" };

describe("legacyWirePayload", () => {
  it("form.submitted: the submitted values at top level first, then the platform's keys", () => {
    const event: WorkflowEvent = {
      ...base,
      type: "form.submitted",
      item: { kind: "submission", id: "sub-1" },
      data: {
        formId: "form-1",
        formName: "Leads",
        submissionId: "sub-1",
        resultRecordId: "rec-1",
        // A submitted field named like a platform key must not override the platform's value.
        values: { title: "Hello", formId: "shadow" },
      },
    };

    expect(legacyWirePayload(event)).toEqual({
      title: "Hello",
      formId: "form-1",
      formName: "Leads",
      submissionId: "sub-1",
      resultRecordId: "rec-1",
      values: { title: "Hello", formId: "shadow" },
    });
  });

  it("form.submitted: a missing values object becomes an empty one", () => {
    const event: WorkflowEvent = {
      ...base,
      type: "form.submitted",
      item: { kind: "submission", id: "sub-1" },
      data: { formId: "form-1", submissionId: "sub-1" },
    };

    expect(legacyWirePayload(event)).toEqual({
      formId: "form-1",
      formName: undefined,
      submissionId: "sub-1",
      resultRecordId: undefined,
      values: {},
    });
  });

  it("form_process.instance_completed: the instance id from the item, the template and master record from the data", () => {
    const event: WorkflowEvent = {
      ...base,
      type: "form_process.instance_completed",
      item: { kind: "process", id: "inst-1" },
      data: { templateId: "tpl-1", templateName: "Launch approval", masterRecordId: "rec-9" },
    };

    expect(legacyWirePayload(event)).toEqual({
      instanceId: "inst-1",
      templateId: "tpl-1",
      templateName: "Launch approval",
      masterRecordId: "rec-9",
    });
  });

  it("calendar.event_created: the event id from the item, the title and the dates from the data", () => {
    const event: WorkflowEvent = {
      ...base,
      type: "calendar.event_created",
      item: { kind: "event", id: "evt-1" },
      data: { subCalendarId: "sub-cal-1", title: "Launch", startDate: "2026-05-01", endDate: null },
    };

    expect(legacyWirePayload(event)).toEqual({
      eventId: "evt-1",
      subCalendarId: "sub-cal-1",
      title: "Launch",
      startDate: "2026-05-01",
      endDate: null,
    });
  });

  it("a type with no old producer: the event's data plus the item id", () => {
    const event: WorkflowEvent = {
      ...base,
      type: "task.status_changed",
      item: { kind: "task", id: "task-1" },
      before: { status: "todo" },
      after: { status: "done" },
      data: { spaceId: "space-1" },
    };

    expect(legacyWirePayload(event)).toEqual({ spaceId: "space-1", itemId: "task-1" });
  });
});
