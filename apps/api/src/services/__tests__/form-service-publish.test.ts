/**
 * Spec 080, T074: every form submit path publishes `form.submitted` once, and a status
 * transition publishes `form.submission_status_changed` with the status before and after.
 *
 * The publisher is mocked, so the events can be read here. The write itself is real.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { WorkflowEvent } from "../workflow/events.js";

vi.mock("../workflow/events.js", () => ({
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

import { prisma } from "../../__tests__/setup.js";
import { publishWorkflowEvents } from "../workflow/events.js";
import { submitForm, submitPublicForm, transitionSubmissionStatus } from "../form.service.js";

const EMPTY = {} as Prisma.InputJsonValue;
const rand = () => Math.random().toString(36).slice(2, 10);

type Fx = {
  workspaceId: string;
  userId: string;
  formId: string;
  publicToken: string;
  tableId: string;
  titleId: string;
};

async function seed(): Promise<Fx> {
  const user = await prisma.user.create({
    data: { clerkId: `c_${rand()}`, email: `f${rand()}@local`, name: "F", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${rand()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${rand()}`, companyId: company.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "OWNER" } });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "submissions", createdById: user.id, updatedAt: new Date() },
  });
  const title = await prisma.baseField.create({
    data: { tableId: table.id, name: "Title", type: "text", config: EMPTY, position: 0, isPrimary: true },
  });
  const publicToken = `tok-${rand()}`;
  const form = await prisma.form.create({
    data: {
      workspaceId: ws.id,
      slug: `form-${rand()}`,
      name: "Intake",
      status: "published",
      tableId: table.id,
      fields: [{ key: "title", type: "text", label: "Title", required: false }] as Prisma.InputJsonValue,
      fieldMappings: [{ formFieldKey: "title", targetFieldId: title.id }] as Prisma.InputJsonValue,
      publicToken,
      publicEnabled: true,
      createdById: user.id,
    },
  });
  return {
    workspaceId: ws.id,
    userId: user.id,
    formId: form.id,
    publicToken,
    tableId: table.id,
    titleId: title.id,
  };
}

/** Every event handed to the publisher, filtered by type. */
function eventsOf(type: string): WorkflowEvent[] {
  return vi
    .mocked(publishWorkflowEvents)
    .mock.calls.flatMap((call) => call[1] as WorkflowEvent[])
    .filter((event) => event.type === type);
}

describe("form submission publishes workflow events (T074)", () => {
  let fx: Fx;

  beforeEach(async () => {
    fx = await seed();
    vi.mocked(publishWorkflowEvents).mockClear();
  });

  it("submitForm publishes one form.submitted for the signed-in submitter", async () => {
    const r = await submitForm(prisma, fx.formId, fx.userId, { title: "signed in" });
    if ("error" in r) throw new Error(`expected success, got ${r.error}`);

    const events = eventsOf("form.submitted");
    expect(events).toHaveLength(1);
    expect(events[0]!.actorId).toBe(fx.userId);
    expect(events[0]!.item).toEqual({ kind: "submission", id: r.data.submissionId });
    expect(events[0]!.data["formId"]).toBe(fx.formId);
    expect(events[0]!.data["resultRecordId"]).toBe(r.data.recordId);
    expect(events[0]!.data["values"]).toMatchObject({ title: "signed in" });
  });

  it("submitForm writes the record as before (submitter as creator, direct source, values mapped) and publishes its record event", async () => {
    const r = await submitForm(prisma, fx.formId, fx.userId, { title: "mapped" });
    if ("error" in r) throw new Error(`expected success, got ${r.error}`);

    const row = await prisma.baseRecord.findUnique({ where: { id: r.data.recordId } });
    expect(row?.createdById).toBe(fx.userId);
    expect(row?.sourceType).toBe("direct");
    expect((row?.values as Record<string, unknown>)[fx.titleId]).toBe("mapped");

    const recordEvents = eventsOf("record.field_changed");
    expect(recordEvents).toHaveLength(1);
    expect(recordEvents[0]!.item).toEqual({ kind: "record", id: r.data.recordId });
    expect(recordEvents[0]!.actorId).toBe(fx.userId);
    expect(recordEvents[0]!.before).toEqual({});
    expect(recordEvents[0]!.after).toEqual({ [fx.titleId]: "mapped" });
  });

  it("submitPublicForm publishes form.submitted with no actor, and the record event with no actor", async () => {
    const r = await submitPublicForm(prisma, fx.publicToken, { title: "anonymous" });
    if (!("data" in r)) throw new Error(`expected success, got ${r.error}`);

    const events = eventsOf("form.submitted");
    expect(events).toHaveLength(1);
    expect(events[0]!.actorId).toBeNull();
    expect(events[0]!.item).toEqual({ kind: "submission", id: r.data.submissionId });
    expect(events[0]!.data["formId"]).toBe(fx.formId);

    const row = await prisma.baseRecord.findUnique({ where: { id: r.data.recordId } });
    expect(row?.createdById).toBe(fx.userId);
    expect(row?.sourceType).toBe("public_form");
    expect(eventsOf("record.field_changed")[0]!.actorId).toBeNull();
  });

  it("a refused submission publishes nothing", async () => {
    const r = await submitForm(prisma, "no-such-form", fx.userId, { title: "x" });
    expect("error" in r).toBe(true);
    expect(eventsOf("form.submitted")).toHaveLength(0);
  });

  it("transitionSubmissionStatus publishes form.submission_status_changed with the status before and after", async () => {
    const r = await submitForm(prisma, fx.formId, fx.userId, { title: "to review" });
    if ("error" in r) throw new Error(`expected success, got ${r.error}`);
    vi.mocked(publishWorkflowEvents).mockClear();

    const moved = await transitionSubmissionStatus(prisma, r.data.submissionId, "approved", fx.userId);
    expect("error" in moved).toBe(false);

    const events = eventsOf("form.submission_status_changed");
    expect(events).toHaveLength(1);
    expect(events[0]!.before).toEqual({ status: "pending" });
    expect(events[0]!.after).toEqual({ status: "approved" });
    expect(events[0]!.changed).toEqual(["status"]);
    expect(events[0]!.actorId).toBe(fx.userId);
    expect(events[0]!.data["formId"]).toBe(fx.formId);
  });

  it("a publish failure does not fail a committed transition: the approval row is still written and the call succeeds", async () => {
    const r = await submitForm(prisma, fx.formId, fx.userId, { title: "publish fails" });
    if ("error" in r) throw new Error(`expected success, got ${r.error}`);
    vi.mocked(publishWorkflowEvents).mockClear();
    vi.mocked(publishWorkflowEvents).mockImplementationOnce(() => {
      throw new Error("queue down");
    });

    const moved = await transitionSubmissionStatus(prisma, r.data.submissionId, "approved", fx.userId);
    expect("error" in moved).toBe(false);
    expect(moved).toEqual({ data: { status: "approved" } });

    const approvals = await prisma.formApproval.findMany({ where: { submissionId: r.data.submissionId } });
    expect(approvals).toHaveLength(1);
    expect(approvals[0]!.action).toBe("approved");
  });

  it("a refused transition publishes nothing", async () => {
    const r = await submitForm(prisma, fx.formId, fx.userId, { title: "archive first" });
    if ("error" in r) throw new Error(`expected success, got ${r.error}`);
    await transitionSubmissionStatus(prisma, r.data.submissionId, "archived", fx.userId);
    vi.mocked(publishWorkflowEvents).mockClear();

    // archived has no outgoing transitions.
    const refused = await transitionSubmissionStatus(prisma, r.data.submissionId, "approved", fx.userId);
    expect("error" in refused).toBe(true);
    expect(eventsOf("form.submission_status_changed")).toHaveLength(0);
  });
});
