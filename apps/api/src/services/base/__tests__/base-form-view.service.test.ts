// 062 — public form → space entry.
//
// Several of these are REGRESSION tests: they fail against the pre-062 service
// and are the only evidence the fix landed. Each such case says so inline, so a
// future reader does not "simplify" one away as redundant.
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";

vi.mock("../../workflow/events.js", () => ({
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

// Spied, not stubbed: every other test in this file asserts on notifications
// actually landing in the database, so the real implementation must run. Only
// the SC-003 case forces a rejection.
vi.mock("../../notification.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../notification.service.js")>();
  return { ...actual, createNotification: vi.fn(actual.createNotification) };
});

import { prisma, resetDb } from "../../../__tests__/setup.js";
import { publishWorkflowEvents } from "../../workflow/events.js";
import { PUBLIC_FORM_HONEYPOT_FIELD_KEY } from "@axon/shared-types";
import { loadFormByToken, submitForm, searchRelations, type FormLockRedis } from "../base-form-view.service.js";
import type { QuotaRedis } from "../../data-table-api/daily-write-quota.js";

const EMPTY = {} as Prisma.InputJsonValue;
const rnd = () => Math.random().toString(36).slice(2, 10);

type Fx = {
  userId: string;
  workspaceId: string;
  spaceTableId: string;
  spaceId: string;
  plainTableId: string;
  titleId: string;
  emailId: string;
  hiddenId: string;
  relationFieldId: string;
  targetTableId: string;
};

async function seed(): Promise<Fx> {
  const user = await prisma.user.create({
    data: { clerkId: `c_${rnd()}`, email: `t${rnd()}@local`, name: "Publisher", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${rnd()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${rnd()}`, companyId: company.id, updatedAt: new Date() },
  });
  // The publisher is an active member: a public form stops when its maker leaves (spec 088), and only members are told about an answer.
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "MEMBER", isActive: true } });

  // A table owned by a Space — the subject of this feature.
  const spaceTable = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "space-tbl", createdById: user.id, updatedAt: new Date() },
  });
  const title = await prisma.baseField.create({
    data: { tableId: spaceTable.id, name: "Title", type: "text", config: EMPTY, position: 0, isPrimary: true },
  });
  const email = await prisma.baseField.create({
    data: { tableId: spaceTable.id, name: "Email", type: "text", config: EMPTY, position: 1, isPrimary: false },
  });
  // Exists on the table but is NOT exposed by the form.
  const hidden = await prisma.baseField.create({
    data: { tableId: spaceTable.id, name: "Internal", type: "text", config: EMPTY, position: 2, isPrimary: false },
  });

  const targetTable = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "target", createdById: user.id, updatedAt: new Date() },
  });
  await prisma.baseField.create({
    data: { tableId: targetTable.id, name: "Name", type: "text", config: EMPTY, position: 0, isPrimary: true },
  });
  const relationField = await prisma.baseField.create({
    data: {
      tableId: spaceTable.id,
      name: "Linked",
      type: "relation",
      config: { type: "relation", targetTableId: targetTable.id } as Prisma.InputJsonValue,
      position: 3,
      isPrimary: false,
    },
  });

  const space = await prisma.space.create({
    data: {
      workspaceId: ws.id,
      tableId: spaceTable.id,
      name: "Feedback",
      slug: `sp-${rnd()}`,
      createdById: user.id,
      updatedAt: new Date(),
    },
  });

  // A table belonging to no space — the feature-058 path, which must not regress.
  const plain = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "plain", createdById: user.id, updatedAt: new Date() },
  });
  await prisma.baseField.create({
    data: { tableId: plain.id, name: "Anything", type: "text", config: EMPTY, position: 0, isPrimary: true },
  });

  return {
    userId: user.id,
    workspaceId: ws.id,
    spaceTableId: spaceTable.id,
    spaceId: space.id,
    plainTableId: plain.id,
    titleId: title.id,
    emailId: email.id,
    hiddenId: hidden.id,
    relationFieldId: relationField.id,
    targetTableId: targetTable.id,
  };
}

/** Create a form view over `tableId` exposing `visibleFieldIds`. */
async function makeForm(
  fx: Fx,
  opts: {
    tableId?: string;
    visibleFieldIds?: string[];
    requiresAuth?: boolean;
    token?: string;
    identifierFieldId?: string;
    repeatPolicy?: "allow" | "reject" | "update";
    contentTypeId?: string;
    dailySubmissionQuota?: number;
  } = {},
): Promise<{ viewId: string; token: string }> {
  const token = opts.token ?? `tok_${rnd()}${rnd()}`;
  const view = await prisma.baseView.create({
    data: {
      workspaceId: fx.workspaceId,
      sourceKind: "custom",
      sourceId: opts.tableId ?? fx.spaceTableId,
      name: "Report a bug",
      type: "form",
      createdById: fx.userId,
      updatedAt: new Date(),
      config: {
        filter: { op: "and", conditions: [] },
        sort: [],
        groupBy: null,
        visibleFieldIds: opts.visibleFieldIds ?? [fx.titleId, fx.emailId],
        typeConfig: {
          type: "form",
          visibleFieldIds: opts.visibleFieldIds ?? [fx.titleId, fx.emailId],
          requiresAuth: opts.requiresAuth ?? false,
          token,
          ...(opts.identifierFieldId ? { identifierFieldId: opts.identifierFieldId } : {}),
          ...(opts.repeatPolicy ? { repeatPolicy: opts.repeatPolicy } : {}),
          ...(opts.contentTypeId ? { contentTypeId: opts.contentTypeId } : {}),
          ...(opts.dailySubmissionQuota != null
            ? { dailySubmissionQuota: opts.dailySubmissionQuota }
            : {}),
        },
      } as Prisma.InputJsonValue,
    },
  });
  return { viewId: view.id, token };
}

function makeFakeRedis(): QuotaRedis & { keys: Map<string, number> } {
  const keys = new Map<string, number>();
  return {
    keys,
    async incr(key: string) {
      const next = (keys.get(key) ?? 0) + 1;
      keys.set(key, next);
      return next;
    },
    async expire() {
      return 1;
    },
    async decr(key: string) {
      const next = (keys.get(key) ?? 0) - 1;
      keys.set(key, next);
      return next;
    },
  };
}

describe("062 public form view — load", () => {
  let fx: Fx;
  beforeEach(async () => {
    // Truncate before seeding rather than trusting the previous file to have
    // left the database clean. Without this these tests pass alone and fail
    // after a neighbouring suite that errored mid-run — the seed's foreign keys
    // land on rows another file was still removing. Observed exactly that in a
    // full-suite run.
    await resetDb();
    fx = await seed();
  });

  it("resolves a published form by its token", async () => {
    const { token } = await makeForm(fx);
    const r = await loadFormByToken(prisma, token);
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.data.form.fields.map((f) => f.id)).toEqual([fx.titleId, fx.emailId]);
  });

  it("exposes ONLY the declared fields, not every field on the table (FR-004)", async () => {
    const { token } = await makeForm(fx);
    const r = await loadFormByToken(prisma, token);
    if ("error" in r) throw new Error("expected the form to load");
    const ids = r.data.form.fields.map((f) => f.id);
    expect(ids).not.toContain(fx.hiddenId);
  });

  it("refuses an unpublished form (FR-001)", async () => {
    const { token } = await makeForm(fx, { requiresAuth: true });
    const r = await loadFormByToken(prisma, token);
    expect("error" in r && r.error).toBe("REQUIRES_AUTH");
  });

  it("returns NOT_FOUND for an unknown token", async () => {
    const r = await loadFormByToken(prisma, "nope_not_a_real_token");
    expect("error" in r && r.error).toBe("NOT_FOUND");
  });

  it("returns NOT_FOUND for an empty token rather than matching a tokenless form", async () => {
    // A form view whose typeConfig carries no token at all. `->> 'token'` is
    // SQL NULL there, so a naive equality test would not match — but an empty
    // string arriving from a route param must be refused explicitly rather than
    // relying on that.
    const view = await prisma.baseView.create({
      data: {
        workspaceId: fx.workspaceId,
        sourceKind: "custom",
        sourceId: fx.spaceTableId,
        name: "tokenless",
        type: "form",
        createdById: fx.userId,
        updatedAt: new Date(),
        config: {
          filter: { op: "and", conditions: [] },
          sort: [],
          groupBy: null,
          visibleFieldIds: [fx.titleId],
          typeConfig: { type: "form", visibleFieldIds: [fx.titleId], requiresAuth: false },
        } as Prisma.InputJsonValue,
      },
    });
    expect(view.id).toBeTruthy();
    const r = await loadFormByToken(prisma, "");
    expect("error" in r && r.error).toBe("NOT_FOUND");
  });

  it("REGRESSION: stops serving when the owning space is soft-deleted", async () => {
    // Pre-062 the load checked BaseTable.deletedAt but nothing checked
    // Space.deletedAt, so a form kept filing into a space nobody could see.
    const { token } = await makeForm(fx);
    await prisma.space.update({ where: { id: fx.spaceId }, data: { deletedAt: new Date() } });
    const r = await loadFormByToken(prisma, token);
    expect("error" in r && r.error).toBe("NOT_FOUND");
  });

  it("drops a field that was deleted from the table after publishing", async () => {
    const { token } = await makeForm(fx);
    await prisma.baseField.update({ where: { id: fx.emailId }, data: { deletedAt: new Date() } });
    const r = await loadFormByToken(prisma, token);
    if ("error" in r) throw new Error("expected the form to still load");
    expect(r.data.form.fields.map((f) => f.id)).toEqual([fx.titleId]);
  });
});

describe("062 public form view — submit", () => {
  let fx: Fx;
  beforeEach(async () => {
    // Truncate before seeding rather than trusting the previous file to have
    // left the database clean. Without this these tests pass alone and fail
    // after a neighbouring suite that errored mid-run — the seed's foreign keys
    // land on rows another file was still removing. Observed exactly that in a
    // full-suite run.
    await resetDb();
    fx = await seed();
  });

  it("creates an entry carrying the submitted values (FR-006)", async () => {
    const { token } = await makeForm(fx);
    const r = await submitForm(prisma, token, { [fx.titleId]: "Login fails" });
    if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);

    const row = await prisma.baseRecord.findFirst({ where: { id: r.data.recordId } });
    expect((row?.values as Record<string, unknown>)[fx.titleId]).toBe("Login fails");
  });

  it("attributes the entry to the publisher and marks it a public submission (FR-007)", async () => {
    const { viewId, token } = await makeForm(fx);
    const r = await submitForm(prisma, token, { [fx.titleId]: "x" });
    if ("error" in r) throw new Error("expected success");

    const row = await prisma.baseRecord.findFirst({ where: { id: r.data.recordId } });
    // The publisher is the creator — the clarification chose this deliberately.
    expect(row?.createdById).toBe(fx.userId);
    // ...which is exactly why the marker must be present: without it this row is
    // indistinguishable from one the publisher wrote themselves.
    expect(row?.sourceType).toBe("form_view");
    expect(row?.sourceEntityId).toBe(viewId);
    expect(row?.sourceEntityName).toBe("Report a bug");
  });

  it("refuses a field the form does not expose, though it was never rendered (FR-005)", async () => {
    const { token } = await makeForm(fx);
    const r = await submitForm(prisma, token, { [fx.hiddenId]: "sneaky" });
    expect("error" in r && r.error).toBe("UNKNOWN_FIELD");
  });

  it("refuses a submission to an unpublished form (FR-013)", async () => {
    const { token } = await makeForm(fx, { requiresAuth: true });
    const r = await submitForm(prisma, token, { [fx.titleId]: "x" });
    expect("error" in r && r.error).toBe("REQUIRES_AUTH");
  });

  it("REGRESSION: enforces the SPACE's required fields (FR-009)", async () => {
    // Pre-062 submitForm called prisma.baseRecord.create directly, so a public
    // submission could violate a rule the space enforces on its own members —
    // and returned 201 while doing it.
    await prisma.space.update({
      where: { id: fx.spaceId },
      data: { config: { requiredFieldIds: [fx.emailId] } as Prisma.InputJsonValue },
    });
    const { token } = await makeForm(fx);
    const r = await submitForm(prisma, token, { [fx.titleId]: "no email given" });
    expect("error" in r && r.error).toBe("REQUIRED_FIELD_MISSING");
  });

  it("names the offending field so the submitter can fix it (SC-006)", async () => {
    await prisma.space.update({
      where: { id: fx.spaceId },
      data: { config: { requiredFieldIds: [fx.emailId] } as Prisma.InputJsonValue },
    });
    const { token } = await makeForm(fx);
    const r = await submitForm(prisma, token, { [fx.titleId]: "x" });
    if (!("error" in r)) throw new Error("expected a refusal");
    expect((r.details as { fieldId?: string } | undefined)?.fieldId).toBe(fx.emailId);
  });

  it("REGRESSION: publishes space_entry.created so the space learns of it (SC-005)", async () => {
    // The old direct-create emitted nothing: a submission landed silently and
    // no space automation ever fired.
    vi.mocked(publishWorkflowEvents).mockClear();
    const { token } = await makeForm(fx);
    const r = await submitForm(prisma, token, { [fx.titleId]: "watch me" });
    if ("error" in r) throw new Error(`expected success, got ${r.error}`);

    const types = vi.mocked(publishWorkflowEvents).mock.calls.flatMap((c) => c[1].map((e) => e.type));
    expect(types).toContain("space_entry.created");
  });

  it("does not create a partial entry when the submission is refused (FR-009)", async () => {
    await prisma.space.update({
      where: { id: fx.spaceId },
      data: { config: { requiredFieldIds: [fx.emailId] } as Prisma.InputJsonValue },
    });
    const { token } = await makeForm(fx);
    const before = await prisma.baseRecord.count({ where: { tableId: fx.spaceTableId } });
    await submitForm(prisma, token, { [fx.titleId]: "x" });
    const after = await prisma.baseRecord.count({ where: { tableId: fx.spaceTableId } });
    expect(after).toBe(before);
  });
});

describe("062 public form view — relation lookup disclosure", () => {
  let fx: Fx;
  beforeEach(async () => {
    // Truncate before seeding rather than trusting the previous file to have
    // left the database clean. Without this these tests pass alone and fail
    // after a neighbouring suite that errored mid-run — the seed's foreign keys
    // land on rows another file was still removing. Observed exactly that in a
    // full-suite run.
    await resetDb();
    fx = await seed();
  });

  it("REGRESSION: refuses relation lookups on a space-owned form (FR-014, SC-008)", async () => {
    // Pre-062 this returned primary-name values drawn from up to 500 records of
    // the target table to any anonymous holder of the link — enumerable with
    // single-letter queries.
    await prisma.baseRecord.create({
      data: {
        tableId: fx.targetTableId,
        values: { secret: "Acme Corp" } as Prisma.InputJsonValue,
        createdById: fx.userId,
        updatedAt: new Date(),
      },
    });
    const { token } = await makeForm(fx, {
      visibleFieldIds: [fx.titleId, fx.relationFieldId],
    });
    const r = await searchRelations(prisma, token, fx.relationFieldId, "a", 20);
    expect("error" in r && r.error).toBe("NOT_FOUND");
  });

  it("still serves relation lookups for a non-space data table (058 must not regress)", async () => {
    const plainRelation = await prisma.baseField.create({
      data: {
        tableId: fx.plainTableId,
        name: "Linked",
        type: "relation",
        config: { type: "relation", targetTableId: fx.targetTableId } as Prisma.InputJsonValue,
        position: 1,
        isPrimary: false,
      },
    });
    const nameField = await prisma.baseField.findFirst({
      where: { tableId: fx.targetTableId, isPrimary: true },
    });
    await prisma.baseRecord.create({
      data: {
        tableId: fx.targetTableId,
        values: { [nameField!.id]: "Findable" } as Prisma.InputJsonValue,
        createdById: fx.userId,
        updatedAt: new Date(),
      },
    });

    const { token } = await makeForm(fx, {
      tableId: fx.plainTableId,
      visibleFieldIds: [plainRelation.id],
    });
    const r = await searchRelations(prisma, token, plainRelation.id, "find", 20);
    if ("error" in r) throw new Error(`expected 058 behaviour to survive, got ${r.error}`);
    expect(r.data.results.map((x) => x.name)).toContain("Findable");
  });
});

describe("062 identifier + repeat submissions", () => {
  let fx: Fx;
  beforeEach(async () => {
    // Truncate before seeding rather than trusting the previous file to have
    // left the database clean. Without this these tests pass alone and fail
    // after a neighbouring suite that errored mid-run — the seed's foreign keys
    // land on rows another file was still removing. Observed exactly that in a
    // full-suite run.
    await resetDb();
    fx = await seed();
  });

  const withIdentifier = (policy: "allow" | "reject" | "update") =>
    makeForm(fx, { identifierFieldId: fx.emailId, repeatPolicy: policy });

  it("refuses a submission that omits the declared identifier (FR-019)", async () => {
    const { token } = await withIdentifier("reject");
    const r = await submitForm(prisma, token, { [fx.titleId]: "no email" });
    if (!("error" in r)) throw new Error("expected a refusal");
    expect(r.error).toBe("IDENTIFIER_REQUIRED");
    // Named, so the submitter knows which box to fill.
    expect((r.details as { fieldId?: string } | undefined)?.fieldId).toBe(fx.emailId);
  });

  it("refuses a blank identifier, not just a missing key (FR-019)", async () => {
    const { token } = await withIdentifier("reject");
    const r = await submitForm(prisma, token, { [fx.titleId]: "x", [fx.emailId]: "" });
    expect("error" in r && r.error).toBe("IDENTIFIER_REQUIRED");
  });

  it("reject: the second submission is refused and the first is untouched (FR-020)", async () => {
    const { token } = await withIdentifier("reject");
    const first = await submitForm(prisma, token, {
      [fx.titleId]: "original",
      [fx.emailId]: "a@b.com",
    });
    if ("error" in first) throw new Error("expected the first to succeed");

    const second = await submitForm(prisma, token, {
      [fx.titleId]: "overwrite attempt",
      [fx.emailId]: "a@b.com",
    });
    expect("error" in second && second.error).toBe("DUPLICATE_SUBMISSION");

    const row = await prisma.baseRecord.findFirst({ where: { id: first.data.recordId } });
    expect((row?.values as Record<string, unknown>)[fx.titleId]).toBe("original");
    const count = await prisma.baseRecord.count({
      where: { tableId: fx.spaceTableId, deletedAt: null },
    });
    expect(count).toBe(1);
  });

  it("update: the second submission revises the first, creating no second entry (FR-020)", async () => {
    const { token } = await withIdentifier("update");
    const first = await submitForm(prisma, token, {
      [fx.titleId]: "original",
      [fx.emailId]: "a@b.com",
    });
    if ("error" in first) throw new Error("expected the first to succeed");

    const second = await submitForm(prisma, token, {
      [fx.titleId]: "revised",
      [fx.emailId]: "a@b.com",
    });
    if ("error" in second) throw new Error(`expected an update, got ${second.error}`);
    expect(second.data.outcome).toBe("updated");
    expect(second.data.recordId).toBe(first.data.recordId);

    const count = await prisma.baseRecord.count({
      where: { tableId: fx.spaceTableId, deletedAt: null },
    });
    expect(count).toBe(1);
    const row = await prisma.baseRecord.findFirst({ where: { id: first.data.recordId } });
    expect((row?.values as Record<string, unknown>)[fx.titleId]).toBe("revised");
  });

  it("update: records THAT it was revised and what it said before (FR-020b)", async () => {
    // The silent overwrite is what makes update dangerous rather than merely
    // permissive — a member must be able to see their triage may be stale.
    const { token } = await withIdentifier("update");
    const first = await submitForm(prisma, token, {
      [fx.titleId]: "original",
      [fx.emailId]: "a@b.com",
    });
    if ("error" in first) throw new Error("expected the first to succeed");
    await submitForm(prisma, token, { [fx.titleId]: "revised", [fx.emailId]: "a@b.com" });

    const activity = await prisma.baseRecordActivity.findFirst({
      where: { recordId: first.data.recordId, verb: "record.public_revised" },
    });
    expect(activity).toBeTruthy();
    const meta = activity?.meta as { fieldsChanged?: string[]; previousValues?: Record<string, unknown> };
    expect(meta.fieldsChanged).toContain(fx.titleId);
    expect(meta.previousValues?.[fx.titleId]).toBe("original");
  });

  it("allow (the default): repeats are simply recorded (FR-018)", async () => {
    const { token } = await withIdentifier("allow");
    await submitForm(prisma, token, { [fx.titleId]: "one", [fx.emailId]: "a@b.com" });
    await submitForm(prisma, token, { [fx.titleId]: "two", [fx.emailId]: "a@b.com" });
    const count = await prisma.baseRecord.count({
      where: { tableId: fx.spaceTableId, deletedAt: null },
    });
    expect(count).toBe(2);
  });

  it("a form with NO identifier records repeats without deduplicating (FR-022)", async () => {
    const { token } = await makeForm(fx);
    await submitForm(prisma, token, { [fx.titleId]: "one", [fx.emailId]: "a@b.com" });
    await submitForm(prisma, token, { [fx.titleId]: "two", [fx.emailId]: "a@b.com" });
    const count = await prisma.baseRecord.count({
      where: { tableId: fx.spaceTableId, deletedAt: null },
    });
    expect(count).toBe(2);
  });

  it("a different identifier is not a duplicate", async () => {
    const { token } = await withIdentifier("reject");
    await submitForm(prisma, token, { [fx.titleId]: "one", [fx.emailId]: "a@b.com" });
    const other = await submitForm(prisma, token, {
      [fx.titleId]: "two",
      [fx.emailId]: "c@d.com",
    });
    expect("error" in other).toBe(false);
  });

  it("deduplicates per FORM, not per space", async () => {
    // Two forms on one space are two conversations; a bug report and an event
    // signup sharing an email address are not duplicates.
    const a = await makeForm(fx, { identifierFieldId: fx.emailId, repeatPolicy: "reject" });
    const b = await makeForm(fx, { identifierFieldId: fx.emailId, repeatPolicy: "reject" });
    await submitForm(prisma, a.token, { [fx.titleId]: "bug", [fx.emailId]: "a@b.com" });
    const onB = await submitForm(prisma, b.token, { [fx.titleId]: "signup", [fx.emailId]: "a@b.com" });
    expect("error" in onB).toBe(false);
  });

  it("a soft-deleted prior entry does not bar the identifier forever", async () => {
    const { token } = await withIdentifier("reject");
    const first = await submitForm(prisma, token, {
      [fx.titleId]: "one",
      [fx.emailId]: "a@b.com",
    });
    if ("error" in first) throw new Error("expected success");
    await prisma.baseRecord.update({
      where: { id: first.data.recordId },
      data: { deletedAt: new Date() },
    });

    const again = await submitForm(prisma, token, {
      [fx.titleId]: "two",
      [fx.emailId]: "a@b.com",
    });
    expect("error" in again).toBe(false);
  });

  it("discloses the identifier rules on load so the form can warn first", async () => {
    const { token } = await withIdentifier("reject");
    const r = await loadFormByToken(prisma, token);
    if ("error" in r) throw new Error("expected the form to load");
    expect(r.data.form.identifierFieldId).toBe(fx.emailId);
    expect(r.data.form.repeatPolicy).toBe("reject");
  });
});

describe("062 submission notifications (FR-011)", () => {
  let fx: Fx;
  beforeEach(async () => {
    // Truncate before seeding rather than trusting the previous file to have
    // left the database clean. Without this these tests pass alone and fail
    // after a neighbouring suite that errored mid-run — the seed's foreign keys
    // land on rows another file was still removing. Observed exactly that in a
    // full-suite run.
    await resetDb();
    fx = await seed();
  });

  const notifications = () =>
    prisma.notification.findMany({ where: { userId: fx.userId, type: "form_submission" } });

  it("tells the publisher a submission arrived", async () => {
    const { token } = await makeForm(fx);
    await submitForm(prisma, token, { [fx.titleId]: "hello" });
    const rows = await notifications();
    expect(rows).toHaveLength(1);
    expect(rows[0]?.body).toContain("Report a bug");
  });

  it("coalesces a burst instead of sending one per submission (FR-011 scenario 2)", async () => {
    // A form linked from an announcement can take a burst; one notification per
    // submission would bury every other notification the person has.
    const { token } = await makeForm(fx);
    for (let i = 0; i < 5; i++) {
      await submitForm(prisma, token, { [fx.titleId]: `msg ${i}` });
    }
    const rows = await notifications();
    expect(rows).toHaveLength(1);
    expect((rows[0]?.data as { count?: number } | null)?.count).toBe(5);
    expect(rows[0]?.title).toContain("5");
  });

  it("does not fold submissions from a different form into one notification", async () => {
    const a = await makeForm(fx);
    const b = await makeForm(fx);
    await submitForm(prisma, a.token, { [fx.titleId]: "from a" });
    await submitForm(prisma, b.token, { [fx.titleId]: "from b" });
    expect(await notifications()).toHaveLength(2);
  });

  it("does not revive a notification the publisher already read", async () => {
    const { token } = await makeForm(fx);
    await submitForm(prisma, token, { [fx.titleId]: "first" });
    await prisma.notification.updateMany({
      where: { userId: fx.userId, type: "form_submission" },
      data: { isRead: true, readAt: new Date() },
    });
    await submitForm(prisma, token, { [fx.titleId]: "second" });
    const rows = await notifications();
    expect(rows).toHaveLength(2);
  });

  it("a notification failure never fails a committed submission (SC-003)", async () => {
    // Forced through the mock rather than by contriving a database state: the
    // point is that the submission survives ANY notification failure, and the
    // realistic way to break SC-003 is a throw inside this best-effort step
    // being allowed to reach the submitter.
    const { createNotification } = await import("../../notification.service.js");
    vi.mocked(createNotification).mockRejectedValueOnce(new Error("notify boom"));

    const { token } = await makeForm(fx);
    const r = await submitForm(prisma, token, { [fx.titleId]: "still lands" });
    if ("error" in r) throw new Error(`submission must survive: got ${r.error}`);

    // ...and the entry is really there, not merely reported as created.
    const row = await prisma.baseRecord.findFirst({ where: { id: r.data.recordId } });
    expect((row?.values as Record<string, unknown>)[fx.titleId]).toBe("still lands");
  });
});

describe("public form security — blocked reference field types (Fix 1)", () => {
  let fx: Fx;
  let userFieldId: string;
  let attachmentFieldId: string;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
    const userField = await prisma.baseField.create({
      data: {
        tableId: fx.spaceTableId,
        name: "Assignee",
        type: "user",
        config: { type: "user" } as Prisma.InputJsonValue,
        position: 4,
        isPrimary: false,
      },
    });
    const attachmentField = await prisma.baseField.create({
      data: {
        tableId: fx.spaceTableId,
        name: "Screenshot",
        type: "attachment",
        config: { type: "attachment" } as Prisma.InputJsonValue,
        position: 5,
        isPrimary: false,
      },
    });
    userFieldId = userField.id;
    attachmentFieldId = attachmentField.id;
  });

  it("does not expose user or attachment fields on GET schema even when published", async () => {
    const { token } = await makeForm(fx, {
      visibleFieldIds: [fx.titleId, userFieldId, attachmentFieldId],
    });
    const r = await loadFormByToken(prisma, token);
    if ("error" in r) throw new Error("expected the form to load");
    const ids = r.data.form.fields.map((f) => f.id);
    expect(ids).toEqual([fx.titleId]);
    expect(ids).not.toContain(userFieldId);
    expect(ids).not.toContain(attachmentFieldId);
  });

  it("leaves out a many-to-many relation, whose links a visitor may not write", async () => {
    const relation = (cardinality: "single" | "many_to_many", position: number) =>
      prisma.baseField.create({
        data: {
          tableId: fx.spaceTableId,
          name: cardinality,
          type: "relation",
          config: { type: "relation", targetTableId: fx.spaceTableId, cardinality } as Prisma.InputJsonValue,
          position,
          isPrimary: false,
        },
      });
    const one = await relation("single", 6);
    const many = await relation("many_to_many", 7);
    const { token } = await makeForm(fx, { visibleFieldIds: [fx.titleId, one.id, many.id] });
    const r = await loadFormByToken(prisma, token);
    if ("error" in r) throw new Error("expected the form to load");
    expect(r.data.form.fields.map((f) => f.id)).toEqual([fx.titleId, one.id]);
  });

  it("rejects submit with user field as UNKNOWN_FIELD and creates no record", async () => {
    const { token } = await makeForm(fx, {
      visibleFieldIds: [fx.titleId, userFieldId],
    });
    const before = await prisma.baseRecord.count({ where: { tableId: fx.spaceTableId } });
    const r = await submitForm(prisma, token, {
      [fx.titleId]: "hello",
      [userFieldId]: { userId: fx.userId },
    });
    expect("error" in r && r.error).toBe("UNKNOWN_FIELD");
    const after = await prisma.baseRecord.count({ where: { tableId: fx.spaceTableId } });
    expect(after).toBe(before);
  });

  it("rejects submit with attachment field as UNKNOWN_FIELD and creates no record", async () => {
    const { token } = await makeForm(fx, {
      visibleFieldIds: [fx.titleId, attachmentFieldId],
    });
    const before = await prisma.baseRecord.count({ where: { tableId: fx.spaceTableId } });
    const r = await submitForm(prisma, token, {
      [fx.titleId]: "hello",
      [attachmentFieldId]: {
        attachmentId: "fake",
        url: "https://evil.example/phish",
        filename: "click-me.pdf",
        sizeBytes: 1,
      },
    });
    expect("error" in r && r.error).toBe("UNKNOWN_FIELD");
    const after = await prisma.baseRecord.count({ where: { tableId: fx.spaceTableId } });
    expect(after).toBe(before);
  });

  it("still accepts scalar fields on the same form", async () => {
    const { token } = await makeForm(fx, {
      visibleFieldIds: [fx.titleId, userFieldId, attachmentFieldId],
    });
    const r = await submitForm(prisma, token, { [fx.titleId]: "scalar only" });
    if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);
    const row = await prisma.baseRecord.findFirst({ where: { id: r.data.recordId } });
    expect((row?.values as Record<string, unknown>)[fx.titleId]).toBe("scalar only");
  });
});

describe("public form security — suppress inverse relation sync (Fix 2)", () => {
  let fx: Fx;
  let relationFieldId: string;
  let inverseFieldId: string;
  let targetRecordId: string;
  let otherTargetId: string;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();

    const relationField = await prisma.baseField.create({
      data: {
        tableId: fx.spaceTableId,
        name: "Linked item",
        type: "relation",
        config: {
          type: "relation",
          targetTableId: fx.targetTableId,
          cardinality: "single",
        } as Prisma.InputJsonValue,
        position: 4,
        isPrimary: false,
      },
    });
    relationFieldId = relationField.id;

    const inverseField = await prisma.baseField.create({
      data: {
        tableId: fx.targetTableId,
        name: "Back links",
        type: "relation",
        config: {
          type: "relation",
          targetTableId: fx.spaceTableId,
          cardinality: "multi",
          inverseFieldId: relationFieldId,
        } as Prisma.InputJsonValue,
        position: 1,
        isPrimary: false,
      },
    });
    inverseFieldId = inverseField.id;

    await prisma.baseField.update({
      where: { id: relationFieldId },
      data: {
        config: {
          type: "relation",
          targetTableId: fx.targetTableId,
          cardinality: "single",
          inverseFieldId: inverseFieldId,
        } as Prisma.InputJsonValue,
      },
    });

    const nameField = await prisma.baseField.findFirst({
      where: { tableId: fx.targetTableId, isPrimary: true },
    });
    const targetA = await prisma.baseRecord.create({
      data: {
        tableId: fx.targetTableId,
        values: { [nameField!.id]: "Target A" } as Prisma.InputJsonValue,
        createdById: fx.userId,
        updatedAt: new Date(),
      },
    });
    targetRecordId = targetA.id;
    const targetB = await prisma.baseRecord.create({
      data: {
        tableId: fx.targetTableId,
        values: { [nameField!.id]: "Target B" } as Prisma.InputJsonValue,
        createdById: fx.userId,
        updatedAt: new Date(),
      },
    });
    otherTargetId = targetB.id;
  });

  it("create path: sets forward relation but does not back-write the target record", async () => {
    const { token } = await makeForm(fx, {
      visibleFieldIds: [fx.titleId, relationFieldId],
    });
    const r = await submitForm(prisma, token, {
      [fx.titleId]: "linked entry",
      [relationFieldId]: targetRecordId,
    });
    if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);

    const submission = await prisma.baseRecord.findFirst({ where: { id: r.data.recordId } });
    expect((submission?.values as Record<string, unknown>)[relationFieldId]).toBe(targetRecordId);

    const target = await prisma.baseRecord.findFirst({ where: { id: targetRecordId } });
    expect((target?.values as Record<string, unknown>)[inverseFieldId]).toBeUndefined();
  });

  it("update path (repeatPolicy update): revises forward relation without back-writing", async () => {
    const { token } = await makeForm(fx, {
      visibleFieldIds: [fx.titleId, fx.emailId, relationFieldId],
      identifierFieldId: fx.emailId,
      repeatPolicy: "update",
    });

    const first = await submitForm(prisma, token, {
      [fx.titleId]: "first",
      [fx.emailId]: "a@b.com",
      [relationFieldId]: targetRecordId,
    });
    if ("error" in first) throw new Error(`expected success, got ${first.error}`);

    const targetBefore = await prisma.baseRecord.findFirst({ where: { id: targetRecordId } });
    expect((targetBefore?.values as Record<string, unknown>)[inverseFieldId]).toBeUndefined();

    const second = await submitForm(prisma, token, {
      [fx.titleId]: "revised",
      [fx.emailId]: "a@b.com",
      [relationFieldId]: otherTargetId,
    });
    if ("error" in second) throw new Error(`expected update, got ${second.error}`);
    expect(second.data.outcome).toBe("updated");

    const submission = await prisma.baseRecord.findFirst({ where: { id: first.data.recordId } });
    expect((submission?.values as Record<string, unknown>)[relationFieldId]).toBe(otherTargetId);

    const oldTarget = await prisma.baseRecord.findFirst({ where: { id: targetRecordId } });
    expect((oldTarget?.values as Record<string, unknown>)[inverseFieldId]).toBeUndefined();

    const newTarget = await prisma.baseRecord.findFirst({ where: { id: otherTargetId } });
    expect((newTarget?.values as Record<string, unknown>)[inverseFieldId]).toBeUndefined();
  });
});

describe("062 content type on submissions (FR-008)", () => {
  let fx: Fx;
  beforeEach(async () => {
    // Truncate before seeding rather than trusting the previous file to have
    // left the database clean. Without this these tests pass alone and fail
    // after a neighbouring suite that errored mid-run — the seed's foreign keys
    // land on rows another file was still removing. Observed exactly that in a
    // full-suite run.
    await resetDb();
    fx = await seed();
  });

  it("files the submission as the kind the form declares", async () => {
    const ct = await prisma.spaceContentType.create({
      data: { spaceId: fx.spaceId, name: "Bug", fieldIds: [fx.titleId, fx.emailId], sortOrder: 0 },
    });
    const { token } = await makeForm(fx, { contentTypeId: ct.id });
    const r = await submitForm(prisma, token, { [fx.titleId]: "crash" });
    if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);

    const row = await prisma.baseRecord.findFirst({ where: { id: r.data.recordId } });
    expect((row?.values as Record<string, unknown>)["__contentTypeId"]).toBe(ct.id);
  });

  it("a space with no content types still succeeds, classified as nothing (scenario 3)", async () => {
    const { token } = await makeForm(fx);
    const r = await submitForm(prisma, token, { [fx.titleId]: "untyped" });
    if ("error" in r) throw new Error("expected success");
    const row = await prisma.baseRecord.findFirst({ where: { id: r.data.recordId } });
    expect((row?.values as Record<string, unknown>)["__contentTypeId"]).toBeUndefined();
  });

  it("refuses a client that tries to choose the content type itself", async () => {
    // The form declares the kind; the submitter never does. `__contentTypeId`
    // is not an exposed field, so it must be rejected like any other.
    const { token } = await makeForm(fx);
    const r = await submitForm(prisma, token, {
      [fx.titleId]: "x",
      __contentTypeId: "ct_forged",
    } as never);
    expect("error" in r && r.error).toBe("UNKNOWN_FIELD");
  });
});

describe("public form security — daily submission quota (Fix A)", () => {
  let fx: Fx;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  it("allows N new submissions then refuses the (N+1)th with FORM_SUBMISSION_QUOTA_EXCEEDED", async () => {
    const redis = makeFakeRedis();
    const { token } = await makeForm(fx, { dailySubmissionQuota: 2 });

    const first = await submitForm(prisma, token, { [fx.titleId]: "one" }, { redis });
    const second = await submitForm(prisma, token, { [fx.titleId]: "two" }, { redis });
    expect("error" in first).toBe(false);
    expect("error" in second).toBe(false);

    const third = await submitForm(prisma, token, { [fx.titleId]: "three" }, { redis });
    expect("error" in third && third.error).toBe("FORM_SUBMISSION_QUOTA_EXCEEDED");
    expect(await prisma.baseRecord.count({ where: { tableId: fx.spaceTableId } })).toBe(2);
  });

  it("repeatPolicy update revisions do not consume the daily quota", async () => {
    const redis = makeFakeRedis();
    const { token } = await makeForm(fx, {
      dailySubmissionQuota: 1,
      identifierFieldId: fx.emailId,
      repeatPolicy: "update",
    });

    const first = await submitForm(
      prisma,
      token,
      { [fx.titleId]: "original", [fx.emailId]: "a@b.com" },
      { redis },
    );
    expect("error" in first).toBe(false);

    const revised = await submitForm(
      prisma,
      token,
      { [fx.titleId]: "revised", [fx.emailId]: "a@b.com" },
      { redis },
    );
    expect("error" in revised).toBe(false);
    if ("error" in revised) return;
    expect(revised.data.outcome).toBe("updated");

    const secondNew = await submitForm(
      prisma,
      token,
      { [fx.titleId]: "other person", [fx.emailId]: "b@c.com" },
      { redis },
    );
    expect("error" in secondNew && secondNew.error).toBe("FORM_SUBMISSION_QUOTA_EXCEEDED");
  });

  it("fails open when Redis is unavailable", async () => {
    const redis: QuotaRedis = {
      incr: async () => {
        throw new Error("ECONNREFUSED");
      },
      expire: async () => 1,
      decr: async () => 0,
    };
    const { token } = await makeForm(fx, { dailySubmissionQuota: 1 });
    const r = await submitForm(prisma, token, { [fx.titleId]: "still lands" }, { redis });
    expect("error" in r).toBe(false);
  });
});

describe("public form security — honeypot field (Fix B)", () => {
  let fx: Fx;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  it("traps a non-blank honeypot as spam without creating a record", async () => {
    const { token } = await makeForm(fx);
    const before = await prisma.baseRecord.count({ where: { tableId: fx.spaceTableId } });
    const r = await submitForm(prisma, token, {
      [fx.titleId]: "bot spam",
      [PUBLIC_FORM_HONEYPOT_FIELD_KEY]: "http://evil.example",
    });
    expect("error" in r).toBe(false);
    if ("error" in r) return;
    expect(r.data.outcome).toBe("discarded");
    expect(await prisma.baseRecord.count({ where: { tableId: fx.spaceTableId } })).toBe(before);
  });

  it("allows submit when honeypot is blank or absent", async () => {
    const { token } = await makeForm(fx);
    const absent = await submitForm(prisma, token, { [fx.titleId]: "human" });
    expect("error" in absent).toBe(false);

    const blank = await submitForm(prisma, token, {
      [fx.titleId]: "human too",
      [PUBLIC_FORM_HONEYPOT_FIELD_KEY]: "",
    });
    expect("error" in blank).toBe(false);
  });

  it("never rejects the honeypot key as UNKNOWN_FIELD", async () => {
    const { token } = await makeForm(fx);
    const r = await submitForm(prisma, token, {
      [fx.titleId]: "human",
      [PUBLIC_FORM_HONEYPOT_FIELD_KEY]: "",
    });
    if ("error" in r) throw new Error(`honeypot must not trip allowlist: ${r.error}`);
    expect(r.data.outcome).toBe("created");
  });
});

describe("public form security — schema projection (P2 / B)", () => {
  let fx: Fx;
  let selectFieldId: string;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
    const selectField = await prisma.baseField.create({
      data: {
        tableId: fx.spaceTableId,
        name: "Priority",
        type: "select",
        config: {
          type: "select",
          options: [
            { id: "opt_high", label: "High", color: "#F87171" },
            { id: "opt_low", label: "Low", color: "#60A5FA" },
          ],
          optionsMode: "inline",
        } as Prisma.InputJsonValue,
        position: 6,
        isPrimary: false,
      },
    });
    selectFieldId = selectField.id;

    await prisma.baseField.update({
      where: { id: fx.relationFieldId },
      data: {
        config: {
          type: "relation",
          targetTableId: fx.targetTableId,
          cardinality: "single",
          inverseFieldId: "inv_should_not_leak",
        } as Prisma.InputJsonValue,
      },
    });
  });

  it("strips internal topology from relation fields but keeps render-needed config", async () => {
    const { token } = await makeForm(fx, {
      visibleFieldIds: [fx.titleId, fx.relationFieldId],
    });
    const r = await loadFormByToken(prisma, token);
    if ("error" in r) throw new Error("expected the form to load");

    const relation = r.data.form.fields.find((f) => f.id === fx.relationFieldId);
    expect(relation).toBeTruthy();
    expect(relation).not.toHaveProperty("tableId");
    const cfg = relation!.config as Record<string, unknown>;
    expect(cfg.targetTableId).toBeUndefined();
    expect(cfg.inverseFieldId).toBeUndefined();
    expect(cfg.type).toBe("relation");
    expect(cfg.cardinality).toBe("single");
  });

  it("keeps select options for rendering while stripping linked-select internals", async () => {
    const { token } = await makeForm(fx, {
      visibleFieldIds: [fx.titleId, selectFieldId],
    });
    const r = await loadFormByToken(prisma, token);
    if ("error" in r) throw new Error("expected the form to load");

    const select = r.data.form.fields.find((f) => f.id === selectFieldId);
    expect(select).toBeTruthy();
    expect(select).not.toHaveProperty("tableId");
    const cfg = select!.config as { type: string; options?: Array<{ id: string; label: string }> };
    expect(cfg.type).toBe("select");
    expect(cfg.options?.map((o) => o.label)).toEqual(["High", "Low"]);
    expect((cfg as Record<string, unknown>).sourceTableId).toBeUndefined();
    expect((cfg as Record<string, unknown>).sourceFieldId).toBeUndefined();
  });
});

describe("public form security — blocked unsafe field configs (P2/P3 / C)", () => {
  let fx: Fx;
  let targetTypeRelationId: string;
  let linkedSelectId: string;
  let normalRelationId: string;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();

    const targetTypeRelation = await prisma.baseField.create({
      data: {
        tableId: fx.spaceTableId,
        name: "Project link",
        type: "relation",
        config: {
          type: "relation",
          targetTableId: fx.targetTableId,
          cardinality: "single",
          targetType: "project",
        } as Prisma.InputJsonValue,
        position: 6,
        isPrimary: false,
      },
    });
    targetTypeRelationId = targetTypeRelation.id;

    const linkedSelect = await prisma.baseField.create({
      data: {
        tableId: fx.spaceTableId,
        name: "Linked status",
        type: "select",
        config: {
          type: "select",
          options: [],
          optionsMode: "linked",
          sourceTableId: fx.targetTableId,
          sourceLabelFieldId: "fld_label",
        } as Prisma.InputJsonValue,
        position: 7,
        isPrimary: false,
      },
    });
    linkedSelectId = linkedSelect.id;

    const normalRelation = await prisma.baseField.create({
      data: {
        tableId: fx.plainTableId,
        name: "Lookup",
        type: "relation",
        config: { type: "relation", targetTableId: fx.targetTableId, cardinality: "single" } as Prisma.InputJsonValue,
        position: 1,
        isPrimary: false,
      },
    });
    normalRelationId = normalRelation.id;
  });

  it("omits targetType relations and linked selects from GET schema", async () => {
    const { token } = await makeForm(fx, {
      visibleFieldIds: [fx.titleId, targetTypeRelationId, linkedSelectId],
    });
    const r = await loadFormByToken(prisma, token);
    if ("error" in r) throw new Error("expected the form to load");
    const ids = r.data.form.fields.map((f) => f.id);
    expect(ids).toContain(fx.titleId);
    expect(ids).not.toContain(targetTypeRelationId);
    expect(ids).not.toContain(linkedSelectId);
  });

  it("rejects submit for blocked fields as UNKNOWN_FIELD", async () => {
    const { token } = await makeForm(fx, {
      visibleFieldIds: [fx.titleId, targetTypeRelationId, linkedSelectId],
    });
    const before = await prisma.baseRecord.count({ where: { tableId: fx.spaceTableId } });

    const targetTypeSubmit = await submitForm(prisma, token, {
      [fx.titleId]: "x",
      [targetTypeRelationId]: "proj_fake",
    });
    expect("error" in targetTypeSubmit && targetTypeSubmit.error).toBe("UNKNOWN_FIELD");

    const linkedSubmit = await submitForm(prisma, token, {
      [fx.titleId]: "y",
      [linkedSelectId]: "opt_fake",
    });
    expect("error" in linkedSubmit && linkedSubmit.error).toBe("UNKNOWN_FIELD");

    const after = await prisma.baseRecord.count({ where: { tableId: fx.spaceTableId } });
    expect(after).toBe(before);
  });

  it("still accepts a normal targetTableId relation on a plain-table form", async () => {
    const nameField = await prisma.baseField.findFirst({
      where: { tableId: fx.targetTableId, isPrimary: true },
    });
    const target = await prisma.baseRecord.create({
      data: {
        tableId: fx.targetTableId,
        values: { [nameField!.id]: "Valid target" } as Prisma.InputJsonValue,
        createdById: fx.userId,
        updatedAt: new Date(),
      },
    });

    const { token } = await makeForm(fx, {
      tableId: fx.plainTableId,
      visibleFieldIds: [normalRelationId],
    });
    const r = await submitForm(prisma, token, { [normalRelationId]: target.id });
    if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);
    const row = await prisma.baseRecord.findFirst({ where: { id: r.data.recordId } });
    expect((row?.values as Record<string, unknown>)[normalRelationId]).toBe(target.id);
  });
});

describe("public form security — identifier submit lock (P3 / D)", () => {
  let fx: Fx;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  type LockRedis = QuotaRedis & FormLockRedis & { locks: Map<string, string> };

  function makeLockRedis(): LockRedis {
    const locks = new Map<string, string>();
    const quota = makeFakeRedis();
    return {
      locks,
      incr: quota.incr.bind(quota),
      expire: quota.expire.bind(quota),
      decr: quota.decr.bind(quota),
      async set(key, value, _px, _ttl, _nx) {
        if (locks.has(key)) return null;
        locks.set(key, value);
        return "OK";
      },
      async get(key) {
        return locks.get(key) ?? null;
      },
      async del(key) {
        locks.delete(key);
        return 1;
      },
    };
  }

  it("serializes concurrent reject-policy submits so only one record is created", async () => {
    const redis = makeLockRedis();
    const { token } = await makeForm(fx, {
      identifierFieldId: fx.emailId,
      repeatPolicy: "reject",
    });

    const values = { [fx.titleId]: "race", [fx.emailId]: "race@example.com" };
    const [first, second] = await Promise.all([
      submitForm(prisma, token, values, { redis }),
      submitForm(prisma, token, values, { redis }),
    ]);

    const created = [first, second].filter((r) => !("error" in r));
    const blocked = [first, second].filter((r) => "error" in r);
    expect(created).toHaveLength(1);
    expect(blocked).toHaveLength(1);
    const err = blocked[0];
    if (!err || !("error" in err)) throw new Error("expected one blocked result");
    expect(["DUPLICATE_SUBMISSION", "SUBMISSION_BUSY"]).toContain(err.error);

    const count = await prisma.baseRecord.count({
      where: { tableId: fx.spaceTableId, deletedAt: null },
    });
    expect(count).toBe(1);
  });

  it("fails open when Redis lock is unavailable", async () => {
    const redis: QuotaRedis & FormLockRedis = {
      incr: async () => 1,
      expire: async () => 1,
      decr: async () => 0,
      async set() {
        throw new Error("ECONNREFUSED");
      },
      async get() {
        return null;
      },
      async del() {
        return 0;
      },
    };
    const { token } = await makeForm(fx, {
      identifierFieldId: fx.emailId,
      repeatPolicy: "reject",
    });
    const r = await submitForm(
      prisma,
      token,
      { [fx.titleId]: "still lands", [fx.emailId]: "open@example.com" },
      { redis },
    );
    expect("error" in r).toBe(false);
  });
});

describe("public form security — searchRelations min query (Fix C)", () => {
  let fx: Fx;

  beforeEach(async () => {
    await resetDb();
    fx = await seed();
  });

  it("returns empty results when q is shorter than 2 characters", async () => {
    const plainRelation = await prisma.baseField.create({
      data: {
        tableId: fx.plainTableId,
        name: "Linked",
        type: "relation",
        config: { type: "relation", targetTableId: fx.targetTableId } as Prisma.InputJsonValue,
        position: 1,
        isPrimary: false,
      },
    });
    const nameField = await prisma.baseField.findFirst({
      where: { tableId: fx.targetTableId, isPrimary: true },
    });
    await prisma.baseRecord.create({
      data: {
        tableId: fx.targetTableId,
        values: { [nameField!.id]: "Findable" } as Prisma.InputJsonValue,
        createdById: fx.userId,
        updatedAt: new Date(),
      },
    });
    const { token } = await makeForm(fx, {
      tableId: fx.plainTableId,
      visibleFieldIds: [plainRelation.id],
    });

    const empty = await searchRelations(prisma, token, plainRelation.id, "", 20);
    const oneChar = await searchRelations(prisma, token, plainRelation.id, "F", 20);
    if ("error" in empty || "error" in oneChar) throw new Error("expected success envelope");
    expect(empty.data.results).toEqual([]);
    expect(oneChar.data.results).toEqual([]);
  });

  it("still returns matches for a query of at least 2 characters", async () => {
    const plainRelation = await prisma.baseField.create({
      data: {
        tableId: fx.plainTableId,
        name: "Linked",
        type: "relation",
        config: { type: "relation", targetTableId: fx.targetTableId } as Prisma.InputJsonValue,
        position: 1,
        isPrimary: false,
      },
    });
    const nameField = await prisma.baseField.findFirst({
      where: { tableId: fx.targetTableId, isPrimary: true },
    });
    await prisma.baseRecord.create({
      data: {
        tableId: fx.targetTableId,
        values: { [nameField!.id]: "Findable" } as Prisma.InputJsonValue,
        createdById: fx.userId,
        updatedAt: new Date(),
      },
    });
    const { token } = await makeForm(fx, {
      tableId: fx.plainTableId,
      visibleFieldIds: [plainRelation.id],
    });
    const r = await searchRelations(prisma, token, plainRelation.id, "fi", 20);
    if ("error" in r) throw new Error(`expected matches, got ${r.error}`);
    expect(r.data.results.map((x) => x.name)).toContain("Findable");
  });
});

describe("072 workspace CAPTCHA on public forms", () => {
  const ENCRYPTION_KEY = "b".repeat(64);
  const originalFetch = globalThis.fetch;
  const originalEncryptionKey = process.env["ENCRYPTION_KEY"];

  beforeEach(async () => {
    await resetDb();
    process.env["ENCRYPTION_KEY"] = ENCRYPTION_KEY;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalEncryptionKey === undefined) delete process.env["ENCRYPTION_KEY"];
    else process.env["ENCRYPTION_KEY"] = originalEncryptionKey;
    vi.restoreAllMocks();
  });

  it("exposes captcha on loadFormByToken when enabled", async () => {
    const fx = await seed();
    const { updateWorkspaceCaptchaSettings } = await import("../workspace-captcha.service.js");
    await updateWorkspaceCaptchaSettings(prisma, fx.workspaceId, {
      provider: "turnstile",
      siteKey: "pk-test",
      secretKey: "sk-test",
      enabledForPublicForms: true,
    });
    const { token } = await makeForm(fx, {});
    const r = await loadFormByToken(prisma, token);
    if ("error" in r) throw new Error(r.message);
    expect(r.data.captcha).toEqual({ provider: "turnstile", siteKey: "pk-test" });
  });

  it("submit succeeds when captcha is disabled", async () => {
    const fx = await seed();
    const { token } = await makeForm(fx, {});
    const r = await submitForm(prisma, token, { [fx.titleId]: "no captcha needed" });
    if ("error" in r) throw new Error(r.message);
    expect(r.data.outcome).toBe("created");
  });

  it("submit returns CAPTCHA_FAILED when required and token missing", async () => {
    const fx = await seed();
    const { updateWorkspaceCaptchaSettings } = await import("../workspace-captcha.service.js");
    await updateWorkspaceCaptchaSettings(prisma, fx.workspaceId, {
      provider: "turnstile",
      siteKey: "pk-test",
      secretKey: "sk-test",
      enabledForPublicForms: true,
    });
    const { token } = await makeForm(fx, {});
    const r = await submitForm(prisma, token, { [fx.titleId]: "blocked" });
    expect(r).toEqual({
      error: "CAPTCHA_FAILED",
      message: "CAPTCHA verification failed",
    });
  });

  it("submit succeeds when captcha token verifies", async () => {
    const fx = await seed();
    const { updateWorkspaceCaptchaSettings } = await import("../workspace-captcha.service.js");
    await updateWorkspaceCaptchaSettings(prisma, fx.workspaceId, {
      provider: "turnstile",
      siteKey: "pk-test",
      secretKey: "sk-test",
      enabledForPublicForms: true,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
    );
    const { token } = await makeForm(fx, {});
    const r = await submitForm(
      prisma,
      token,
      { [fx.titleId]: "with captcha" },
      { captchaToken: "valid-token" },
    );
    if ("error" in r) throw new Error(r.message);
    expect(r.data.outcome).toBe("created");
  });
});

describe("072 workspace CAPTCHA on public forms", () => {
  const ENCRYPTION_KEY = "b".repeat(64);
  const originalFetch = globalThis.fetch;
  const originalEncryptionKey = process.env["ENCRYPTION_KEY"];

  beforeEach(async () => {
    await resetDb();
    process.env["ENCRYPTION_KEY"] = ENCRYPTION_KEY;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (originalEncryptionKey === undefined) delete process.env["ENCRYPTION_KEY"];
    else process.env["ENCRYPTION_KEY"] = originalEncryptionKey;
    vi.restoreAllMocks();
  });

  it("exposes captcha on loadFormByToken when enabled", async () => {
    const fx = await seed();
    const { updateWorkspaceCaptchaSettings } = await import("../workspace-captcha.service.js");
    await updateWorkspaceCaptchaSettings(prisma, fx.workspaceId, {
      provider: "turnstile",
      siteKey: "pk-test",
      secretKey: "sk-test",
      enabledForPublicForms: true,
    });
    const { token } = await makeForm(fx, {});
    const r = await loadFormByToken(prisma, token);
    if ("error" in r) throw new Error(r.message);
    expect(r.data.captcha).toEqual({ provider: "turnstile", siteKey: "pk-test" });
  });

  it("submit succeeds when captcha is disabled", async () => {
    const fx = await seed();
    const { token } = await makeForm(fx, {});
    const r = await submitForm(prisma, token, { [fx.titleId]: "no captcha needed" });
    if ("error" in r) throw new Error(r.message);
    expect(r.data.outcome).toBe("created");
  });

  it("submit returns CAPTCHA_FAILED when required and token missing", async () => {
    const fx = await seed();
    const { updateWorkspaceCaptchaSettings } = await import("../workspace-captcha.service.js");
    await updateWorkspaceCaptchaSettings(prisma, fx.workspaceId, {
      provider: "turnstile",
      siteKey: "pk-test",
      secretKey: "sk-test",
      enabledForPublicForms: true,
    });
    const { token } = await makeForm(fx, {});
    const r = await submitForm(prisma, token, { [fx.titleId]: "blocked" });
    expect(r).toEqual({
      error: "CAPTCHA_FAILED",
      message: "CAPTCHA verification failed",
    });
  });

  it("submit succeeds when captcha token verifies", async () => {
    const fx = await seed();
    const { updateWorkspaceCaptchaSettings } = await import("../workspace-captcha.service.js");
    await updateWorkspaceCaptchaSettings(prisma, fx.workspaceId, {
      provider: "turnstile",
      siteKey: "pk-test",
      secretKey: "sk-test",
      enabledForPublicForms: true,
    });
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ success: true }), { status: 200 })),
    );
    const { token } = await makeForm(fx, {});
    const r = await submitForm(
      prisma,
      token,
      { [fx.titleId]: "with captcha" },
      { captchaToken: "valid-token" },
    );
    if ("error" in r) throw new Error(r.message);
    expect(r.data.outcome).toBe("created");
  });
});
