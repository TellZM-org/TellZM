/**
 * Spec 080, T074 and T077: the end-to-end cases for the form and record triggers.
 *
 * Each case makes a real change through a route (REST, `app.inject`) and then checks what the workflow
 * engine did: a matching rule runs once, and a rule whose filter does not match runs nothing. The
 * mechanics are the release-gate suite's (workflow-triggers.e2e.test.ts, workflow-triggers.harness.ts):
 * the publisher's queue is captured in memory, and `runCaptured()` runs the jobs through the real runner.
 *
 * Covered: form.submitted, form.submission_status_changed, space_entry.created, space_entry.updated,
 * space_entry.status_changed, record.field_changed.
 */
import { describe, it, beforeEach, afterEach, afterAll, vi, expect } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "./setup.js";
import formsRoutes from "../routes/forms.route.js";
import spacesRoute from "../routes/spaces.route.js";
import baseRecordsRoute from "../routes/base-records.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "../routes/__tests__/authz-harness.js";
import {
  buildFixture,
  expectNoRun,
  expectRunOnce,
  installRecorder,
  resetCapture,
  runCaptured,
  seedRule,
  seedSpaceEntry,
  uninstallRecorder,
  uniq,
  type Fixture,
} from "./workflow-triggers.harness.js";

// The publisher's `workflow-rules` queue is captured in memory (see the capture module).
vi.mock("../lib/queues.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/queues.js")>();
  const { captureQueue } = await import("./workflow-triggers.capture.js");
  return { ...actual, workflowRulesQueue: captureQueue };
});

// Every publish registers its promise, so `settle()` can await the background ones exactly.
vi.mock("../services/workflow/events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../services/workflow/events.js")>();
  const { trackPublish } = await import("./workflow-triggers.capture.js");
  return {
    ...actual,
    publishWorkflowEvents: (...args: Parameters<typeof actual.publishWorkflowEvents>) =>
      trackPublish(actual.publishWorkflowEvents(...args)),
  };
});

let app: FastifyInstance;
let fx: Fixture;

beforeEach(async () => {
  await resetCapture();
  fx = await buildFixture();
  installRecorder();
  app = await buildAuthzApp([formsRoutes, spacesRoute, baseRecordsRoute]);
  setActingUser({ id: fx.ownerId });
});

afterEach(async () => {
  uninstallRecorder();
  await app.close();
});

afterAll(async () => {
  await teardownAuthzHarness();
});

// ─── Helpers ────────────────────────────────────────────────────────────────

const asJson = (value: unknown): Prisma.InputJsonValue => value as Prisma.InputJsonValue;

/** A REST write as the owner. Fails the case on a non-2xx answer; returns the parsed body. */
async function write(method: "POST" | "PATCH", url: string, payload: object): Promise<{ data?: Record<string, unknown> }> {
  const res = await app.inject({ method, url, payload });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return JSON.parse(res.body) as { data?: Record<string, unknown> };
}

/** A published form with one text field mapped to a table column. */
async function seedForm(): Promise<{ formId: string }> {
  const table = await prisma.baseTable.create({
    data: { workspaceId: fx.workspaceId, name: uniq("form-table"), createdById: fx.ownerId, updatedAt: new Date() },
  });
  const title = await prisma.baseField.create({
    data: { tableId: table.id, name: "Title", type: "text", config: asJson({}), position: 0, isPrimary: true },
  });
  const form = await prisma.form.create({
    data: {
      workspaceId: fx.workspaceId,
      slug: uniq("form"),
      name: uniq("Intake"),
      status: "published",
      tableId: table.id,
      fields: asJson([{ key: "title", type: "text", label: "Title", required: false }]),
      fieldMappings: asJson([{ formFieldKey: "title", targetFieldId: title.id }]),
      createdById: fx.ownerId,
    },
  });
  return { formId: form.id };
}

/** Submits the form as the owner through the route; returns the submission id. */
async function submit(formId: string, title: string): Promise<string> {
  const body = await write("POST", `/forms/${formId}/submit`, { values: { title } });
  return String(body.data?.["submissionId"]);
}

/**
 * A space's entry with a Status select field added (the space's status, found by name). The entry starts
 * at "backlog". Built directly, so the starting state does not publish anything.
 */
async function seedStatefulEntry(): Promise<{ spaceId: string; entryId: string; titleId: string; statusId: string }> {
  const { spaceId, entryId } = await seedSpaceEntry(fx, "Write the report");
  const space = await prisma.space.findUniqueOrThrow({ where: { id: spaceId }, select: { tableId: true } });
  const title = await prisma.baseField.findFirstOrThrow({ where: { tableId: space.tableId, isPrimary: true } });
  const status = await prisma.baseField.create({
    data: {
      tableId: space.tableId,
      name: "Status",
      type: "select",
      config: asJson({
        type: "select",
        options: [
          { id: "backlog", label: "Backlog" },
          { id: "review", label: "Review" },
          { id: "shipped", label: "Shipped" },
        ],
      }),
      position: 1,
      isPrimary: false,
    },
  });
  await prisma.baseRecord.update({
    where: { id: entryId },
    data: { values: asJson({ [title.id]: "Write the report", [status.id]: "backlog" }) },
  });
  return { spaceId, entryId, titleId: title.id, statusId: status.id };
}

/** A plain table (no space) with a Title and a Notes field, and one record. */
async function seedPlainRecord(): Promise<{ tableId: string; recordId: string; titleId: string; notesId: string }> {
  const table = await prisma.baseTable.create({
    data: { workspaceId: fx.workspaceId, name: uniq("plain-table"), createdById: fx.ownerId, updatedAt: new Date() },
  });
  const title = await prisma.baseField.create({
    data: { tableId: table.id, name: "Title", type: "text", config: asJson({}), position: 0, isPrimary: true },
  });
  const notes = await prisma.baseField.create({
    data: { tableId: table.id, name: "Notes", type: "text", config: asJson({}), position: 1, isPrimary: false },
  });
  const record = await prisma.baseRecord.create({
    data: { tableId: table.id, createdById: fx.ownerId, values: asJson({ [title.id]: "first", [notes.id]: "n" }) },
  });
  return { tableId: table.id, recordId: record.id, titleId: title.id, notesId: notes.id };
}

// ─── form.submitted ─────────────────────────────────────────────────────────

describe("form.submitted", () => {
  it("POST /forms/:formId/submit fires one run", async () => {
    const { formId } = await seedForm();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "form.submitted", config: { formId } } });
    await submit(formId, "Hello");
    await expectRunOnce(rule, await runCaptured());
  });

  it("a submission to another form does not fire the rule", async () => {
    const mine = await seedForm();
    const other = await seedForm();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "form.submitted", config: { formId: mine.formId } } });
    await submit(other.formId, "Elsewhere");
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── form.submission_status_changed ─────────────────────────────────────────

describe("form.submission_status_changed", () => {
  it("a transition to the chosen status fires one run", async () => {
    const { formId } = await seedForm();
    const submissionId = await submit(formId, "To review");
    await runCaptured();
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "form.submission_status_changed", config: { formId, toStatus: "approved" } },
    });
    await write("POST", `/submissions/${submissionId}/transition`, { status: "approved" });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a transition to another status does not fire the rule", async () => {
    const { formId } = await seedForm();
    const submissionId = await submit(formId, "To reject");
    await runCaptured();
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "form.submission_status_changed", config: { formId, toStatus: "approved" } },
    });
    await write("POST", `/submissions/${submissionId}/transition`, { status: "rejected" });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── space_entry.created ────────────────────────────────────────────────────

describe("space_entry.created", () => {
  it("POST /spaces/:spaceId/entries fires one run", async () => {
    const { spaceId, titleId } = await seedStatefulEntry();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "space_entry.created", config: { spaceId } } });
    await write("POST", `/spaces/${spaceId}/entries`, { values: { [titleId]: "Fresh entry" } });
    await expectRunOnce(rule, await runCaptured());
  });

  it("an entry created in another space does not fire the rule", async () => {
    const mine = await seedStatefulEntry();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "space_entry.created", config: { spaceId: mine.spaceId } } });
    const elsewhere = await seedStatefulEntry();
    await write("POST", `/spaces/${elsewhere.spaceId}/entries`, { values: { [elsewhere.titleId]: "Elsewhere" } });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── space_entry.updated ────────────────────────────────────────────────────

describe("space_entry.updated", () => {
  it("PATCH /spaces/:spaceId/entries/:entryId fires one run", async () => {
    const { spaceId, entryId, titleId } = await seedStatefulEntry();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "space_entry.updated", config: { spaceId } } });
    await write("PATCH", `/spaces/${spaceId}/entries/${entryId}`, { values: { [titleId]: "Renamed" } });
    await expectRunOnce(rule, await runCaptured());
  });

  it("an update to an entry in another space does not fire the rule", async () => {
    const mine = await seedStatefulEntry();
    const elsewhere = await seedStatefulEntry();
    const rule = await seedRule(fx, { projectId: null, trigger: { type: "space_entry.updated", config: { spaceId: mine.spaceId } } });
    await write("PATCH", `/spaces/${elsewhere.spaceId}/entries/${elsewhere.entryId}`, {
      values: { [elsewhere.titleId]: "Renamed elsewhere" },
    });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── space_entry.status_changed ─────────────────────────────────────────────

describe("space_entry.status_changed", () => {
  it("a status move from the chosen status fires one run", async () => {
    const { spaceId, entryId, statusId } = await seedStatefulEntry();
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "space_entry.status_changed", config: { spaceId, fromStatus: "backlog", toStatus: "shipped" } },
    });
    await write("PATCH", `/spaces/${spaceId}/entries/${entryId}`, { values: { [statusId]: "shipped" } });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a move from another status does not fire the rule", async () => {
    const { spaceId, entryId, statusId } = await seedStatefulEntry();
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "space_entry.status_changed", config: { spaceId, fromStatus: "review", toStatus: "shipped" } },
    });
    await write("PATCH", `/spaces/${spaceId}/entries/${entryId}`, { values: { [statusId]: "shipped" } });
    await expectNoRun(rule, await runCaptured());
  });
});

// ─── record.field_changed ───────────────────────────────────────────────────

describe("record.field_changed", () => {
  it("PATCH /base-records/:recordId on the chosen field fires one run", async () => {
    const { tableId, recordId, titleId } = await seedPlainRecord();
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "record.field_changed", config: { tableId, fieldId: titleId } },
    });
    await write("PATCH", `/base-records/${recordId}`, { values: { [titleId]: "second" } });
    await expectRunOnce(rule, await runCaptured());
  });

  it("a change to another field of the table does not fire the rule", async () => {
    const { tableId, recordId, titleId, notesId } = await seedPlainRecord();
    const rule = await seedRule(fx, {
      projectId: null,
      trigger: { type: "record.field_changed", config: { tableId, fieldId: titleId } },
    });
    await write("PATCH", `/base-records/${recordId}`, { values: { [notesId]: "changed notes" } });
    await expectNoRun(rule, await runCaptured());
  });
});
