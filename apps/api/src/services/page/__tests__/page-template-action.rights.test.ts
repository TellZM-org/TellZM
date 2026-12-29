/** Spec 088, group 7: each step of a page template asks the right for what it makes. A refused step makes nothing, the others go on. */
import { beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { instantiateTemplate } from "../page-instantiate.service.js";

let world: TwoWorkspaceWorld;
let workspaceId: string;
let member: string;
/** The same person type with the built-in role Team Leader. */
let leader: string;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  workspaceId = world.a.workspace.id;
  member = world.a.member.id;
  const role = await prisma.workspaceRole.findUniqueOrThrow({
    where: { workspaceId_name: { workspaceId, name: BUILT_IN_ROLE_DEFAULTS.TEAM_LEADER.name } },
  });
  leader = await person("Leader", { roleId: role.id });
});

async function person(name: string, over: { roleId?: string; isActive?: boolean } = {}): Promise<string> {
  const key = `${name.toLowerCase()}-${workspaceId}`;
  const user = await prisma.user.create({ data: { clerkId: `c_${key}`, email: `${key}@example.test`, name } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role: "MEMBER", ...over } });
  return user.id;
}

/** Uses a template with these steps; gives what became of each of them. */
async function use(userId: string, steps: { type: string; config: object }[]) {
  const actions = steps.map((step, order) => ({ ...step, order }));
  const template = await prisma.pageTemplate.create({
    data: {
      workspaceId, name: "Kick-off", authorId: world.a.owner.id, currentVersion: 1,
      versions: { create: { version: 1, blocks: [], variables: [], actions, conditions: [] } },
    },
  });
  const result = await instantiateTemplate(prisma, template.id, userId, { variableValues: {} });
  if (!("data" in result)) throw new Error(result.message);
  expect(await prisma.page.count({ where: { id: result.data.page.id } }), "the page itself is made").toBe(1);
  return result.data.actions;
}
const refused = (type: string, error: string) => ({ type, status: "error", code: "FORBIDDEN", error });

describe("a step of a page template", () => {
  it("makes a project and a routine only for somebody who may create them", async () => {
    const steps = [
      { type: "create_project", config: { name: "Launch", sections: ["Now"], tasks: [{ title: "Call", section: "Now" }] } },
      { type: "create_routine", config: { name: "Stand-up" } },
      { type: "create_table", config: { name: "Guests" } },
    ];
    expect(await use(member, steps)).toMatchObject([
      refused("create_project", "Your role does not include creating projects."),
      refused("create_routine", "Your role does not include creating routines."),
      { type: "create_table", status: "ok" },
    ]);
    const made = async () => [await prisma.project.count({ where: { workspaceId } }), await prisma.routine.count({ where: { workspaceId } })];
    expect(await made()).toEqual([0, 0]);
    expect(await use(leader, steps)).toMatchObject([{ status: "ok" }, { status: "ok" }, { status: "ok" }]);
    expect(await made()).toEqual([1, 1]);
  });

  it("makes tasks only for somebody who may create them", async () => {
    const project = await prisma.project.create({ data: { workspaceId, name: "Garden", slug: `garden-${workspaceId}` } });
    const steps = [{ type: "create_tasks", config: { projectId: project.id, tasks: [{ title: "Dig" }] } }];
    const reader = await prisma.workspaceRole.create({
      data: { workspaceId, name: "Reader", capabilities: { ...BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities, create_tasks: false } },
    });
    expect(await use(await person("Rita", { roleId: reader.id }), steps)).toMatchObject([refused("create_tasks", "Your role does not include adding tasks.")]);
    expect(await prisma.task.count({ where: { workspaceId } })).toBe(0);
    expect(await use(member, steps)).toMatchObject([{ status: "ok" }]);
  });

  it("adds entries to a table of a space only for its contributors", async () => {
    const table = await prisma.baseTable.create({ data: { workspaceId, name: "Entries", createdById: world.a.owner.id } });
    const steps = [{ type: "create_records", config: { tableId: table.id, records: [{ values: {} }] } }];
    // A table without a space is open to every member.
    expect(await use(member, steps)).toMatchObject([{ status: "ok" }]);
    const space = await prisma.space.create({ data: { workspaceId, tableId: table.id, name: "Deck", slug: "deck", createdById: world.a.owner.id } });
    expect(await use(member, steps)).toMatchObject([refused("create_records", "You need the contributor role in this space to do this")]);
    expect(await prisma.baseRecord.count({ where: { tableId: table.id } })).toBe(1);
    await prisma.spaceRole.create({ data: { spaceId: space.id, subjectType: "user", subjectId: member, role: "contributor" } });
    expect(await use(member, steps)).toMatchObject([{ status: "ok" }]);
  });

  it("takes only active members into a routine, and says how many were left out", async () => {
    const gone = await person("Gone", { isActive: false });
    const [result] = await use(leader, [{ type: "create_routine", config: { name: "Stand-up", participantIds: [member, member, leader, gone, world.b.owner.id, "x"] } }]);
    expect(result).toMatchObject({ status: "ok", output: { leftOut: 3 } });
    const participants = await prisma.routineParticipant.findMany({ select: { userId: true, role: true }, orderBy: { role: "asc" } });
    expect(new Set(participants.map(({ userId, role }) => `${userId} ${role}`))).toEqual(new Set([`${member} MEMBER`, `${leader} OWNER`]));
  });

  it("adds only people of the company", async () => {
    const outside = world.b.owner.id;
    const colleague = (await prisma.user.create({ data: { clerkId: `c_col_${workspaceId}`, email: `col-${workspaceId}@example.test`, name: "Cole" } })).id;
    const { companyId } = world.a.workspace;
    const link = await prisma.companyMember.create({ data: { companyId, userId: colleague, role: "MEMBER", isActive: false } });
    const add = async (...userIds: string[]) => (await use(world.a.owner.id, [{ type: "add_members", config: { userIds } }]))[0];
    const joined = () => prisma.workspaceMember.count({ where: { workspaceId, userId: { in: [outside, colleague] } } });
    const error = "Some people are not in this company. Invite them instead.";
    expect(await add(colleague)).toMatchObject({ status: "error", error });
    await prisma.companyMember.update({ where: { id: link.id }, data: { isActive: true } });
    expect(await add(colleague, outside)).toMatchObject({ status: "error", error });
    expect(await joined()).toBe(0);
    expect(await add(colleague)).toMatchObject({ status: "ok", output: { addedCount: 1 } });
  });

  it("adds nobody to a personal workspace", async () => {
    await prisma.workspace.update({ where: { id: workspaceId }, data: { isPersonal: true } });
    const { companyId } = world.a.workspace;
    await prisma.companyMember.create({ data: { companyId, userId: world.b.owner.id, role: "MEMBER", isActive: true } });
    expect(await use(world.a.owner.id, [{ type: "add_members", config: { userIds: [world.b.owner.id] } }])).toMatchObject([
      { status: "error", error: "Cannot add members to personal workspace" },
    ]);
  });
});
