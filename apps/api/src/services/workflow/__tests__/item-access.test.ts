import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import { itemOf, itemOpens, openItems, type Item } from "../item-access.js";

// One rule for everything a run, a delivery or a test is about (spec 088, FR-028). Every case is asked twice: alone and in a list.

let w: AccessWorld;
beforeEach(async () => {
  w = await accessWorld();
});

let counter = 0;
const next = () => `${(counter += 1)}-${Math.random().toString(36).slice(2, 8)}`;

async function person(name: string, capabilities: Prisma.InputJsonObject = {}, type: "MEMBER" | "GUEST" = "MEMBER"): Promise<string> {
  const id = await w.person(name, { type, view: "workspace" });
  await prisma.workspaceRole.updateMany({
    where: { members: { some: { userId: id } } },
    data: { capabilities: { view_projects: "workspace", ...capabilities } },
  });
  return id;
}

async function opens(userId: string, item: Item): Promise<boolean> {
  const alone = await itemOpens(prisma, userId, w.workspaceId, item);
  // A neighbour of every kind that nobody can open: it must not change the answer.
  const others = ["task", "submission", "record", "event", "process", "page"].map((kind) => ({ kind, id: null, projectId: "missing" }));
  expect((await openItems(prisma, userId, w.workspaceId, [...others, item])).has(item), "in a list").toBe(alone);
  return alone;
}

async function form(createdById: string, workspaceId = w.workspaceId): Promise<string> {
  return (await prisma.form.create({ data: { workspaceId, name: "Form", slug: `form-${next()}`, tableId: await table(workspaceId), createdById, fields: [], fieldMappings: {} } })).id;
}

async function answer(place: { formId: string } | { pageId: string }): Promise<Item> {
  const row = await prisma.formSubmission.create({ data: { ...place, values: {}, targetType: "none", targetId: "" } });
  return { kind: "submission", id: row.id };
}

async function calendar(createdById: string, scope: "PERSONAL" | "WORKSPACE" | "TEAMS_AND_USERS"): Promise<string> {
  return (await prisma.subCalendar.create({ data: { workspaceId: w.workspaceId, createdById, name: "Calendar", color: "#112233", scope } })).id;
}

async function table(workspaceId = w.workspaceId): Promise<string> {
  return (await prisma.baseTable.create({ data: { workspaceId, name: "Table", createdById: w.owner } })).id;
}

describe("an answer to a form", () => {
  it("follows the reach of the right over the maker of the form", async () => {
    const [none, own, team, all] = [
      await person("None"),
      await person("Own", { manage_form_submissions: "own" }),
      await person("Team", { manage_form_submissions: "team" }),
      await person("All", { manage_form_submissions: "workspace" }),
    ];
    await w.team([own, team]);
    const [olafs, owns] = [await answer({ formId: await form(w.owner) }), await answer({ formId: await form(own) })];
    expect([await opens(none, olafs), await opens(own, olafs), await opens(team, olafs), await opens(all, olafs)]).toEqual([false, false, false, true]);
    expect([await opens(none, owns), await opens(own, owns), await opens(team, owns), await opens(all, owns)]).toEqual([false, true, true, true]);
  });

  it("of a form on a page needs the right to edit the page", async () => {
    const [reader, editor] = [await person("Reader", { manage_form_submissions: "workspace" }), await person("Editor")];
    const page = await prisma.page.create({ data: { workspaceId: w.workspaceId, ownerId: w.owner, title: "Page" } });
    await prisma.pagePermission.create({ data: { pageId: page.id, subjectType: "user", subjectId: editor, level: "edit", grantedById: w.owner } });
    const item = await answer({ pageId: page.id });
    expect([await opens(reader, item), await opens(editor, item), await opens(w.owner, item)]).toEqual([false, true, true]);
  });

  it("that is deleted counts with its form; without any place nobody opens it", async () => {
    const own = await person("Own", { manage_form_submissions: "own" });
    const all = await person("All", { manage_form_submissions: "workspace" });
    const [mine, olafs] = [await form(own), await form(w.owner)];
    expect(await opens(own, { kind: "submission", id: "gone", sourceId: mine })).toBe(true);
    expect(await opens(own, { kind: "submission", id: "gone", sourceId: olafs })).toBe(false);
    expect(await opens(own, { kind: "submission", id: "gone", sourceId: "deleted-form" })).toBe(false);
    expect(await opens(all, { kind: "submission", id: "gone", sourceId: "deleted-form" })).toBe(true);
    expect(await opens(all, { kind: "submission", id: null })).toBe(false);
  });
});

describe("a record, an entry, a calendar entry, a process", () => {
  it("a record follows its table: no guest, unless the table is the one of a space", async () => {
    const [member, guest] = [await person("Member"), await person("Guest", {}, "GUEST")];
    const [plain, ofSpace] = [await table(), await table()];
    await prisma.space.create({ data: { workspaceId: w.workspaceId, name: "Space", slug: `s-${next()}`, tableId: ofSpace, createdById: w.owner } });
    for (const [tableId, forGuest] of [[plain, false], [ofSpace, true]] as const) {
      const row = await prisma.baseRecord.create({ data: { tableId, values: {}, createdById: w.owner } });
      for (const item of [{ kind: "record", id: row.id }, { kind: "entry", id: row.id }, { kind: "record", id: null, sourceId: tableId }]) {
        expect(await opens(member, item)).toBe(true);
        expect(await opens(guest, item)).toBe(forGuest);
      }
    }
    expect(await opens(member, { kind: "record", id: null })).toBe(false);
  });

  it("a calendar entry follows its calendar, with what was shared", async () => {
    const [maker, shared, other] = [await person("Maker"), await person("Shared"), await person("Other")];
    const place = { personal: await calendar(maker, "PERSONAL"), everybody: await calendar(maker, "WORKSPACE"), some: await calendar(maker, "TEAMS_AND_USERS") };
    await prisma.subCalendarAccess.create({ data: { subCalendarId: place.some, userId: shared, level: "VIEW", grantedById: maker } });
    const seen = async (userId: string) => {
      const answers: boolean[] = [];
      for (const subCalendarId of Object.values(place)) {
        const row = await prisma.calendarEvent.create({
          data: { subCalendarId, title: "Entry", allDay: true, startDate: new Date(), createdById: maker },
        });
        const answered = await opens(userId, { kind: "event", id: row.id });
        expect(await opens(userId, { kind: "event", id: null, sourceId: subCalendarId })).toBe(answered);
        answers.push(answered);
      }
      return answers;
    };
    expect(await seen(maker)).toEqual([true, true, true]);
    expect(await seen(shared)).toEqual([false, true, true]);
    expect(await seen(other)).toEqual([false, true, false]);
    expect(await seen(w.owner), "nobody opens the personal calendar of somebody else").toEqual([false, true, true]);
  });

  it("a run of a process needs the right to see processes, or a step in it", async () => {
    const [none, holder, viewer] = [await person("None"), await person("Holder"), await person("Viewer", { view_processes: "workspace" })];
    const masterTableId = await table();
    const master = await prisma.baseRecord.create({ data: { tableId: masterTableId, values: {}, createdById: w.owner } });
    const template = await prisma.formProcessTemplate.create({
      data: {
        workspaceId: w.workspaceId,
        name: "Process",
        triggerFormId: await form(w.owner),
        triggerFormRef: "a",
        masterTableId,
        createdById: w.owner,
        nodes: [],
        edges: [],
      },
    });
    const run = await prisma.formProcessInstance.create({
      data: {
        templateId: template.id,
        workspaceId: w.workspaceId,
        masterRecordId: master.id,
        triggeredById: w.owner,
        nodeStates: [{ ref: "a", status: "completed", assigneeId: holder }],
      },
    });
    const item = { kind: "process", id: run.id };
    expect([await opens(none, item), await opens(holder, item), await opens(viewer, item), await opens(w.owner, item)]).toEqual([false, true, true, true]);
  });
});

describe("the rest", () => {
  it("things of a project follow the project; what belongs to nothing is open to active members only", async () => {
    const lena = await w.person("Lena", { view: "own" });
    const gone = await w.person("Gone", { view: "workspace", isActive: false });
    const [open, closed] = [await w.project([lena]), await w.project()];
    expect(await opens(lena, { kind: "task", id: await w.task(open) })).toBe(true);
    expect(await opens(lena, { kind: "task", id: await w.task(closed) })).toBe(false);
    expect(await opens(lena, { kind: "task", id: await w.task(closed, { assigneeId: lena }) })).toBe(true);
    expect(await opens(lena, { kind: "task", id: "gone", projectId: closed })).toBe(false);
    expect(await opens(lena, { kind: "project", id: closed })).toBe(false);
    for (const kind of ["none", "member", "webhook"]) {
      expect(await opens(lena, { kind, id: null }), kind).toBe(true);
      expect(await opens(lena, { kind, id: null, projectId: closed }), kind).toBe(false);
      expect(await opens(gone, { kind, id: null }), kind).toBe(false);
    }
  });

  it("a kind that is not known here is closed, to the owner too", async () => {
    expect(await opens(w.owner, { kind: "form_submission", id: "answer" })).toBe(false);
  });

  it("nothing of another workspace is open", async () => {
    const other = await accessWorld();
    const foreignTable = await table(other.workspaceId);
    const record = await prisma.baseRecord.create({ data: { tableId: foreignTable, values: {}, createdById: w.owner } });
    await prisma.workspaceMember.create({ data: { workspaceId: other.workspaceId, userId: w.owner, role: "OWNER" } });
    expect(await opens(w.owner, { kind: "record", id: record.id })).toBe(false);
    expect(await opens(w.owner, await answer({ formId: await form(w.owner, other.workspaceId) }))).toBe(false);
  });

  it("an event names the place of its item", () => {
    const data = { formId: "f", tableId: "t", subCalendarId: "c" };
    const source = (kind: string) => itemOf({ projectId: null, item: { kind, id: "i" }, data }).sourceId;
    expect(["submission", "record", "entry", "event", "task"].map(source)).toEqual(["f", "t", "t", "c", null]);
  });
});
