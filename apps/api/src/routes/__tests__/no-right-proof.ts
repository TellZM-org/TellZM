/**
 * What no-right.authz.test.ts proves for requests and no-right.tools.authz.test.ts for assistant tools (spec 088,
 * contracts/task-rights.md, net 4): somebody who sees every project, but has none of the six rights for tasks, projects
 * and sections, is refused wherever one of them counts, and nothing changes. Everywhere else they get their answer, and no
 * task, project or section changes. The same for somebody whose rights reach only their own things, and who has none.
 *
 * That the owner may do all of it is proven by closed-project.*authz.test.ts with the same examples.
 */
import type { FastifyInstance } from "fastify";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS, refusalText, type Capabilities } from "@axon/shared-types";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { teardownAuthzHarness } from "./authz-harness.js";
import { ask, buildWholeApp, connectAssistant, keepRows, TOOLS, type Assistant, type KeptRows, type Person } from "./closed-project-app.js";
import { exampleWorld, type ExampleWorld, type Things } from "./closed-project-example-world.js";
import { callsOfTool, requestsFor } from "./closed-project-examples.js";
import type { Sent } from "./closed-project-refusals.js";
import { REQUESTS_WITHOUT_RIGHT, TOOLS_WITHOUT_RIGHT, WORK_ROWS, type Door, type DoorLine, type Expected, type Own } from "./no-right-doors.js";

type Reach = "none" | "own";

/** What an Admin may, but for tasks, projects and sections. "Create Tasks" is yes or no: with "own" it is a yes. */
function rightsWith(reach: Reach): Capabilities {
  return {
    ...BUILT_IN_ROLE_DEFAULTS.ADMIN.capabilities,
    view_projects: "workspace", create_tasks: reach === "own", edit_tasks: reach, delete_tasks: reach, edit_projects: reach,
    delete_projects: reach, manage_sections: reach,
  };
}

type Somebody = Person & { own: Own; world: ExampleWorld; things: Things; connectionId: string };

/** A member with these rights who may do everything else: leads the team, manages the space, edits the app and the pages. No task, project or section is theirs. */
async function addPerson(w: ExampleWorld, name: string, reach: Reach): Promise<Somebody> {
  const { workspaceId } = w;
  const { projectId, taskId, sectionId, pageId } = w.c;
  const owner = w.olaf.id;
  const { id } = await prisma.user.create({ data: { clerkId: `c_${name}_${workspaceId}`, email: `${name.toLowerCase()}-${workspaceId}@example.test`, name } });
  const role = await prisma.workspaceRole.create({ data: { workspaceId, name: `Role of ${name}`, capabilities: rightsWith(reach) } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: id, role: "MEMBER", roleId: role.id } });
  await prisma.companyMember.create({ data: { companyId: w.company.id, userId: id, role: "MEMBER", isActive: true } });
  await prisma.teamMember.create({ data: { teamId: w.teamId, userId: id, role: "LEAD" } });
  await prisma.spaceRole.create({ data: { spaceId: w.spaceId, subjectType: "user", subjectId: id, role: "manager" } });
  await prisma.appPermission.create({ data: { appId: w.appId, userId: id, level: "EDIT", grantedById: owner } });
  const bucket = await prisma.bucket.create({ data: { userId: id, name: "Mine" } });
  const { oauthClientId } = await prisma.assistantConnection.findFirstOrThrow({ where: { id: w.connections.olaf } });
  const connection = await prisma.assistantConnection.create({
    data: {
      userId: id, workspaceId, oauthClientId, accessTokenHash: `a_${id}`, refreshTokenHash: `r_${id}`, scopes: [],
      accessTokenExpiresAt: new Date("2030-01-01"), refreshTokenExpiresAt: new Date("2030-01-01"),
    },
  });

  // What belongs to the person on somebody else's task
  const body = { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Mine" }] }] };
  const comment = await prisma.comment.create({ data: { taskId, authorId: id, body } });
  const remark = await prisma.pageComment.create({ data: { pageId, authorId: id, content: body } });
  const time = await prisma.timeEntry.create({ data: { taskId, userId: id, duration: 5 } });
  await prisma.taskWatcher.create({ data: { taskId, userId: id } });
  await prisma.checklistFeedbackFlag.create({ data: { checklistItemId: w.c.itemId, flaggedById: id } });
  const tag = await prisma.tag.create({ data: { workspaceId, name: `Tag of ${name}`, color: "#0000ff" } });
  const button = await prisma.pageBlock.create({
    data: {
      pageId, type: "button", props: { label: "Add", actions: [{ type: "create_task", config: { projectId, title: "New" } }] }, content: {}, plainText: "", position: 20,
      createdById: owner,
    },
  });
  const link = await prisma.crossEntityLink.create({ data: { recordId: w.recordId, fieldId: w.relationFieldId, entityType: "project", entityId: w[reach === "none" ? "a" : "b"].projectId } });

  // Only its maker changes a wiki or a schedule
  const wikiOf = async (wikiId: string) => {
    const { id: _id, ...wiki } = await prisma.wiki.findUniqueOrThrow({ where: { id: wikiId } });
    const { id: homePageId } = await prisma.page.create({ data: { workspaceId, title: "Home", ownerId: owner } });
    const { id: copy } = await prisma.wiki.create({ data: { ...wiki, homePageId, createdById: id } });
    const rows = await prisma.wikiPage.findMany({ where: { wikiId } });
    await prisma.wikiPage.createMany({ data: rows.map(({ id: _rowId, ...row }) => ({ ...row, wikiId: copy })) });
    return copy;
  };
  const [wikiId, ownWikiId] = [await wikiOf(w.wikiId), await wikiOf(w.c.wikiId)];
  const { id: wikiPageId } = await prisma.wikiPage.findFirstOrThrow({ where: { wikiId: ownWikiId } });
  const { id: _scheduleId, variableExpressions, ...plan } = await prisma.pageSchedule.findUniqueOrThrow({ where: { id: w.c.scheduleId } });
  const schedule = await prisma.pageSchedule.create({ data: { ...plan, variableExpressions: variableExpressions ?? {}, createdById: id } });

  // In the bin, put there by the person: today that alone is enough to take it out again.
  const gone = { deletedAt: new Date(), deletedById: id };
  const task = await prisma.task.create({ data: { workspaceId, projectId, sectionId, title: "Gone", status: "todo", creatorId: owner, ...gone } });
  const project = await prisma.project.create({ data: { workspaceId, name: "Gone", slug: `gone-${id}`, members: { create: { userId: owner, role: "OWNER" } }, ...gone } });
  const section = await prisma.section.create({ data: { projectId, name: "Gone", ...gone } });
  const item = await prisma.checklistItem.create({ data: { taskId, title: "Gone", ...gone } });
  const file = await prisma.attachment.create({
    data: { taskId, workspaceId, name: "gone.txt", url: "/uploads/gone.txt", mimeType: "text/plain", sizeBytes: 1, uploadedBy: owner, ...gone },
  });
  const words = await prisma.comment.create({ data: { taskId, authorId: id, body, ...gone } });
  const page = await prisma.page.create({ data: { workspaceId, projectId, title: "Gone", ownerId: owner, ...gone } });

  // Pages and boards ask who may edit them
  const shared = { subjectId: id, grantedById: owner };
  await prisma.pagePermission.createMany({
    data: [pageId, page.id, w.c.subPageId, w.c.thirdPageId, w.c.removedPageId].map((one) => ({ ...shared, pageId: one, subjectType: "user", level: "full" })),
  });
  await prisma.whiteboardPermission.create({ data: { ...shared, whiteboardId: w.shelfBoardId, subjectType: "USER", level: "EDIT" } });
  await prisma.pagePin.create({ data: { userId: id, pageId } });

  return {
    id, connectionId: connection.id,
    own: {
      buttonId: button.id, linkId: link.id, tagId: tag.id,
      bin: { taskId: task.id, projectId: project.id, sectionId: section.id, itemId: item.id, fileId: file.id, commentId: words.id, pageId: page.id },
    },
    world: { ...w, bucketId: bucket.id, wikiId },
    things: { ...w.c, commentId: comment.id, pageCommentId: remark.id, timeId: time.id, wikiId: ownWikiId, wikiPageId, scheduleId: schedule.id },
  };
}

function fits(pattern: string, name: string): boolean {
  return new RegExp(`^${pattern.split("*").map((part) => part.replace(/[/:]/g, "\\$&")).join(".*")}$`).test(name);
}

type Decided = { name: string; expected: Expected | readonly Expected[]; door: Door };

export function proveDoors(input: {
  /** All that change something and touch project content. */
  doors: readonly string[];
  lines: readonly DoorLine[];
  /** Whether closed-project-examples.ts and its sisters know a call. A door that asks a right is called in any case. */
  hasExample: (name: string) => boolean;
}): void {
  const { doors, lines } = input;
  const lineOf = (name: string) => lines.find(([, pattern]) => fits(pattern, name));
  const decided = doors.flatMap((name): Decided[] => {
    const line = lineOf(name);
    return line ? [{ name, expected: line[0], door: line[2] ?? {} }] : [];
  });
  const answers = ({ expected }: Decided): readonly Expected[] => [expected].flat();
  const asking = decided.filter((one) => answers(one).some((answer) => answer !== "allowed"));
  const allowed = decided.filter((one) => answers(one).every((answer) => answer === "allowed") && input.hasExample(one.name));

  let app: FastifyInstance;
  let kept: KeptRows;
  const people = {} as Record<Reach, Somebody>;
  const assistants = {} as Record<Reach, Assistant>;
  beforeAll(async () => {
    ({ app } = await buildWholeApp());
    const w = await exampleWorld();
    people.none = await addPerson(w, "Nora", "none");
    people.own = await addPerson(w, "Omar", "own");
    for (const reach of ["none", "own"] as const) assistants[reach] = await connectAssistant(people[reach], w.workspaceId, people[reach].connectionId);
    kept = await keepRows();
  }, 120_000);
  /** After setup.ts has emptied the tables. It leaves the rules of repeating tasks, which hang on nothing. */
  async function restore(): Promise<void> {
    await prisma.recurringRule.deleteMany();
    await kept.restore();
  }
  beforeEach(restore);
  afterAll(async () => {
    await kept.drop();
    for (const assistant of Object.values(assistants)) await assistant.close();
    await app.close();
    await teardownAuthzHarness();
  });

  /** The calls of a door, each with the answer it should get. */
  function callsOf(one: Decided, reach: Reach): (Sent & { answer: Expected })[] {
    const { name } = one;
    const { own, world, things, ...me } = people[reach];
    const tool = TOOLS.find((candidate) => candidate.name === name);
    const calls: Sent[] = tool
      ? callsOfTool(tool, things, world, me, TOOLS_WITHOUT_RIGHT(own)[name]).map((args) => ({
          sent: JSON.stringify(args),
          send: async () => {
            const { ok, text, code } = await assistants[reach].call(name, args);
            return { status: ok ? 200 : code === "FORBIDDEN" ? 403 : 400, text: ok ? text : `${code ?? ""} ${text}` };
          },
        }))
      : requestsFor(name, things, world, me, REQUESTS_WITHOUT_RIGHT(own)[name])
          .filter(({ mixed }) => !mixed)
          .map((request) => ({
            sent: `${request.url} ${JSON.stringify(request.body) ?? ""}`,
            ...(request.refusal ? { refusal: request.refusal } : {}),
            send: async () => {
              const { status, body } = await ask(app, me, request);
              return { status, text: body };
            },
          }));
    const expected = answers(one);
    if (expected.length > 1 && expected.length !== calls.length) throw new Error(`${name}: ${calls.length} calls and ${expected.length} answers`);
    return calls.map((call, i) => ({ ...call, answer: expected.length > 1 ? expected[i]! : expected[0]! }));
  }

  /** What is wrong with a door for this person, one line for each call. */
  async function wrongAnswers(one: Decided, reach: Reach): Promise<string[]> {
    const { door } = one;
    const wrong: string[] = [];
    let first = true;
    for (const { sent, refusal, answer, send } of callsOf(one, reach)) {
      if (answer === "create_tasks" && reach === "own") continue;
      if (!first) {
        await resetDb();
        await restore();
      }
      first = false;
      const { status, text } = await send();
      const { late } = door;
      if (late) await vi.waitFor(async () => expect(await kept.changed()).toContain(late), 5_000);
      const changed = await kept.changed();
      const said = `${sent}: ${status} ${text.slice(0, 300)}`;
      if (answer === "allowed") {
        const fine = status < 300 || [refusal, door.says].some((words) => words !== undefined && text.includes(words));
        if (!fine) wrong.push(`allowed, but ${said}`);
        const work = changed.filter((table) => WORK_ROWS.includes(table) && !door.writes?.includes(table));
        if (work.length > 0) wrong.push(`allowed, but changed ${work.join(", ")}: ${said}`);
        continue;
      }
      if (changed.length > 0) wrong.push(`${answer} not asked, changed ${changed.join(", ")}: ${said}`);
      else if (door.left && reach === "own") {
        if (!text.includes(door.left)) wrong.push(`${answer} not asked, changed nothing: ${said}`);
      } else if (door.text ? status < 400 : status !== 403 && !door.listed) wrong.push(`${answer} not asked, or no 403; changed nothing: ${said}`);
      else if (!text.includes(door.text ?? refusalText(answer, reach))) wrong.push(`${answer} not asked, refused for another reason: ${said}`);
    }
    return wrong;
  }

  const titled = (list: readonly Decided[]): [string, Decided][] => list.map((one) => [one.name, one]);
  const asksOther = (one: Decided): boolean => answers(one).some((answer) => answer !== "allowed" && answer !== "create_tasks");

  it("every door is decided, and every line fits one", () => {
    expect(doors.filter((name) => !lineOf(name))).toEqual([]);
    const used = new Set(doors.map(lineOf));
    expect(lines.filter((line) => !used.has(line)).map(([, pattern]) => pattern)).toEqual([]);
    expect(lines.filter(([expected, , door]) => expected === "allowed" && !door?.why).map(([, pattern]) => pattern)).toEqual([]);
  });

  describe("without any of the six rights: refused, and nothing changes", () => {
    it.each(titled(asking))("%s", async (_name, one) => {
      const wrong = await wrongAnswers(one, "none");
      expect(wrong, wrong.join("\n")).toEqual([]);
    });
  });

  describe("with rights for own things only, and nothing of their own: the same", () => {
    it.each(titled(asking.filter(asksOther)))("%s", async (_name, one) => {
      const wrong = await wrongAnswers(one, "own");
      expect(wrong, wrong.join("\n")).toEqual([]);
    });
  });

  describe("what asks another right, or none, goes on working and changes no task, project or section", () => {
    it.each(titled(allowed))("%s", async (_name, one) => {
      const wrong = await wrongAnswers(one, "none");
      expect(wrong, wrong.join("\n")).toEqual([]);
    });
  });
}

