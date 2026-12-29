import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../services/project-access/__tests__/world.js";
import permissionPlugin from "../permission.plugin.js";

// A guard on a project asks first whether it is open, then what the person may do with it (spec 086, T011).

let app: FastifyInstance;
let actor = "";
beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  app.addHook("onRequest", async (request) => { request.user = { id: actor } as typeof request.user; });
  await app.register(permissionPlugin);
  const id = (request: { params: unknown }) => (request.params as { projectId: string }).projectId;
  app.get("/projects/:projectId", { preHandler: app.requirePermission("PROJECT", "VIEW", id) }, async () => "open");
  app.delete("/projects/:projectId", { preHandler: app.requirePermission("PROJECT", "DELETE", id) }, async () => "deleted");
});
afterAll(() => app.close());

let w: AccessWorld;
beforeEach(async () => { w = await accessWorld(); });

async function ask(method: "GET" | "DELETE", projectId: string, userId: string) {
  actor = userId;
  const answer = await app.inject({ method, url: `/projects/${projectId}` });
  return [answer.statusCode, answer.body] as const;
}

it("closed, deleted and invented are the same 404, whatever is asked", async () => {
  const lena = await w.person("Lena", { view: "own" });
  const closed = await w.project([w.owner]);
  const deleted = await w.project([lena], { deletedAt: new Date() });
  const missing = await ask("GET", "invented", lena);
  expect(missing[0]).toBe(404);
  for (const id of [closed, deleted]) for (const method of ["GET", "DELETE"] as const) expect(await ask(method, id, lena)).toEqual(missing);
});

it("open without the right is 403", async () => {
  const lena = await w.person("Lena", { view: "own" });
  const mine = await w.project([lena]);
  expect((await ask("GET", mine, lena))[0]).toBe(200);
  expect((await ask("DELETE", mine, lena))[0]).toBe(403);
  expect((await ask("DELETE", mine, w.owner))[0]).toBe(200);
});

it("an admin with a limit has it too", async () => {
  const admin = await w.person("Admin", { type: "ADMIN", view: "own" });
  const mine = await w.project([admin]);
  expect((await ask("GET", mine, admin))[0]).toBe(200);
  // The type opens nothing more: changing a project is a right of the role, which the service asks (spec 088).
  expect((await ask("DELETE", mine, admin))[0]).toBe(403);
  expect((await ask("DELETE", await w.project([w.owner]), admin))[0]).toBe(404);
});
