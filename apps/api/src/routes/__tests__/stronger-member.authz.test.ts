/** Spec 088, story 1: what an admin does with one member needs the rights of that member, and an owner answers only to an owner. */
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import workspacesRoute from "../workspaces.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";

let app: FastifyInstance;
let workspaceId: string;
let roles: Record<"OWNER" | "ADMIN" | "SUPERVISOR", string>;
let n = 0;

beforeAll(async () => {
  app = await buildAuthzApp([workspacesRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  n += 1;
  const company = await prisma.company.create({ data: { name: "Co", slug: `stronger-${n}` } });
  workspaceId = (await prisma.workspace.create({ data: { name: "W", slug: `stronger-w-${n}`, companyId: company.id } })).id;
  const role = async (key: "OWNER" | "ADMIN" | "SUPERVISOR") => {
    const { name, capabilities } = BUILT_IN_ROLE_DEFAULTS[key];
    return (await prisma.workspaceRole.create({ data: { workspaceId, name, isBuiltIn: true, capabilities } })).id;
  };
  roles = { OWNER: await role("OWNER"), ADMIN: await role("ADMIN"), SUPERVISOR: await role("SUPERVISOR") };
});

async function person(type: "OWNER" | "ADMIN", role: keyof typeof roles, over: { isActive?: boolean; inviteTokenHash?: string } = {}) {
  n += 1;
  const user = await prisma.user.create({ data: { clerkId: `c_stronger_${n}`, email: `stronger-${n}@example.test`, name: "P" } });
  const member = await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role: type, roleId: roles[role], ...over } });
  return { id: user.id, memberId: member.id };
}
const actions = (memberId: string) =>
  ([["POST", "/deactivate"], ["POST", "/reactivate"], ["POST", "/resend-invite"], ["DELETE", "/invite"], ["DELETE", ""]] as const).map(([method, end]) => ({
    method, url: `/workspaces/${workspaceId}/members/${memberId}${end}`,
  }));

it("an admin does nothing with an owner, and one with a limited role nothing with an admin", async () => {
  const [owner, second, admin, limited] = [
    await person("OWNER", "OWNER"), await person("OWNER", "OWNER", { inviteTokenHash: `h${n}` }), await person("ADMIN", "ADMIN"), await person("ADMIN", "SUPERVISOR"),
  ];
  for (const [actor, target] of [[admin, owner], [admin, second], [limited, admin], [limited, owner]] as const) {
    setActingUser({ id: actor.id });
    const before = await prisma.workspaceMember.findUniqueOrThrow({ where: { id: target.memberId } });
    for (const { method, url } of actions(target.memberId)) {
      const res = await app.inject({ method, url, ...(method === "POST" ? { payload: {} } : {}) });
      expect(res.statusCode, `${method} ${url}: ${res.body}`).toBe(403);
      expect(res.json()).toMatchObject({ error: { code: "FORBIDDEN" } });
    }
    expect(await prisma.workspaceMember.findUniqueOrThrow({ where: { id: target.memberId } })).toEqual(before);
  }
  setActingUser({ id: admin.id });
  expect((await app.inject({ method: "DELETE", url: `/workspaces/${workspaceId}/members/${limited.memberId}` })).statusCode).toBe(204);
});

it("an owner who left or has not accepted yet does not count as another owner", async () => {
  const [owner, gone] = [await person("OWNER", "OWNER"), await person("OWNER", "OWNER", { isActive: false })];
  const other = await person("OWNER", "OWNER", { inviteTokenHash: `h${n}` });
  setActingUser({ id: other.id });
  const remove = (memberId: string) => app.inject({ method: "DELETE", url: `/workspaces/${workspaceId}/members/${memberId}` });
  // Only the invited one acts here, and does not count as the owner who stays.
  const refused = await remove(owner.memberId);
  expect(refused.json(), refused.body).toMatchObject({ error: { code: "LAST_OWNER" } });
  await prisma.workspaceMember.update({ where: { id: other.memberId }, data: { inviteTokenHash: null } });
  expect((await remove(owner.memberId)).statusCode).toBe(204);
  expect((await remove(gone.memberId)).statusCode).toBe(204);
});
