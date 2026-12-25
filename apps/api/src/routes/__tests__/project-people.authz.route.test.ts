/** `GET /projects/:projectId/people` (spec 086 FR-019): only for people who can open the project. */
import { afterAll, beforeAll, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import projectsRoute from "../projects.route.js";
import { buildAuthzApp, setActingAuthKind, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import { closedProjectWorld } from "./closed-project-world.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = await buildAuthzApp([permissionPlugin, projectsRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

it("opens for people of the project; a closed, a foreign and a missing project answer the same", async () => {
  const w = await closedProjectWorld();
  const stranger = await prisma.user.create({ data: { clerkId: "c_stranger", email: "stranger@example.test", name: "Stranger" } });
  const ask = async (user: { id: string } | null, projectId: string) => {
    setActingUser(user);
    setActingAuthKind("clerk");
    const res = await app.inject({ method: "GET", url: `/projects/${projectId}/people` });
    return { status: res.statusCode, body: res.body };
  };

  for (const person of [w.olaf, w.lena, w.tarek, w.gina]) expect((await ask(person, w.a.projectId)).status).toBe(200);
  const missing = await ask(w.lena, "no-such-project");
  expect(missing.status).toBe(404);
  expect(await ask(w.lena, w.b.projectId)).toEqual(missing);
  expect(await ask(w.gina, w.b.projectId)).toEqual(missing);
  expect(await ask(w.nils, w.a.projectId)).toEqual(missing);
  expect(await ask(stranger, w.a.projectId)).toEqual(missing);
  expect((await ask(null, w.a.projectId)).status).toBe(401);
});
