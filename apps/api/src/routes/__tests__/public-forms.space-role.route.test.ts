// A public form writes into a space for strangers, so only somebody who may write there makes one public, and it
// stops when that person may not any more (spec 088).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../services/project-access/__tests__/world.js";
import { spaceIn, type SpaceWorld } from "../../services/space/__tests__/space-world.js";
import { loadFormByToken, submitForm } from "../../services/base/base-form-view.service.js";
import baseViewsRoute from "../base-views.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";

let app: FastifyInstance;
let w: AccessWorld;
let s: SpaceWorld;
let reader: string;
let maria: string;

beforeAll(async () => {
  app = await buildAuthzApp([baseViewsRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  w = await accessWorld();
  s = await spaceIn(w);
  reader = await w.person("Rita", { view: "workspace" });
  maria = await w.person("Maria", { view: "workspace" });
  await s.give(maria, "contributor");
});

async function call(userId: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) {
  setActingUser({ id: userId });
  return app.inject({ method, url, ...(payload ? { payload } : {}) });
}

const form = (over: object = {}) => ({
  filter: { op: "and", children: [] },
  sort: [],
  groupBy: null,
  visibleFieldIds: [s.titleId],
  typeConfig: { type: "form", visibleFieldIds: [s.titleId], requiresAuth: true, ...over },
});
const fakePublic = { requiresAuth: false, token: "chosen", publishAcknowledgedAt: "2026-01-01T00:00:00.000Z", publishedById: "somebody" };

async function make(userId: string, over: object = {}): Promise<string> {
  const answer = await call(userId, "POST", `/workspaces/${w.workspaceId}/base-views`, {
    source: { kind: "custom", id: s.tableId },
    name: "Ask",
    type: "form",
    config: form(over),
  });
  expect(answer.statusCode, answer.body).toBe(201);
  const { id } = (answer.json() as { data: { id: string } }).data;
  await prisma.baseView.update({ where: { id }, data: { privacy: "workspace" } });
  return id;
}
const publish = (userId: string, id: string) => call(userId, "POST", `/base-views/${id}/publish`, { acknowledged: true });
const stored = async (id: string) =>
  ((await prisma.baseView.findUniqueOrThrow({ where: { id } })).config as { typeConfig: Record<string, unknown> }).typeConfig;
const publishedBy = async (userId: string) => {
  const id = await make(userId);
  expect((await publish(userId, id)).statusCode).toBe(200);
  return { id, token: String((await stored(id))["token"]) };
};
const send = (token: string) => submitForm(prisma, token, { [s.titleId]: "Hello" });

describe("making a form public", () => {
  it("needs the contributor role in the space", async () => {
    const id = await make(reader);
    const refused = await publish(reader, id);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.body).toContain("contributor role");
    expect((await stored(id))["requiresAuth"]).toBe(true);
    expect((await publish(maria, id)).statusCode).toBe(200);
    expect(await stored(id)).toMatchObject({ requiresAuth: false, publishedById: maria });
  });

  it("does not happen through making, changing or copying a view", async () => {
    const id = await make(maria, fakePublic);
    expect(await stored(id)).toEqual({ type: "form", visibleFieldIds: [s.titleId], requiresAuth: true });

    const changed = await call(maria, "PATCH", `/base-views/${id}`, { config: form(fakePublic) });
    expect(changed.statusCode).toBe(400);
    expect(changed.body).toContain("Use Publish to make this form public.");
    // Another kind of settings in the same view would not even ask for a sign-in.
    expect((await call(maria, "PATCH", `/base-views/${id}`, { config: { ...form(), typeConfig: { type: "table", token: "chosen" } } })).statusCode).toBe(400);

    const { id: open, token } = await publishedBy(maria);
    const copy = ((await call(reader, "POST", `/base-views/${open}/duplicate`)).json() as { data: { id: string } }).data.id;
    expect(await stored(copy)).toEqual({ type: "form", visibleFieldIds: [s.titleId], requiresAuth: true });
    expect((await stored(open))["token"]).toBe(token);
  });
});

describe("a form that is public", () => {
  it("is changed only by people who may write into the space; everybody may close it", async () => {
    const { id, token } = await publishedBy(maria);
    const change = (userId: string, over: object) => call(userId, "PATCH", `/base-views/${id}`, { config: form(over) });

    expect((await change(reader, { requiresAuth: false, title: "New" })).statusCode).toBe(403);
    expect((await change(maria, { ...fakePublic, title: "New" })).statusCode).toBe(200);
    expect(await stored(id)).toMatchObject({ title: "New", requiresAuth: false, token, publishedById: maria });

    expect((await change(reader, { requiresAuth: true })).statusCode).toBe(200);
    const closed = await stored(id);
    expect(closed["requiresAuth"]).toBe(true);
    expect(closed["token"]).not.toBe(token);
    expect(await loadFormByToken(prisma, token)).toMatchObject({ error: "NOT_FOUND" });
  });

  it("comes back from the bin only for somebody who may write into the space", async () => {
    const { id } = await publishedBy(maria);
    await prisma.baseView.update({ where: { id }, data: { deletedAt: new Date() } });
    await s.take(maria);
    expect((await call(maria, "POST", `/base-views/${id}/restore`)).statusCode).toBe(403);
    await s.give(maria, "contributor");
    expect((await call(maria, "POST", `/base-views/${id}/restore`)).statusCode).toBe(200);
  });

  it("stops when its maker loses the role, says so in the list, and goes on when somebody takes it over", async () => {
    const { id, token } = await publishedBy(maria);
    expect(await send(token)).toMatchObject({ data: { outcome: "created" } });
    const listed = async () =>
      ((await call(w.owner, "GET", `/workspaces/${w.workspaceId}/published-forms`)).json() as { data: { stopped: unknown }[] }).data.map((row) => row.stopped);
    expect(await listed()).toEqual([null]);

    await s.take(maria);
    expect(await loadFormByToken(prisma, token)).toMatchObject({ error: "NOT_FOUND", message: "Form not found" });
    expect(await send(token)).toMatchObject({ error: "NOT_FOUND", message: "Form not found" });
    expect(await listed()).toEqual([{ message: "Stopped: Maria no longer has the contributor role in the space Ideas.", makerName: "Maria" }]);
    expect((await s.entries()).length).toBe(1);

    expect((await publish(w.owner, id)).statusCode).toBe(200);
    expect(await send(token)).toMatchObject({ data: { outcome: "created" } });
    expect((await s.entries()).map((entry) => entry.createdById)).toEqual([maria, w.owner]);
  });

  it("an answer that replaces an earlier one needs a maker who may change that entry", async () => {
    const { id, token } = await publishedBy(maria);
    await call(maria, "PATCH", `/base-views/${id}`, { config: form({ requiresAuth: false, identifierFieldId: s.titleId, repeatPolicy: "update" }) });
    const first = await send(token);
    expect(await send(token)).toMatchObject({ data: { outcome: "updated" } });
    await prisma.baseRecord.update({ where: { id: "data" in first ? first.data.recordId! : "" }, data: { createdById: w.owner } });
    expect(await send(token)).toMatchObject({ error: "NOT_FOUND" });
  });
});
