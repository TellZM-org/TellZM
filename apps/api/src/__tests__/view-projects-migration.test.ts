import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { prisma } from "./setup.js";

// The change of data in the migration of spec 086: nobody loses a project on the day of the release.

const FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/db/prisma/migrations/20261224100000_086_view_projects/migration.sql",
);
const statements = readFileSync(FILE, "utf8")
  .replace(/^--.*$/gm, "")
  .split(";")
  .map((part) => part.trim())
  .filter((part) => part.startsWith("UPDATE"));

async function runDataPart(): Promise<void> {
  for (const statement of statements) await prisma.$executeRawUnsafe(statement);
}

let workspaceId: string;
let userId: string;

async function person(name: string): Promise<string> {
  const user = await prisma.user.create({ data: { clerkId: `clerk_${name}`, email: `${name}@test.local`, name } });
  return user.id;
}

async function role(name: string, view: unknown, isBuiltIn: boolean): Promise<string> {
  const capabilities = { edit_projects: "own", ...(view === undefined ? {} : { view_projects: view }) };
  const row = await prisma.workspaceRole.create({
    data: { workspaceId, name, isBuiltIn, capabilities: capabilities as never },
  });
  return row.id;
}

async function viewOf(roleId: string): Promise<unknown> {
  const row = await prisma.workspaceRole.findUniqueOrThrow({ where: { id: roleId } });
  return (row.capabilities as Record<string, unknown>)["view_projects"];
}

beforeEach(async () => {
  const company = await prisma.company.create({ data: { name: "Co", slug: "co-086" } });
  const workspace = await prisma.workspace.create({ data: { name: "W", slug: "w-086", companyId: company.id } });
  workspaceId = workspace.id;
  userId = await person("owner");
  await prisma.workspaceMember.create({ data: { workspaceId, userId, role: "OWNER", isActive: true } });
});

it("finds the statements of the file", () => {
  expect(statements).toHaveLength(9);
});

describe("the setting of the roles", () => {
  it("opens the built-in Member with the old standard value, and roles without a value", async () => {
    const member = await role("Member", "team", true);
    const missing = await role("Reader", undefined, false);
    const empty = await role("Writer", null, false);
    await runDataPart();
    expect([await viewOf(member), await viewOf(missing), await viewOf(empty)]).toEqual(["workspace", "workspace", "workspace"]);
    // The other rights stay as they are.
    const row = await prisma.workspaceRole.findUniqueOrThrow({ where: { id: member } });
    expect((row.capabilities as Record<string, unknown>)["edit_projects"]).toBe("own");
  });

  it("finds the built-in Member under another name, and leaves the other standard roles", async () => {
    const renamed = await role("Staff", "team", true);
    const lead = await role("Team Leader", "team", true);
    await runDataPart();
    expect([await viewOf(renamed), await viewOf(lead)]).toEqual(["workspace", "team"]);
  });

  it("limits the built-in Guest of April 2026, which said workspace, and one without a value", async () => {
    for (const old of ["workspace", true, undefined]) {
      const guest = await role("Guest", old, true);
      await runDataPart();
      expect(await viewOf(guest), String(old)).toBe("own");
      await prisma.workspaceRole.delete({ where: { id: guest } });
    }
    const custom = await role("Guest", "workspace", false);
    await runDataPart();
    expect(await viewOf(custom)).toBe("workspace");
  });

  it("keeps what somebody chose", async () => {
    const own = await role("Member", "own", true);
    const custom = await role("Agents", "team", false);
    const nothing = await role("Outside", "none", false);
    const guest = await role("Guest", BUILT_IN_ROLE_DEFAULTS.GUEST.capabilities.view_projects, true);
    await runDataPart();
    expect([await viewOf(own), await viewOf(custom), await viewOf(nothing), await viewOf(guest)]).toEqual(["own", "team", "none", "own"]);
  });
});

it("says of the built-in roles what they do now, unless somebody wrote their own words", async () => {
  const words = async (name: string, description: string, isBuiltIn: boolean) => {
    const id = await role(name, "own", isBuiltIn);
    await prisma.workspaceRole.update({ where: { id }, data: { description } });
    return async () => (await prisma.workspaceRole.findUniqueOrThrow({ where: { id } })).description;
  };
  const oldMember = "Standard member. Can view assigned content and manage own work only.";
  const member = await words("Member", oldMember, true);
  const guest = await words("Guest", "Our clients", true);
  const custom = await words("Reader", oldMember, false);
  await runDataPart();
  expect([await member(), await guest(), await custom()]).toEqual([BUILT_IN_ROLE_DEFAULTS.MEMBER.description, "Our clients", oldMember]);
  await prisma.workspaceRole.updateMany({ where: { name: "Guest" }, data: { description: "View-only access to assigned content." } });
  await runDataPart();
  expect(await guest()).toBe(BUILT_IN_ROLE_DEFAULTS.GUEST.description);
});

it("makes the holders of the built-in role Guest guests, and nobody else", async () => {
  const guestRole = await role("Guest", "own", true);
  const custom = await role("Guest helpers", "own", false);
  const [client, helper, ownerToo] = [await person("client"), await person("helper"), await person("second")];
  await prisma.workspaceMember.createMany({
    data: [
      { workspaceId, userId: client, role: "MEMBER", roleId: guestRole },
      { workspaceId, userId: helper, role: "MEMBER", roleId: custom },
      { workspaceId, userId: ownerToo, role: "OWNER", roleId: guestRole },
    ],
  });
  await runDataPart();
  const rows = await prisma.workspaceMember.findMany({ where: { workspaceId }, select: { userId: true, role: true } });
  const byId = Object.fromEntries(rows.map((row) => [row.userId, row.role]));
  expect([byId[client], byId[helper], byId[ownerToo], byId[userId]]).toEqual(["GUEST", "MEMBER", "OWNER", "OWNER"]);
});

it("gives event subscriptions without a creator to the owner, and leaves the others", async () => {
  const maker = await person("maker");
  const base = { workspaceId, secret: "s", events: [] as string[], isInbound: false };
  const old = await prisma.webhookEndpoint.create({ data: { ...base, name: "old", subscriptionEventType: "task.created" } });
  const made = await prisma.webhookEndpoint.create({ data: { ...base, name: "made", subscriptionEventType: "task.created", createdById: maker } });
  const inbound = await prisma.webhookEndpoint.create({ data: { ...base, name: "in", isInbound: true } });
  await runDataPart();
  const of = async (id: string) => (await prisma.webhookEndpoint.findUniqueOrThrow({ where: { id } })).createdById;
  expect([await of(old.id), await of(made.id), await of(inbound.id)]).toEqual([userId, maker, null]);
});

it("notes what old notifications are about", async () => {
  const project = await prisma.project.create({ data: { workspaceId, name: "P", slug: "p-086" } });
  const task = await prisma.task.create({ data: { workspaceId, projectId: project.id, title: "T", status: "todo", creatorId: userId } });
  const note = (data: object | undefined) =>
    prisma.notification.create({ data: { userId, type: "x", title: "t", ...(data === undefined ? {} : { data }) } });
  const rows = [await note({ taskId: task.id }), await note({ projectId: project.id }), await note({ taskId: "gone" }), await note(undefined)];
  await runDataPart();
  const read = await Promise.all(rows.map((row) => prisma.notification.findUniqueOrThrow({ where: { id: row.id } })));
  expect(read.map((row) => [row.workspaceId, row.projectId, row.taskId])).toEqual([
    [workspaceId, project.id, task.id],
    [workspaceId, project.id, null],
    [null, null, null],
    [null, null, null],
  ]);
});

it("changes nothing when it runs again", async () => {
  await role("Member", "team", true);
  await role("Agents", "team", false);
  await runDataPart();
  const before = await prisma.workspaceRole.findMany({ orderBy: { id: "asc" }, select: { id: true, capabilities: true } });
  await runDataPart();
  expect(await prisma.workspaceRole.findMany({ orderBy: { id: "asc" }, select: { id: true, capabilities: true } })).toEqual(before);
});
