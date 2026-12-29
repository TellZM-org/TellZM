/** Spec 086, T040: a copy opens every project to the person who makes it, and gives nobody more than they had. */
import { afterAll, beforeEach, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { BUILT_IN_ROLE_DEFAULTS, type ProjectScope } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import workspaceDuplicateRoute from "../../../routes/workspace-duplicate.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "../../../routes/__tests__/authz-harness.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import type { DuplicateRequest } from "../types.js";
import { runDuplication } from "../run.js";
import "../cloners/roles.cloner.js";
import "../cloners/members.cloner.js";

let server: FastifyInstance;
let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
  server ??= await buildAuthzApp([workspaceDuplicateRoute]);
});
afterAll(async () => {
  await server.close();
  await teardownAuthzHarness();
});

const NOTHING: DuplicateRequest["entities"] = {
  roles: "skip", members: "skip", teams: "skip", projects: "skip", tables: "skip", processes: "skip", pages: "skip", forms: "skip",
  workflows: "skip", custom_fields: "skip", tags: "skip", calendars: "skip", apps: "skip", whiteboards: "skip",
};
const membership = (userId: string) => ({ workspaceId_userId: { workspaceId: w.workspaceId, userId } });

async function run(actorId: string, entities: Partial<DuplicateRequest["entities"]> = {}) {
  const data: DuplicateRequest = {
    sourceWorkspaceId: w.workspaceId, targetCompanyId: w.company.id, actorId, newName: "The Copy", entities: { ...NOTHING, ...entities },
  };
  const job = { id: `job-${actorId}`, data, updateProgress: vi.fn(async () => undefined) };
  return runDuplication(prisma, job as never);
}

it("an admin whose role was limited cannot copy the workspace, neither by the request nor by a waiting job", async () => {
  const { name, capabilities } = BUILT_IN_ROLE_DEFAULTS.ADMIN;
  await prisma.workspaceMember.update({ where: membership(w.lena.id), data: { role: "ADMIN" } });
  await prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { name, isBuiltIn: true, capabilities: { ...capabilities, view_projects: "own" } } });
  await prisma.companyMember.updateMany({ where: { companyId: w.company.id, userId: w.lena.id }, data: { role: "ADMIN" } });
  setActingUser(w.lena);
  const answer = await server.inject({
    method: "POST", url: `/workspaces/${w.workspaceId}/duplicate`, headers: { "idempotency-key": "a-key-of-lena" },
    payload: { targetCompanyId: w.company.id, newName: "The Copy", entities: NOTHING },
  });
  expect(answer.statusCode).toBe(403);
  expect(answer.json()).toMatchObject({ error: { code: "FORBIDDEN", message: "Only the owner, or an admin with all rights, can duplicate a workspace" } });
  expect(await run(w.lena.id)).toMatchObject({ status: "failed", error: { code: "FORBIDDEN" } });
  expect(await prisma.workspace.count({ where: { name: "The Copy" } })).toBe(0);

  await prisma.workspaceRole.update({ where: { id: w.lena.roleId }, data: { capabilities } });
  expect(await run(w.lena.id)).toMatchObject({ status: "completed" });
});

it.each(["include", "skip"] as const)("everybody keeps their role in the copy (roles: %s)", async (roles) => {
  // A membership without a role record counts as the built-in role of its type, here with a setting of its own.
  await prisma.workspaceRole.create({ data: { workspaceId: w.workspaceId, name: "Member", isBuiltIn: true, capabilities: { view_projects: "team" } } });
  await prisma.workspaceMember.update({ where: membership(w.nils.id), data: { roleId: null } });

  expect(await run(w.olaf.id, { roles, members: "overlap_only" })).toMatchObject({ status: "completed" });

  const copy = await prisma.workspace.findFirstOrThrow({ where: { name: "The Copy" }, include: { members: { include: { workspaceRole: true } } } });
  const seen = Object.fromEntries(
    copy.members.map((member) => [
      member.userId,
      { type: member.role, own: member.workspaceRole?.workspaceId === copy.id, view: (member.workspaceRole?.capabilities as { view_projects?: ProjectScope } | undefined)?.view_projects },
    ]),
  );
  expect(seen).toEqual({
    [w.olaf.id]: { type: "OWNER", own: true, view: "workspace" },
    [w.lena.id]: { type: "MEMBER", own: true, view: "own" },
    [w.tarek.id]: { type: "MEMBER", own: true, view: "workspace" },
    [w.gina.id]: { type: "GUEST", own: true, view: "own" },
    [w.nils.id]: { type: "MEMBER", own: true, view: "team" },
  });
});

it("whoever copies without members holds the role of an owner in the copy", async () => {
  expect(await run(w.olaf.id)).toMatchObject({ status: "completed" });
  const copy = await prisma.workspace.findFirstOrThrow({ where: { name: "The Copy" }, include: { members: { include: { workspaceRole: true } } } });
  expect(copy.members).toMatchObject([{ userId: w.olaf.id, role: "OWNER", workspaceRole: { name: "Owner", isBuiltIn: true, workspaceId: copy.id } }]);
});
