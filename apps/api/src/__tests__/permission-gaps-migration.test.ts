import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { beforeEach, describe, expect, it } from "vitest";
import { BUILT_IN_ROLE_DEFAULTS, CreateRoleSchema } from "@axon/shared-types";
import { prisma } from "./setup.js";

// The change of data in the migration of spec 088: nobody loses anything on the day the rights start to count.

const FILE = resolve(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../packages/db/prisma/migrations/20261230100000_088_permission_gaps/migration.sql",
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
let n = 0;

async function role(name: string, capabilities: object, isBuiltIn = false): Promise<string> {
  return (await prisma.workspaceRole.create({ data: { workspaceId, name, isBuiltIn, capabilities } })).id;
}
async function rightsOf(roleId: string): Promise<Record<string, unknown>> {
  return (await prisma.workspaceRole.findUniqueOrThrow({ where: { id: roleId } })).capabilities as Record<string, unknown>;
}
async function member(type: "OWNER" | "ADMIN" | "MEMBER" | "GUEST", roleId: string | null) {
  const key = `m${(n += 1)}`;
  const user = await prisma.user.create({ data: { clerkId: key, email: `${key}@test.local`, name: key } });
  const { id } = await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role: type, roleId, isActive: true } });
  return async () => {
    const row = await prisma.workspaceMember.findUniqueOrThrow({ where: { id }, include: { workspaceRole: true } });
    return [row.role, row.workspaceRole?.name ?? null];
  };
}

beforeEach(async () => {
  const company = await prisma.company.create({ data: { name: "Co", slug: "co-088" } });
  workspaceId = (await prisma.workspace.create({ data: { name: "W", slug: "w-088", companyId: company.id } })).id;
});

it("finds the statements of the file", () => {
  expect(statements).toHaveLength(12);
});

const EVERYTHING = { create_tasks: true, edit_tasks: "workspace", edit_projects: "workspace", manage_sections: "workspace" };

describe("the rights of the roles", () => {
  it("raises what every member could do, in built-in and custom roles", async () => {
    const before = { create_tasks: false, edit_tasks: "own", delete_tasks: "none", edit_projects: "own", delete_projects: "own", manage_sections: "none", view_projects: "own" };
    const member = await role("Member", before, true);
    const custom = await role("Reader", {});
    await runDataPart();
    // What was asked already stays: "View Projects" (086), and deleting projects, which only admins could.
    expect(await rightsOf(member)).toEqual({ ...before, ...EVERYTHING, delete_tasks: "own" });
    expect(await rightsOf(custom)).toEqual({ ...EVERYTHING, delete_tasks: "own" });
  });

  it("leaves Guest alone, and a wider right to delete", async () => {
    const guest = await role("Guest", { edit_tasks: "none", submit_forms: "own" }, true);
    const leader = await role("Team Leader", { delete_tasks: "team" }, true);
    await runDataPart();
    expect(await rightsOf(guest)).toEqual({ edit_tasks: "none", submit_forms: "own" });
    expect((await rightsOf(leader))["delete_tasks"]).toBe("team");
  });

  it("lets an admin delete every task and project, as before", async () => {
    const admin = await role("Admin", { delete_tasks: "own", delete_projects: "none" }, true);
    const custom = await role("Admin of Berlin", { delete_projects: "own" });
    await runDataPart();
    expect(await rightsOf(admin)).toMatchObject({ delete_tasks: "workspace", delete_projects: "workspace" });
    expect(await rightsOf(custom)).toMatchObject({ delete_tasks: "own", delete_projects: "own" });
  });

  it("makes 'own' and 'team' of forms and processes the workspace, and leaves none", async () => {
    const some = await role("Some", { submit_forms: "team", trigger_processes: "own" });
    const none = await role("None", { submit_forms: "none", trigger_processes: "none" });
    await runDataPart();
    expect(await rightsOf(some)).toMatchObject({ submit_forms: "workspace", trigger_processes: "workspace" });
    expect(await rightsOf(none)).toMatchObject({ submit_forms: "none", trigger_processes: "none" });
  });

  it("gives every built-in role the values that new workspaces get", async () => {
    const old = {
      SUPERVISOR: { manage_processes: "team" },
      TEAM_LEADER: { edit_tasks: "team", edit_projects: "team", manage_sections: "team", submit_forms: "team", trigger_processes: "team" },
      MEMBER: { edit_tasks: "own", edit_projects: "own", manage_sections: "none", submit_forms: "team", trigger_processes: "team" },
    };
    for (const key of ["SUPERVISOR", "TEAM_LEADER", "MEMBER"] as const) {
      const { name, capabilities } = BUILT_IN_ROLE_DEFAULTS[key];
      const stored = await role(name, { ...capabilities, ...old[key], manage_billing: false, manage_companies: true, manage_assignments: true }, true);
      await runDataPart();
      expect(await rightsOf(stored), name).toEqual(capabilities);
    }
  });

  it("takes out three rights that nothing asks, and a tab from before can still save a role", async () => {
    const custom = await role("Office", { manage_billing: true, manage_companies: true, manage_assignments: true, manage_teams: true });
    await runDataPart();
    expect(Object.keys(await rightsOf(custom)).filter((name) => name.startsWith("manage_")).sort()).toEqual(["manage_sections", "manage_teams"]);
    expect(CreateRoleSchema.parse({ name: "X", capabilities: { manage_billing: true, manage_teams: true } }).capabilities).toEqual({ manage_teams: true });
  });
});

describe("type and role", () => {
  it("belong together afterwards", async () => {
    const ids = {
      Owner: await role("Owner", {}, true), Admin: await role("Admin", {}, true), Member: await role("Member", {}, true), Guest: await role("Guest", {}, true),
      Office: await role("Office", {}),
    };
    const cases = [
      [await member("OWNER", null), ["OWNER", "Owner"]],
      [await member("ADMIN", null), ["ADMIN", "Admin"]],
      [await member("MEMBER", null), ["MEMBER", "Member"]],
      [await member("GUEST", null), ["GUEST", "Guest"]],
      [await member("ADMIN", ids.Admin), ["ADMIN", "Admin"]],
      [await member("ADMIN", ids.Owner), ["ADMIN", "Admin"]],
      [await member("ADMIN", ids.Office), ["MEMBER", "Office"]],
      [await member("ADMIN", ids.Guest), ["GUEST", "Guest"]],
      [await member("MEMBER", ids.Admin), ["ADMIN", "Admin"]],
      [await member("OWNER", ids.Office), ["OWNER", "Office"]],
      [await member("GUEST", ids.Member), ["GUEST", "Member"]],
    ] as const;
    await runDataPart();
    for (const [now, expected] of cases) expect(await now()).toEqual(expected);
  });

  it("somebody who gave the workspace away has no role record when it has no role Admin", async () => {
    const before = await member("ADMIN", await role("Owner", {}, true));
    await runDataPart();
    expect(await before()).toEqual(["ADMIN", null]);
  });
});
