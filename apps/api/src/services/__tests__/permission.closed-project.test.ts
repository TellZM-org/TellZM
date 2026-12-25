/** Spec 086, T023: an admin who does not see every project reads no names in the grants and opens to others only what they can open. */
import { beforeEach, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import * as permissions from "../permission.service.js";

let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
  await prisma.workspaceMember.updateMany({ where: { userId: w.lena.id }, data: { role: "ADMIN" } });
});

function dataOf<T>(result: { data: T } | { error: string; data?: undefined }): T {
  if (result.data === undefined) throw new Error("refused");
  return result.data;
}
const give = (by: { id: string }, resourceId: string | null) =>
  permissions.grantPermission(prisma, w.workspaceId, by.id, { subjectType: "USER", subjectId: w.tarek.id, resourceType: "PROJECT", resourceId, level: "VIEW" });

it("the list, the audit and the effective rights keep closed projects without name and id", async () => {
  for (const things of [w.a, w.b]) dataOf(await give(w.olaf, things.projectId));

  const list = dataOf(await permissions.listPermissions(prisma, w.workspaceId, w.lena.id));
  expect(list).toHaveLength(5);
  expect(list.filter((entry) => entry.resource.name === "ZZOPEN").map((entry) => entry.resourceId)).toEqual([w.a.projectId, w.a.projectId]);
  const closed = { resourceId: null, resource: { id: null, name: null }, closed: true };
  expect(list.filter((entry) => entry.resource.name !== "ZZOPEN")).toEqual([1, 2, 3].map(() => expect.objectContaining(closed)));

  const audit = dataOf(await permissions.listAuditLog(prisma, w.workspaceId, w.lena.id));
  expect(audit.items.map((entry) => [entry.resourceId, entry.closed]).sort()).toEqual([[null, true], [w.a.projectId, undefined]].sort());
  expect(audit.meta.total).toBe(2);

  const rights = dataOf(await permissions.getEffectivePermissions(prisma, w.workspaceId, w.tarek.id, w.lena.id));
  expect(Object.keys(rights.permissions["PROJECT"] ?? {}).sort()).toEqual(["_default", w.a.projectId].sort());
  expect(JSON.stringify([list, audit, rights])).not.toMatch(new RegExp(["ZZBUDGET", "ZZCLOSED", w.b.projectId, w.c.projectId].join("|")));

  const olafs = dataOf(await permissions.listPermissions(prisma, w.workspaceId, w.olaf.id));
  expect(olafs.map((entry) => entry.resource.name).sort()).toEqual(["ZZBUDGET", "ZZBUDGET", "ZZCLOSED team", "ZZOPEN", "ZZOPEN"]);
});

it("a grant is given only for a project the giver can open, and for all projects only by somebody who sees all", async () => {
  const invented = await give(w.lena, "clinvented0000");
  expect(invented).toMatchObject({ error: "NOT_FOUND" });
  expect(await give(w.lena, w.b.projectId)).toEqual(invented);
  expect(await give(w.lena, null)).toMatchObject({ error: "FORBIDDEN" });
  expect(await prisma.permission.count({ where: { subjectId: w.tarek.id } })).toBe(0);
  expect(await give(w.lena, w.a.projectId)).toMatchObject({ data: { resource: { name: "ZZOPEN" } } });
  expect(await give(w.olaf, null)).toMatchObject({ data: { resourceId: null } });
});
