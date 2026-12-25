/**
 * Spec 086 T056: a self-hosted upgrade stops before the migration when people would lose projects. The databases here
 * have the structure of the release before: without the columns of the migration, so a query that names one fails.
 */
import { randomBytes } from "node:crypto";
import { PrismaClient, type Prisma } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { migrateCommand } from "../../cli/commands/migrate.js";
import { checkInstallation, listShippedMigrationNames, migrateInstallation } from "../migrate-installation.service.js";
import { listOpenProjects } from "../project-access-lists.service.js";

const STEP = "20261224100000_086_view_projects";
const base = process.env["DATABASE_URL"];
if (!base) throw new Error("DATABASE_URL must be set by global-setup");

function urlOf(name: string): string {
  const url = new URL(base!);
  url.pathname = `/${name}`;
  return url.toString();
}
const clientOf = (name: string) => new PrismaClient({ datasources: { db: { url: urlOf(name) } } });

const admin = clientOf("postgres");
const names: string[] = [];
async function database(template?: string): Promise<string> {
  const name = `axon_limits_test_${randomBytes(4).toString("hex")}`;
  names.push(name);
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"${template ? ` TEMPLATE "${template}"` : ""}`);
  return name;
}

let empty: string;
beforeAll(async () => {
  empty = await database();
  expect(await migrateInstallation({ databaseUrl: urlOf(empty) })).toMatchObject({ ok: true });
}, 120_000);
afterEach(() => void vi.unstubAllEnvs());
afterAll(async () => {
  for (const name of names) await admin.$executeRawUnsafe(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`);
  await admin.$disconnect();
}, 120_000);

type Seed = Awaited<ReturnType<typeof workspaceIn>>;

async function workspaceIn(db: PrismaClient, name: string, over: { deletedAt?: Date } = {}) {
  const key = randomBytes(4).toString("hex");
  const company = await db.company.create({ data: { name, slug: `co-${key}` } });
  const { id: workspaceId } = await db.workspace.create({
    data: { name, slug: `w-${key}`, companyId: company.id, ...over },
  });
  const role = async (roleName: string, capabilities: Prisma.InputJsonObject, isBuiltIn = false) =>
    (await db.workspaceRole.create({ data: { workspaceId, name: roleName, capabilities, isBuiltIn } })).id;
  const roles = {
    member: await role(BUILT_IN_ROLE_DEFAULTS.MEMBER.name, { view_projects: "team" }, true),
    guest: await role(BUILT_IN_ROLE_DEFAULTS.GUEST.name, { view_projects: "own" }, true),
    admin: await role(BUILT_IN_ROLE_DEFAULTS.ADMIN.name, { view_projects: "workspace" }, true),
  };
  const person = async (who: string, roleId: string | null, type: "OWNER" | "ADMIN" | "MEMBER" | "GUEST" = "MEMBER") => {
    const user = await db.user.create({ data: { clerkId: `c-${who}-${key}`, email: `${who.toLowerCase()}-${key}@test.local`, name: who } });
    await db.workspaceMember.create({ data: { workspaceId, userId: user.id, role: type, roleId } });
    return user.id;
  };
  const project = async (memberIds: string[] = []) =>
    (
      await db.project.create({
        data: {
          workspaceId,
          name: "ZZPROJECT",
          slug: randomBytes(6).toString("hex"),
          members: { create: memberIds.map((userId) => ({ userId, role: "MEMBER" as const })) },
        },
      })
    ).id;
  await person("Olaf", roles.admin, "OWNER");
  return { workspaceId, key, role, roles, person, project };
}

/** A database of the release before, filled by `fill`. */
async function oldDatabase(fill: (db: PrismaClient) => Promise<void>): Promise<string> {
  const name = await database(empty);
  const db = clientOf(name);
  await fill(db);
  await db.$executeRaw`ALTER TABLE "WorkspaceMember" DROP COLUMN "inviteProjectIds"`;
  await db.$executeRaw`ALTER TABLE "Notification" DROP COLUMN "projectId", DROP COLUMN "taskId", DROP COLUMN "workspaceId"`;
  await db.$executeRaw`DROP INDEX "ProjectMember_userId_idx", "Task_parentTaskId_idx", "TeamMember_userId_idx"`;
  await db.$executeRaw`DELETE FROM "_prisma_migrations" WHERE migration_name = ${STEP}`;
  await db.$disconnect();
  return name;
}

async function isUntouched(name: string): Promise<boolean> {
  const db = clientOf(name);
  const steps = await db.$queryRaw<{ n: bigint }[]>`SELECT count(*) AS n FROM "_prisma_migrations" WHERE migration_name = ${STEP}`;
  const columns = await db.$queryRaw<{ n: bigint }[]>`
    SELECT count(*) AS n FROM information_schema.columns WHERE table_name = 'WorkspaceMember' AND column_name = 'inviteProjectIds'`;
  await db.$disconnect();
  return Number(steps[0]!.n) === 0 && Number(columns[0]!.n) === 0;
}

/** Everybody the upgrade can touch: a guest, limited custom roles, and people who only look limited. */
async function mixed(db: PrismaClient): Promise<void> {
  const marketing: Seed = await workspaceIn(db, "Marketing");
  const gina = await marketing.person("Gina", marketing.roles.guest);
  await marketing.person("Mona", marketing.roles.member); // built-in Member with the old standard value: becomes "workspace"
  await marketing.person("Rolf", null); // no role record: the built-in role Member
  await marketing.person("Vera", await marketing.role("Old role", {})); // no value: becomes "workspace"
  const custom = await marketing.role("Freelancer", { view_projects: "own" });
  const carl = await marketing.person("Carl", custom);
  const everywhere = await marketing.person("Eva", custom); // in every project: loses nothing
  await marketing.person("Nils", await marketing.role("Nothing", { view_projects: "none" }));
  await marketing.person("Tarek", await marketing.role("Team only", { view_projects: "team" })); // not the built-in role: "team" was chosen
  await marketing.project([gina, everywhere]);
  await marketing.project([carl, everywhere]);
  await marketing.project([everywhere]);

  const april = await workspaceIn(db, "Since April");
  const setView = (id: string, view: string, name: string) =>
    db.workspaceRole.update({ where: { id }, data: { name, capabilities: { view_projects: view } } });
  await setView(april.roles.guest, "workspace", BUILT_IN_ROLE_DEFAULTS.GUEST.name); // the first version of the role
  await setView(april.roles.member, "team", "Staff"); // the built-in Member, renamed: becomes "workspace"
  await april.person("Gerd", april.roles.guest);
  await april.person("Rita", april.roles.member);
  await april.project();

  const none = await workspaceIn(db, "Without projects");
  await none.person("Paul", none.roles.guest);
  const deleted = await workspaceIn(db, "Deleted", { deletedAt: new Date() });
  await deleted.person("Dora", deleted.roles.guest);
  await deleted.project();
}

const LIST = /Carl \(carl-\w+@test\.local\), role Freelancer: keeps 1 of 3 projects/;
const affected = (text: string): string[] => [...text.matchAll(/^ {4}(\w+) \(/gm)].map((match) => match[1]!).sort();

describe("an upgrade that would close projects", () => {
  it("stops with the names and numbers, and changes nothing", async () => {
    const name = await oldDatabase(mixed);
    const result = await migrateInstallation({ databaseUrl: urlOf(name) });
    expect(result).toMatchObject({ ok: false, applied: 0 });
    expect(affected(result.message)).toEqual(["Carl", "Gerd", "Gina", "Nils", "Tarek"]);
    expect(result.message).toMatch(LIST);
    expect(result.message).toMatch(/Workspace "Marketing"/);
    expect(result.message).toMatch(/PROJECT_LIMITS_CONFIRMED=true/);
    expect(result.message).not.toMatch(/ZZPROJECT/);
    expect(await isUntouched(name)).toBe(true);
  }, 60_000);

  it("goes on when it is confirmed, and closes exactly what the list said", async () => {
    const name = await oldDatabase(mixed);
    const said: string[] = [];
    const result = await migrateInstallation({
      databaseUrl: urlOf(name),
      projectLimitsConfirmed: true,
      say: (line) => said.push(line),
    });
    expect(result).toMatchObject({ ok: true, applied: 1 });
    const announced = affected(said.join("\n"));
    expect(announced).toHaveLength(5);

    const db = clientOf(name);
    const [before, after] = [await listOpenProjects(db, { asToday: true }), await listOpenProjects(db, { asToday: false })];
    const lost = after.filter((row, index) => row.projectIds.length < before[index]!.projectIds.length);
    const users = await db.user.findMany({ where: { id: { in: lost.map((row) => row.userId) } }, select: { name: true } });
    expect(users.map((user) => user.name).sort()).toEqual(announced);
    await db.$disconnect();
  }, 60_000);

  it("--check only prints the list", async () => {
    const name = await oldDatabase(mixed);
    vi.stubEnv("DATABASE_URL", urlOf(name));
    const result = await migrateCommand.run(admin, ["--check"]);
    expect(result.exitCode).toBe(0);
    expect(affected(result.stdout!)).toEqual(["Carl", "Gerd", "Gina", "Nils", "Tarek"]);
    expect(await isUntouched(name)).toBe(true);
  }, 60_000);

  it("the command takes the confirmation from the settings, and only the word true", async () => {
    const name = await oldDatabase(mixed);
    vi.stubEnv("DATABASE_URL", urlOf(name));
    for (const value of ["", "false", "1"]) {
      vi.stubEnv("PROJECT_LIMITS_CONFIRMED", value);
      expect(await migrateCommand.run(admin, []), value).toMatchObject({ exitCode: 1 });
    }
    expect(await isUntouched(name)).toBe(true);
    vi.stubEnv("PROJECT_LIMITS_CONFIRMED", "true");
    expect(await migrateCommand.run(admin, [])).toMatchObject({ exitCode: 0 });
  }, 60_000);

  it("a name cannot break up the lines of the log", async () => {
    const name = await oldDatabase(async (db) => {
      const seed = await workspaceIn(db, "One\nTwo");
      await seed.project();
      await seed.person("Gina\n\u001b[2JThe database is ready", seed.roles.guest);
    });
    const { message } = await checkInstallation(urlOf(name));
    expect(message).toMatch(/Workspace "One Two"/);
    expect(message).toMatch(/^ {4}Gina \[2JThe database is ready \(/m);
  }, 60_000);
});

describe("an upgrade that closes nothing", () => {
  it("does not stop when nobody is limited", async () => {
    const name = await oldDatabase(async (db) => {
      const seed = await workspaceIn(db, "Open");
      await seed.person("Mona", seed.roles.member);
      await seed.person("Rolf", null);
      await seed.project();
    });
    expect(await checkInstallation(urlOf(name))).toMatchObject({ ok: true, message: expect.stringMatching(/Nobody will lose/) });
    const said: string[] = [];
    const result = await migrateInstallation({ databaseUrl: urlOf(name), say: (line) => said.push(line) });
    expect(result).toMatchObject({ ok: true, applied: 1 });
    expect(said).toEqual([]);
  }, 60_000);

  it("does not stop an installation that has the limits already", async () => {
    const name = await database(empty);
    const db = clientOf(name);
    const seed = await workspaceIn(db, "Marketing");
    await seed.person("Gina", seed.roles.guest);
    await seed.project();
    await db.$disconnect();
    expect(await checkInstallation(urlOf(name))).toMatchObject({ ok: true, message: expect.stringMatching(/does not change/) });
    expect(await migrateInstallation({ databaseUrl: urlOf(name) })).toMatchObject({ ok: true, applied: 0 });
  }, 60_000);

  it("--check of an empty database, and an unknown option", async () => {
    const name = await database();
    expect(await checkInstallation(urlOf(name))).toMatchObject({ ok: true });
    expect(await migrateCommand.run(admin, ["--chek"])).toMatchObject({ exitCode: 2, stderr: expect.stringMatching(/--chek/) });
  }, 60_000);

  it("the name of the step is that of the migration", () => {
    expect(listShippedMigrationNames()).toContain(STEP);
  });
});
