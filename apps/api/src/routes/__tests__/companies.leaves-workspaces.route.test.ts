/**
 * Spec 088: whoever leaves a company, or is removed from it, leaves its workspaces too. The request answers 409 with the list
 * of them and changes nothing until it is sent again with the number of that list.
 */
import { HAS_CLOUD_TREE } from "../../__tests__/edition-presence.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import type { LeavesWorkspaces } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { createWorkspace } from "../../services/workspace.service.js";
import companiesRoute from "../companies.route.js";
import { buildAuthzApp, setActingAuthKind, setActingUser, teardownAuthzHarness, type UserRow } from "./authz-harness.js";

let app: FastifyInstance;
let n = Date.now();
let boss: UserRow;
let admin: UserRow;
let dora: UserRow;
let companyId: string;
let design: string;
let sales: string;

const person = (name: string) =>
  prisma.user.create({ data: { clerkId: `lw_${(n += 1)}`, email: `lw-${n}@example.test`, name } });
const workspace = async (name: string, owner: UserRow) => {
  const result = await createWorkspace(prisma, owner.id, { name, slug: `lw-${(n += 1)}`, companyId } as never);
  if (!("data" in result)) throw new Error(JSON.stringify(result));
  return result.data.id;
};
const joins = (workspaceId: string, user: UserRow, data: { role?: "OWNER" | "MEMBER"; inviteTokenHash?: string; isActive?: boolean } = {}) =>
  prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role: "MEMBER", ...data } });
const membership = (workspaceId: string, user: UserRow) =>
  prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId, userId: user.id } } });
const inCompany = async (user: UserRow) =>
  (await prisma.companyMember.findUniqueOrThrow({ where: { companyId_userId: { companyId, userId: user.id } } })).isActive;

beforeAll(async () => {
  app = await buildAuthzApp([companiesRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  setActingAuthKind("clerk");
  [boss, admin, dora] = [await person("Boss"), await person("Admin"), await person("Dora")];
  const company = await prisma.company.create({
    data: {
      name: "Leaving Co", slug: `lw-${(n += 1)}`, effectivePlanKey: "ENTERPRISE",
      members: { create: [{ userId: boss.id, role: "OWNER" }, { userId: admin.id, role: "ADMIN" }, { userId: dora.id, role: "MEMBER" }] },
    },
  });
  companyId = company.id;
  design = await workspace("Design", boss);
  sales = await workspace("Sales", boss);
  await joins(design, dora);
  await joins(sales, dora, { isActive: false, inviteTokenHash: `hash-${(n += 1)}` });
  setActingUser(boss);
});

const remove = (user: UserRow, confirm?: string) =>
  app.inject({ method: "DELETE", url: `/companies/${companyId}/members/${user.id}${confirm ? `?confirmWorkspaces=${confirm}` : ""}` });
const switchOff = (user: UserRow, confirm?: string) =>
  app.inject({ method: "PATCH", url: `/companies/${companyId}/members/${user.id}`, payload: { isActive: false, ...(confirm ? { confirmWorkspaces: confirm } : {}) } });
const leave = (_: UserRow, confirm?: string) =>
  app.inject({ method: "POST", url: `/companies/${companyId}/leave`, ...(confirm ? { payload: { confirmWorkspaces: confirm } } : {}) });
type Failure = { error: { code: string; message: string; details?: LeavesWorkspaces } };

describe("leaving a company", () => {
  // An installation of one's own has one company: who leaves it ends the account (company-member.own-installation.test.ts).
  it.skipIf(!HAS_CLOUD_TREE).each([
    ["removed", remove, () => boss, "member_deactivated"],
    ["switched off", switchOff, () => admin, "member_deactivated"],
    ["leaves", leave, () => dora, "member_left"],
  ] as const)("%s: shows the workspaces first, then ends them", async (_what, send, actor, audit) => {
    setActingUser(actor());
    for (const confirm of [undefined, "another-list"]) {
      const asked = await send(dora, confirm);
      expect(asked.statusCode, asked.body).toBe(409);
      const { code, details } = asked.json<Failure>().error;
      expect(code).toBe("LEAVES_WORKSPACES");
      expect(details!.workspaces).toEqual([{ id: design, name: "Design" }, { id: sales, name: "Sales" }]);
      expect(await inCompany(dora)).toBe(true);
      expect(await membership(design, dora)).toMatchObject({ isActive: true });
      expect(await membership(sales, dora)).not.toBeNull();
    }
    const { fingerprint } = (await send(dora)).json<Failure>().error.details!;
    const done = await send(dora, fingerprint);
    expect(done.statusCode, done.body).toBe(200);
    expect(await inCompany(dora)).toBe(false);
    expect(await membership(design, dora)).toMatchObject({ isActive: false, deactivatedAt: expect.any(Date) });
    expect(await membership(sales, dora)).toBeNull();
    const audits = await prisma.permissionAuditLog.findMany({ where: { workspaceId: { in: [design, sales] }, roleAction: { in: [audit, "invite_withdrawn"] } } });
    expect(audits.map(({ workspaceId, roleAction }) => [workspaceId, roleAction]).sort()).toEqual([[design, audit], [sales, "invite_withdrawn"]].sort());
  });

  it("a list that changed since is shown again", async () => {
    const { fingerprint } = (await remove(dora)).json<Failure>().error.details!;
    await joins(await workspace("Third", boss), dora);
    const again = await remove(dora, fingerprint);
    expect(again.statusCode).toBe(409);
    expect(again.json<Failure>().error.details!.workspaces).toHaveLength(3);
    expect(await inCompany(dora)).toBe(true);
  });

  it.skipIf(!HAS_CLOUD_TREE)("the only owner of a workspace stays until somebody else owns it", async () => {
    const own = await workspace("Own", dora);
    setActingUser(admin);
    const refused = await remove(dora);
    expect(refused.statusCode).toBe(409);
    expect(refused.json<Failure>().error).toMatchObject({
      code: "LAST_OWNER", message: "Dora is the only owner of Own. Transfer the ownership first.", details: { workspaces: [{ id: own, name: "Own" }] },
    });
    expect(await inCompany(dora)).toBe(true);
    setActingUser(dora);
    expect((await leave(dora)).json<Failure>().error.message).toBe("You are the only owner of Own. Transfer the ownership first.");
  });

  it("the owner of the company takes over what the person owns alone, after the list said so", async () => {
    const own = await workspace("Own", dora);
    const { code, details } = (await remove(dora)).json<Failure>().error;
    expect(code).toBe("LEAVES_WORKSPACES");
    expect(details!.workspaces).toEqual([{ id: design, name: "Design" }, { id: own, name: "Own", becomesYours: true }, { id: sales, name: "Sales" }]);
    const done = await remove(dora, details!.fingerprint);
    expect(done.statusCode, done.body).toBe(200);
    expect(await membership(own, boss)).toMatchObject({ role: "OWNER", isActive: true });
    expect(await membership(own, dora)).toMatchObject({ role: "ADMIN", isActive: false });
    const roles = await prisma.workspaceRole.findMany({ where: { workspaceId: own, isBuiltIn: true }, select: { id: true, name: true } });
    expect((await membership(own, boss))?.roleId).toBe(roles.find(({ name }) => name === "Owner")?.id);
    expect(await prisma.permissionAuditLog.count({ where: { workspaceId: own, roleAction: "ownership_transferred", actorId: boss.id } })).toBe(1);
  });

  it("a list seen before the workspace had no other owner does not take it over", async () => {
    const own = await workspace("Own", dora);
    await joins(own, admin, { role: "OWNER" });
    const { fingerprint } = (await remove(dora)).json<Failure>().error.details!;
    await prisma.workspaceMember.delete({ where: { workspaceId_userId: { workspaceId: own, userId: admin.id } } });
    expect((await remove(dora, fingerprint)).statusCode).toBe(409);
    expect(await membership(own, boss)).toBeNull();
  });

  it("an owner of a shared workspace is removed only by the owner of the company", async () => {
    await prisma.workspaceMember.update({ where: { workspaceId_userId: { workspaceId: design, userId: dora.id } }, data: { role: "OWNER" } });
    setActingUser(admin);
    expect((await remove(dora)).statusCode).toBe(403);
    setActingUser(boss);
    expect((await remove(dora)).json<Failure>().error.code).toBe("LEAVES_WORKSPACES");
  });

  it.skipIf(!HAS_CLOUD_TREE)("personal, deleted and other companies' workspaces do not count, and without any nothing is asked", async () => {
    const other = await prisma.company.create({ data: { name: "Other", slug: `lw-${(n += 1)}` } });
    await prisma.workspace.update({ where: { id: design }, data: { companyId: other.id } });
    await prisma.workspace.update({ where: { id: sales }, data: { deletedAt: new Date() } });
    const personal = await workspace("Mine", dora);
    await prisma.workspace.update({ where: { id: personal }, data: { isPersonal: true } });
    const done = await remove(dora);
    expect(done.statusCode, done.body).toBe(200);
    expect(await membership(design, dora)).toMatchObject({ isActive: true });
    expect(await membership(personal, dora)).toMatchObject({ isActive: true });
  });
});
