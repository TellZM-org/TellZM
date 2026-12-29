// 062 — publishing a form view: acknowledgement, token rotation, config rules.
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";

import { prisma, resetDb } from "../../../__tests__/setup.js";
import {
  publishForm,
  unpublishForm,
  listPublishedForms,
  updateView,
  createView,
} from "../base-view.service.js";

const EMPTY = {} as Prisma.InputJsonValue;
const rnd = () => Math.random().toString(36).slice(2, 10);

type Fx = {
  userId: string;
  workspaceId: string;
  tableId: string;
  titleId: string;
  emailId: string;
  spaceId: string;
};

async function seed(): Promise<Fx> {
  const user = await prisma.user.create({
    data: { clerkId: `c_${rnd()}`, email: `t${rnd()}@local`, name: "P", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${rnd()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${rnd()}`, companyId: company.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "OWNER" } });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "tbl", createdById: user.id, updatedAt: new Date() },
  });
  const title = await prisma.baseField.create({
    data: { tableId: table.id, name: "Title", type: "text", config: EMPTY, position: 0, isPrimary: true },
  });
  const email = await prisma.baseField.create({
    data: { tableId: table.id, name: "Email", type: "text", config: EMPTY, position: 1, isPrimary: false },
  });
  const space = await prisma.space.create({
    data: {
      workspaceId: ws.id,
      tableId: table.id,
      name: "Feedback",
      slug: `sp-${rnd()}`,
      createdById: user.id,
      updatedAt: new Date(),
    },
  });
  return {
    userId: user.id,
    workspaceId: ws.id,
    tableId: table.id,
    titleId: title.id,
    emailId: email.id,
    spaceId: space.id,
  };
}

async function makeFormView(fx: Fx, typeConfigExtra: Record<string, unknown> = {}) {
  const r = await createView(prisma, {
    workspaceId: fx.workspaceId,
    source: { kind: "custom", id: fx.tableId },
    name: "Report a bug",
    type: "form",
    createdById: fx.userId,
    config: {
      filter: { op: "and", conditions: [] },
      sort: [],
      groupBy: null,
      visibleFieldIds: [fx.titleId, fx.emailId],
      typeConfig: {
        type: "form",
        visibleFieldIds: [fx.titleId, fx.emailId],
        requiresAuth: true,
        ...typeConfigExtra,
      },
    } as never,
  });
  if ("error" in r) throw new Error(`seed view failed: ${r.error} ${r.message}`);
  return r.data;
}

async function tokenOf(viewId: string): Promise<string | undefined> {
  const row = await prisma.baseView.findFirst({ where: { id: viewId } });
  return (row?.config as { typeConfig?: { token?: string } } | null)?.typeConfig?.token;
}

describe("062 publish / unpublish", () => {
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

  it("refuses to publish without an explicit acknowledgement (FR-002)", async () => {
    const view = await makeFormView(fx);
    const r = await publishForm(prisma, view.id, fx.userId, false);
    expect("error" in r && r.error).toBe("VALIDATION");

    const row = await prisma.baseView.findFirst({ where: { id: view.id } });
    const tc = (row?.config as { typeConfig: { requiresAuth: boolean } }).typeConfig;
    expect(tc.requiresAuth).toBe(true); // still private
  });

  it("publishes when acknowledged, and stamps when (FR-002)", async () => {
    const view = await makeFormView(fx);
    const r = await publishForm(prisma, view.id, fx.userId, true);
    if ("error" in r) throw new Error(`expected publish to succeed: ${r.message}`);
    expect(r.data.token).toBeTruthy();

    const row = await prisma.baseView.findFirst({ where: { id: view.id } });
    const tc = (row?.config as {
      typeConfig: { requiresAuth: boolean; publishAcknowledgedAt?: string };
    }).typeConfig;
    expect(tc.requiresAuth).toBe(false);
    expect(tc.publishAcknowledgedAt).toBeTruthy();
  });

  it("REGRESSION: unpublish rotates the token so the old link cannot be re-armed (FR-013)", async () => {
    // Pre-062 the token was minted once at view creation and never changed, so
    // unpublish → republish handed the SAME address back to anyone who kept the
    // old link — silently, since the publisher believed it was dead.
    const view = await makeFormView(fx);
    await publishForm(prisma, view.id, fx.userId, true);
    const first = await tokenOf(view.id);

    await unpublishForm(prisma, view.id, fx.userId);
    const afterUnpublish = await tokenOf(view.id);
    expect(afterUnpublish).not.toBe(first);

    await publishForm(prisma, view.id, fx.userId, true);
    const republished = await tokenOf(view.id);
    expect(republished).not.toBe(first);
  });

  it("unpublish makes the form private again (FR-013)", async () => {
    const view = await makeFormView(fx);
    await publishForm(prisma, view.id, fx.userId, true);
    const r = await unpublishForm(prisma, view.id, fx.userId);
    if ("error" in r) throw new Error("expected unpublish to succeed");
    expect(r.data.tokenRotated).toBe(true);

    const row = await prisma.baseView.findFirst({ where: { id: view.id } });
    const tc = (row?.config as { typeConfig: { requiresAuth: boolean } }).typeConfig;
    expect(tc.requiresAuth).toBe(true);
  });
});

describe("062 form config validation", () => {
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

  it("refuses an identifier that is not an exposed field (research 3)", async () => {
    // Caught at save time on purpose: an identifier the form does not expose
    // makes every submission fail, a break only strangers would ever hit.
    const view = await makeFormView(fx);
    const r = await updateView(prisma, view.id, fx.userId, {
      config: {
        filter: { op: "and", conditions: [] },
        sort: [],
        groupBy: null,
        visibleFieldIds: [fx.titleId],
        typeConfig: {
          type: "form",
          visibleFieldIds: [fx.titleId],
          requiresAuth: true,
          identifierFieldId: fx.emailId, // exists on the table, NOT on the form
        },
      } as never,
    });
    expect("error" in r && r.error).toBe("VALIDATION");
  });

  it("refuses a once-only policy with no identifier to deduplicate on", async () => {
    const view = await makeFormView(fx);
    const r = await updateView(prisma, view.id, fx.userId, {
      config: {
        filter: { op: "and", conditions: [] },
        sort: [],
        groupBy: null,
        visibleFieldIds: [fx.titleId],
        typeConfig: {
          type: "form",
          visibleFieldIds: [fx.titleId],
          requiresAuth: true,
          repeatPolicy: "reject",
        },
      } as never,
    });
    expect("error" in r && r.error).toBe("VALIDATION");
  });

  it("accepts an identifier that IS exposed", async () => {
    const view = await makeFormView(fx);
    const r = await updateView(prisma, view.id, fx.userId, {
      config: {
        filter: { op: "and", conditions: [] },
        sort: [],
        groupBy: null,
        visibleFieldIds: [fx.titleId, fx.emailId],
        typeConfig: {
          type: "form",
          visibleFieldIds: [fx.titleId, fx.emailId],
          requiresAuth: true,
          identifierFieldId: fx.emailId,
          repeatPolicy: "reject",
        },
      } as never,
    });
    expect("error" in r).toBe(false);
  });
});

describe("062 published-forms overview (FR-012)", () => {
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

  it("lists published forms and omits unpublished ones", async () => {
    const published = await makeFormView(fx);
    const draft = await makeFormView(fx);
    await publishForm(prisma, published.id, fx.userId, true);

    const r = await listPublishedForms(prisma, fx.workspaceId);
    if ("error" in r) throw new Error("expected the overview to load");
    const ids = r.data.map((x) => x.viewId);
    expect(ids).toContain(published.id);
    expect(ids).not.toContain(draft.id);
  });

  it("names the space each form files into, so an admin knows what is exposed", async () => {
    const view = await makeFormView(fx);
    await publishForm(prisma, view.id, fx.userId, true);

    const r = await listPublishedForms(prisma, fx.workspaceId);
    if ("error" in r) throw new Error("expected the overview to load");
    expect(r.data[0]?.spaceId).toBe(fx.spaceId);
    expect(r.data[0]?.spaceName).toBe("Feedback");
  });

  it("counts submissions per form, not per space", async () => {
    // Two forms on the same space must not each report the space's total.
    const a = await makeFormView(fx);
    const b = await makeFormView(fx);
    await publishForm(prisma, a.id, fx.userId, true);
    await publishForm(prisma, b.id, fx.userId, true);
    await prisma.baseRecord.create({
      data: {
        tableId: fx.tableId,
        values: {} as Prisma.InputJsonValue,
        createdById: fx.userId,
        sourceType: "form_view",
        sourceEntityId: a.id,
        updatedAt: new Date(),
      },
    });

    const r = await listPublishedForms(prisma, fx.workspaceId);
    if ("error" in r) throw new Error("expected the overview to load");
    expect(r.data.find((x) => x.viewId === a.id)?.submissionCount).toBe(1);
    expect(r.data.find((x) => x.viewId === b.id)?.submissionCount).toBe(0);
  });

  it("drops a form from the overview once it is unpublished (SC-007)", async () => {
    const view = await makeFormView(fx);
    await publishForm(prisma, view.id, fx.userId, true);
    await unpublishForm(prisma, view.id, fx.userId);

    const r = await listPublishedForms(prisma, fx.workspaceId);
    if ("error" in r) throw new Error("expected the overview to load");
    expect(r.data.map((x) => x.viewId)).not.toContain(view.id);
  });
});
