/** A form created with a body of the wrong shape answers 400, not a 500 from the database (second walk). The app's error handler (index.ts) turns it into the VALIDATION_ERROR envelope. */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import formsRoute from "../forms.route.js";
import { buildAuthzApp, seedTwoWorkspaces, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";

let app: FastifyInstance;
let world: TwoWorkspaceWorld;

beforeAll(async () => {
  app = await buildAuthzApp([formsRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  world = await seedTwoWorkspaces();
  setActingUser(world.a.owner);
});

describe("POST /workspaces/:workspaceId/forms", () => {
  it.each([
    ["no body", undefined],
    ["no name", { fields: [] }],
    ["an empty name", { name: "  " }],
    ["fields that are not a list", { name: "Visit", fields: "name" }],
    ["a field without key", { name: "Visit", fields: [{ type: "text", label: "Name" }] }],
  ])("%s → 400 and no table made", async (_n, payload) => {
    const before = await prisma.baseTable.count({ where: { workspaceId: world.a.workspace.id } });
    const res = await app.inject({ method: "POST", url: `/workspaces/${world.a.workspace.id}/forms`, ...(payload ? { payload } : {}) });
    expect(res.statusCode, res.body).toBe(400);
    expect(await prisma.baseTable.count({ where: { workspaceId: world.a.workspace.id } })).toBe(before);
  });

  it("a good body still makes the form, with or without fields", async () => {
    for (const payload of [{ name: "Visit" }, { name: "Visit 2", fields: [{ key: "who", type: "text", label: "Who" }] }]) {
      const res = await app.inject({ method: "POST", url: `/workspaces/${world.a.workspace.id}/forms`, payload });
      expect(res.statusCode, res.body).toBe(201);
    }
  });
});
