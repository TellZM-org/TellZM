import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import pagesRoute from "../pages.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  runControls,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";

/**
 * Cross-workspace access control on the page ACTION routes (spec 078
 * follow-up to T044/T045). Three holes of the same family as the id-mixing
 * set: the page and block in the URL are the attacker's own, but an id in the
 * block's or body's CONFIG names a row of another workspace:
 *
 *   (a) POST /pages/:pageId/blocks/:blockId/submit — a form block whose props
 *       say targetType "base_table" wrote its record into whatever table
 *       targetId named, with no workspace check.
 *   (b) POST /pages/:pageId/blocks/:blockId/execute — a button's create_task
 *       action trusted config.projectId, and wrote config.sectionId and
 *       config.assigneeId unchecked.
 *   (c) POST /pages/:pageId/blocks/:blockId/execute — a button's
 *       send_notification action notified whatever config.recipientIds held.
 *
 * The rule (same shape as the update_record gate from T044/T045): the WHOLE
 * execution is refused with the standard 404 before ANY action runs — no
 * partial application, no innocent sibling action, no silent dropping of bad
 * recipients. Controls prove the same requests wholly inside A keep working
 * (2xx and the rows exist).
 */

type PageRow = Awaited<ReturnType<typeof prisma.page.create>>;
type BlockRow = Awaited<ReturnType<typeof prisma.pageBlock.create>>;

type FamilyRows = {
  aPage: PageRow;
  aProject: Awaited<ReturnType<typeof prisma.project.create>>;
  aSection: Awaited<ReturnType<typeof prisma.section.create>>;
  aTable: Awaited<ReturnType<typeof prisma.baseTable.create>>;
  aField: Awaited<ReturnType<typeof prisma.baseField.create>>;
  aRecord: Awaited<ReturnType<typeof prisma.baseRecord.create>>;
  /** A's own form block, targeting A's own table — the (a) control. */
  aFormBlock: BlockRow;
  /** A's own button running every action type inside A — the (b)/(c) control. */
  aButton: BlockRow;
  bPage: PageRow;
  bProject: Awaited<ReturnType<typeof prisma.project.create>>;
  /** (a) attack: B's form block writing into A's table. */
  bFormBlock: BlockRow;
  /** (b) attack: create_task at A's project + an innocent notify to B's owner. */
  bProjectButton: BlockRow;
  /** (b) attack: B's own project but A's section. */
  bSectionButton: BlockRow;
  /** (b) attack: B's own project but A's owner as assignee. */
  bAssigneeButton: BlockRow;
  /** (c) attack: innocent task in B's project + notify A's owner (and B's owner). */
  bNotifyButton: BlockRow;
  /** open_page control: A's button opening A's own page. */
  aOpenButton: BlockRow;
  /** open_page attack: B's button opening A's page + an innocent task in B. */
  bOpenButton: BlockRow;
};

const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;

async function seedFamily(w: TwoWorkspaceWorld): Promise<FamilyRows> {
  const aPage = await prisma.page.create({
    data: { workspaceId: w.a.workspace.id, ownerId: w.a.owner.id, title: "A page", status: "draft" },
  });
  // The plain member needs the page's own "edit" grant (checkPageAccess) so
  // the control can fire execute/submit as them — same shape as the family test.
  await prisma.pagePermission.create({
    data: { pageId: aPage.id, subjectType: "user", subjectId: w.a.member.id, level: "full", grantedById: w.a.owner.id },
  });

  const aProject = await prisma.project.create({
    data: { workspaceId: w.a.workspace.id, name: "A project", slug: `ap-${Math.random().toString(36).slice(2, 9)}` },
  });
  const aSection = await prisma.section.create({
    data: { projectId: aProject.id, name: "A section" },
  });
  const aTable = await prisma.baseTable.create({
    data: { workspaceId: w.a.workspace.id, name: "A table", createdById: w.a.owner.id },
  });
  const aField = await prisma.baseField.create({
    data: { tableId: aTable.id, name: "Name", type: "text", config: {}, position: 0, isPrimary: true },
  });
  const aRecord = await prisma.baseRecord.create({
    data: { tableId: aTable.id, createdById: w.a.owner.id, values: { [aField.id]: "seed" } as Prisma.InputJsonValue },
  });

  const bPage = await prisma.page.create({
    data: { workspaceId: w.b.workspace.id, ownerId: w.b.owner.id, title: "B page", status: "draft" },
  });
  const bProject = await prisma.project.create({
    data: { workspaceId: w.b.workspace.id, name: "B project", slug: `bp-${Math.random().toString(36).slice(2, 9)}` },
  });

  const formProps = (tableId: string, fieldId: string) => ({
    targetType: "base_table",
    targetId: tableId,
    fields: [],
    fieldMappings: [{ formFieldKey: "name", targetFieldId: fieldId }],
  });

  const aFormBlock = await prisma.pageBlock.create({
    data: { pageId: aPage.id, type: "form", content: {}, props: json(formProps(aTable.id, aField.id)), position: 0, createdById: w.a.owner.id },
  });
  const bFormBlock = await prisma.pageBlock.create({
    data: { pageId: bPage.id, type: "form", content: {}, props: json(formProps(aTable.id, aField.id)), position: 0, createdById: w.b.owner.id },
  });

  const aButton = await prisma.pageBlock.create({
    data: {
      pageId: aPage.id,
      type: "button",
      content: {},
      props: json({
        actions: [
          { type: "create_task", config: { projectId: aProject.id, title: "control task", sectionId: aSection.id, assigneeId: w.a.member.id } },
          { type: "send_notification", config: { recipientIds: [w.a.member.id, w.a.owner.id], title: "control notify" } },
          { type: "update_record", config: { recordId: aRecord.id, tableId: aTable.id, values: { [aField.id]: "control-edit" } } },
        ],
      }),
      position: 1,
      createdById: w.a.owner.id,
    },
  });

  const bProjectButton = await prisma.pageBlock.create({
    data: {
      pageId: bPage.id,
      type: "button",
      content: {},
      props: json({
        actions: [
          { type: "create_task", config: { projectId: aProject.id, title: "PWNED" } },
          { type: "send_notification", config: { recipientIds: [w.b.owner.id], title: "innocent — must not run" } },
        ],
      }),
      position: 1,
      createdById: w.b.owner.id,
    },
  });
  const bSectionButton = await prisma.pageBlock.create({
    data: {
      pageId: bPage.id,
      type: "button",
      content: {},
      props: json({
        actions: [
          { type: "create_task", config: { projectId: bProject.id, title: "PWNED section", sectionId: aSection.id } },
        ],
      }),
      position: 2,
      createdById: w.b.owner.id,
    },
  });
  const bAssigneeButton = await prisma.pageBlock.create({
    data: {
      pageId: bPage.id,
      type: "button",
      content: {},
      props: json({
        actions: [
          { type: "create_task", config: { projectId: bProject.id, title: "PWNED assignee", assigneeId: w.a.owner.id } },
        ],
      }),
      position: 3,
      createdById: w.b.owner.id,
    },
  });
  const bNotifyButton = await prisma.pageBlock.create({
    data: {
      pageId: bPage.id,
      type: "button",
      content: {},
      props: json({
        actions: [
          { type: "create_task", config: { projectId: bProject.id, title: "innocent — must not run" } },
          { type: "send_notification", config: { recipientIds: [w.a.owner.id, w.b.owner.id], title: "PWNED notify" } },
        ],
      }),
      position: 4,
      createdById: w.b.owner.id,
    },
  });

  const aOpenButton = await prisma.pageBlock.create({
    data: {
      pageId: aPage.id,
      type: "button",
      content: {},
      props: json({ actions: [{ type: "open_page", config: { pageId: aPage.id } }] }),
      position: 5,
      createdById: w.a.owner.id,
    },
  });
  const bOpenButton = await prisma.pageBlock.create({
    data: {
      pageId: bPage.id,
      type: "button",
      content: {},
      props: json({
        actions: [
          { type: "create_task", config: { projectId: bProject.id, title: "innocent — must not run" } },
          { type: "open_page", config: { pageId: aPage.id } },
        ],
      }),
      position: 6,
      createdById: w.b.owner.id,
    },
  });

  return {
    aPage, aProject, aSection, aTable, aField, aRecord,
    aFormBlock, aButton, bPage, bProject, bFormBlock, bProjectButton, bSectionButton, bAssigneeButton, bNotifyButton,
    aOpenButton, bOpenButton,
  };
}

describe("pages actions — form submit and button actions refuse cross-workspace targets", () => {
  let app: FastifyInstance;
  let w: TwoWorkspaceWorld;
  let rows: FamilyRows;

  beforeAll(async () => {
    app = await buildAuthzApp([pagesRoute]);
  });

  afterAll(async () => {
    await app.close();
    await teardownAuthzHarness();
  });

  beforeEach(async () => {
    w = await seedTwoWorkspaces();
    rows = await seedFamily(w);
  });

  // ── (a) form submit — the target table must be the page's own workspace ──

  it("(a) submit: B's form block aimed at A's table answers 404 and writes nothing", async () => {
    setActingUser(w.b.owner);
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.bPage.id}/blocks/${rows.bFormBlock.id}/submit`,
      payload: { values: { name: "PWNED" } },
    });
    expectRefused(res);
    // Only the seeded record remains — the attack wrote nothing as B's owner.
    expect(await prisma.baseRecord.count({ where: { tableId: rows.aTable.id } })).toBe(1);
    expect(await prisma.baseRecord.count({ where: { tableId: rows.aTable.id, createdById: w.b.owner.id } })).toBe(0);
    expect(await prisma.formSubmission.count({ where: { blockId: rows.bFormBlock.id } })).toBe(0);
  });

  it("(a) control: A's owner and member submit into their own table", async () => {
    await runControls("submit into own table", w, () =>
      app.inject({
        method: "POST",
        url: `/pages/${rows.aPage.id}/blocks/${rows.aFormBlock.id}/submit`,
        payload: { values: { name: "control-value" } },
      }),
    );
    expect(await prisma.baseRecord.count({ where: { tableId: rows.aTable.id } })).toBe(3); // the seeded record + one per actor
    const submitted = await prisma.baseRecord.findFirst({
      where: { tableId: rows.aTable.id, values: { path: [rows.aField.id], equals: "control-value" } },
    });
    expect(submitted).not.toBeNull();
    expect(await prisma.baseRecord.count({ where: { tableId: rows.aTable.id, createdById: w.a.member.id } })).toBe(1);
    expect(await prisma.formSubmission.count({ where: { blockId: rows.aFormBlock.id } })).toBe(2);
  });

  describe("answers of a form on a page (spec 088)", () => {
    const answers = () => `/pages/${rows.aPage.id}/blocks/${rows.aFormBlock.id}/submissions`;
    async function answered(): Promise<{ id: string; recordId: string }> {
      setActingUser(w.a.owner);
      const res = await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/${rows.aFormBlock.id}/submit`, payload: { values: { name: "secret answer" } } });
      const { data } = res.json() as { data: { submissionId: string; resultRecordId: string } };
      return { id: data.submissionId, recordId: data.resultRecordId };
    }
    const allow = (level: string) =>
      prisma.pagePermission.create({ data: { pageId: rows.aPage.id, subjectType: "user", subjectId: w.a.guest.id, level, grantedById: w.a.owner.id } });

    it("are for those who may edit the page", async () => {
      await answered();
      const grant = await allow("view");
      setActingUser(w.a.guest);
      const refused = await app.inject({ method: "GET", url: answers() });
      expect(refused.statusCode).toBe(403);
      expect(refused.body).not.toContain("secret answer");

      await prisma.pagePermission.update({ where: { id: grant.id }, data: { level: "edit" } });
      const open = await app.inject({ method: "GET", url: answers() });
      expect(open.statusCode, open.body).toBe(200);
      expect(open.body).toContain("secret answer");
      // A guest shares no project with the owner: the name stays, the address goes.
      expect(open.body).not.toContain(w.a.owner.email);
    });

    it("are deleted with their record only by who may delete that record, and the record can be restored", async () => {
      const [first, second] = [await answered(), await answered()];
      await prisma.space.create({ data: { workspaceId: w.a.workspace.id, tableId: rows.aTable.id, name: "Space", slug: "space", createdById: w.a.owner.id } });
      const remove = (id: string) => app.inject({ method: "DELETE", url: `${answers()}/${id}` });

      setActingUser(w.a.member);
      const refused = await remove(first.id);
      expect(refused.statusCode, refused.body).toBe(403);
      expect(await prisma.formSubmission.count({ where: { id: first.id } })).toBe(1);
      expect(await prisma.baseRecord.findUnique({ where: { id: first.recordId } })).toMatchObject({ deletedAt: null });

      setActingUser(w.a.owner);
      const res = await remove(second.id);
      expect(res.statusCode, res.body).toBe(200);
      expect(await prisma.formSubmission.count({ where: { id: second.id } })).toBe(0);
      expect((await prisma.baseRecord.findUnique({ where: { id: second.recordId } }))?.deletedAt).toBeInstanceOf(Date);
    });
  });

  // ── (b) button create_task — project, section and assignee in-workspace ──

  it("(b) execute: B's create_task aimed at A's project answers 404 and nothing in the list runs", async () => {
    setActingUser(w.b.owner);
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.bPage.id}/blocks/${rows.bProjectButton.id}/execute`,
    });
    expectRefused(res);
    expect(await prisma.task.count({ where: { projectId: rows.aProject.id } })).toBe(0);
    // The innocent sibling action (notify B's own owner) must NOT have run.
    expect(await prisma.notification.count({ where: { userId: w.b.owner.id, title: "innocent — must not run" } })).toBe(0);
  });

  it("(b) execute: a foreign section id answers 404 and creates no task", async () => {
    setActingUser(w.b.owner);
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.bPage.id}/blocks/${rows.bSectionButton.id}/execute`,
    });
    expectRefused(res);
    expect(await prisma.task.count({ where: { projectId: rows.bProject.id } })).toBe(0);
  });

  it("(b) execute: a foreign assignee answers 404 and creates no task", async () => {
    setActingUser(w.b.owner);
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.bPage.id}/blocks/${rows.bAssigneeButton.id}/execute`,
    });
    expectRefused(res);
    expect(await prisma.task.count({ where: { projectId: rows.bProject.id } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: w.a.owner.id } })).toBe(0);
  });

  it("(b)(c) control: A's button running every action type inside A still works", async () => {
    await runControls("execute own button", w, () =>
      app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/${rows.aButton.id}/execute` }),
    );
    expect(await prisma.task.count({ where: { projectId: rows.aProject.id } })).toBe(2);
    const tasks = await prisma.task.findMany({ where: { projectId: rows.aProject.id } });
    for (const task of tasks) {
      expect(task.sectionId).toBe(rows.aSection.id);
      expect(task.assigneeId).toBe(w.a.member.id);
    }
    expect(await prisma.notification.count({ where: { userId: w.a.member.id, title: "control notify" } })).toBe(2);
    expect(await prisma.notification.count({ where: { userId: w.a.owner.id, title: "control notify" } })).toBe(2);
    const record = await prisma.baseRecord.findUnique({ where: { id: rows.aRecord.id } });
    expect((record?.values as Record<string, unknown>)?.[rows.aField.id]).toBe("control-edit");
  });

  // ── (c) button send_notification — recipients must be active members ─────

  it("(c) execute: B's notification aimed at A's owner answers 404 and nothing in the list runs", async () => {
    setActingUser(w.b.owner);
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.bPage.id}/blocks/${rows.bNotifyButton.id}/execute`,
    });
    expectRefused(res);
    // The foreign recipient got nothing — and the member recipient in the SAME
    // list got nothing either: bad recipients are refused, never dropped.
    expect(await prisma.notification.count({ where: { userId: w.a.owner.id, title: "PWNED notify" } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: w.b.owner.id, title: "PWNED notify" } })).toBe(0);
    // The innocent sibling action (task in B's own project) must NOT have run.
    expect(await prisma.task.count({ where: { projectId: rows.bProject.id } })).toBe(0);
  });

  // ── deactivated colleagues — same workspace, not another tenant ──────────

  it("(b)(c) control: a deactivated colleague does not stop the button, but gets neither task nor message", async () => {
    const button = await prisma.pageBlock.create({
      data: {
        pageId: rows.aPage.id,
        type: "button",
        content: {},
        props: json({
          actions: [
            { type: "create_task", config: { projectId: rows.aProject.id, title: "left-the-team task", assigneeId: w.a.member.id } },
            { type: "send_notification", config: { recipientIds: [w.a.member.id], title: "left-the-team notify" } },
          ],
        }),
        position: 9,
        createdById: w.a.owner.id,
      },
    });
    // The member has since been deactivated — but holds a membership row in
    // the button's own workspace, so the button keeps working for its users.
    // Nobody is given a task or told about a page they cannot open (spec 086).
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: w.a.workspace.id, userId: w.a.member.id } },
      data: { isActive: false },
    });

    setActingUser(w.a.owner);
    const res = await app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/${button.id}/execute` });
    expect(res.statusCode).toBe(200);
    expect(res.json().data).toMatchObject([
      { type: "create_task", status: "error", error: "This person is not a member of the workspace" },
      { type: "send_notification", status: "ok", data: { notified: 0 } },
    ]);
    expect(await prisma.task.count({ where: { title: "left-the-team task" } })).toBe(0);
    expect(await prisma.notification.count({ where: { userId: w.a.member.id, title: "left-the-team notify" } })).toBe(0);
  });

  // ── open_page — the target page must be of the button's own workspace ────

  it("(open_page) execute: B's button naming A's page answers 404 and leaks nothing", async () => {
    setActingUser(w.b.owner);
    const res = await app.inject({
      method: "POST",
      url: `/pages/${rows.bPage.id}/blocks/${rows.bOpenButton.id}/execute`,
    });
    expectRefused(res);
    // No existence oracle: A's page id must not come back in any form.
    expect(res.body).not.toContain(rows.aPage.id);
    // The innocent sibling action (task in B's own project) must NOT have run.
    expect(await prisma.task.count({ where: { projectId: rows.bProject.id } })).toBe(0);
  });

  it("(open_page) control: A's owner and member open their own page", async () => {
    const { owner } = await runControls("open own page", w, () =>
      app.inject({ method: "POST", url: `/pages/${rows.aPage.id}/blocks/${rows.aOpenButton.id}/execute` }),
    );
    expect(owner.body).toContain(rows.aPage.id);
  });
});
