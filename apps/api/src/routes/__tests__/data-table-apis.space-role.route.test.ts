// A data API writes into a space with the role of the person who made it (spec 088).
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../services/project-access/__tests__/world.js";
import { spaceIn, type SpaceWorld } from "../../services/space/__tests__/space-world.js";
import dataTableApisRoute from "../data-table-apis.route.js";
import dataTableApiPublicRoute from "../data-table-api-public.route.js";
import { buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";

let app: FastifyInstance;
let w: AccessWorld;
let s: SpaceWorld;
let reader: string;
let maria: string;

beforeAll(async () => {
  app = await buildAuthzApp([dataTableApisRoute, dataTableApiPublicRoute]);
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

type Method = "GET" | "POST" | "PATCH" | "DELETE";
async function call(userId: string, method: Method, url: string, payload?: object) {
  setActingUser({ id: userId });
  return app.inject({ method, url, ...(payload ? { payload } : {}) });
}
type Api = { id: string; token: string; createdBy: { id: string }; stopped: { message: string; makerName: string } | null };
const dataOf = <T = Api>(answer: { json(): unknown }): T => (answer.json() as { data: T }).data;
const writes = ["create", "update", "delete"];

const make = (userId: string, writeOperations: string[]) =>
  call(userId, "POST", `/base-tables/${s.tableId}/apis`, {
    name: "Shop",
    accessMode: "public",
    publicAcknowledged: true,
    anonymousWriteAcknowledged: true,
    exposedFieldIds: [s.titleId],
    queryableFieldIds: [],
    writeOperations,
    writableFieldIds: writeOperations.length > 0 ? [s.titleId] : [],
  });
const apiOf = async (userId: string) => {
  const made = await make(userId, writes);
  expect(made.statusCode, made.body).toBe(201);
  return dataOf(made);
};
const send = (api: Api, method: Method, recordId?: string) =>
  app.inject({ method, url: `/data-apis/${api.token}/records${recordId ? `/${recordId}` : ""}`, ...(method === "DELETE" ? {} : { payload: { Title: "Sent" } }) });

describe("setting one up", () => {
  it("only somebody who may write into the space lets it write", async () => {
    const refused = await make(reader, ["create"]);
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.body).toContain("contributor role");

    // Reading is open to every member.
    const reading = await make(reader, []);
    expect(reading.statusCode, reading.body).toBe(201);
    const { id } = dataOf(reading);
    expect((await call(reader, "PATCH", `/data-table-apis/${id}`, { writeOperations: ["create"], writableFieldIds: [s.titleId] })).statusCode).toBe(403);
    expect((await call(reader, "PATCH", `/data-table-apis/${id}`, { name: "Read" })).statusCode).toBe(200);
  });

  it("somebody who lost the role may switch it off, not on again", async () => {
    const { id } = await apiOf(maria);
    await s.take(maria);
    expect((await call(maria, "PATCH", `/data-table-apis/${id}`, { status: "disabled" })).statusCode).toBe(200);
    expect((await call(maria, "PATCH", `/data-table-apis/${id}`, { status: "active" })).statusCode).toBe(403);
  });
});

describe("writing through it", () => {
  it("changes what its maker may change, and nothing any more when the role is gone", async () => {
    const api = await apiOf(maria);
    const [own, foreign] = [await s.entry(maria, "own"), await s.entry(w.owner, "foreign")];
    expect((await send(api, "POST")).statusCode).toBe(201);
    expect((await send(api, "PATCH", own)).statusCode).toBe(200);
    for (const method of ["PATCH", "DELETE"] as const) {
      const refused = await send(api, method, foreign);
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toEqual({ success: false, error: { code: "FORBIDDEN", message: "This API is not allowed to make this change." } });
    }
    expect((await send(api, "DELETE", "missing")).statusCode).toBe(404);

    await s.take(maria);
    const before = await s.entries();
    expect([(await send(api, "POST")).statusCode, (await send(api, "PATCH", own)).statusCode, (await send(api, "DELETE", own)).statusCode]).toEqual([403, 403, 403]);
    expect(await s.entries()).toEqual(before);
    await expect.poll(() => prisma.dataTableApiAccessLog.count({ where: { apiId: api.id, outcome: "denied" } })).toBe(5);
  });

  it("says why it stopped, and goes on when an admin takes it over", async () => {
    const api = await apiOf(maria);
    expect(api.stopped).toBeNull();
    await s.take(maria);
    const stopped = { message: "Stopped: Maria no longer has the contributor role in the space Ideas.", makerName: "Maria" };
    expect(dataOf(await call(w.owner, "GET", `/data-table-apis/${api.id}`)).stopped).toEqual(stopped);
    for (const url of [`/base-tables/${s.tableId}/apis`, `/workspaces/${w.workspaceId}/data-table-apis`]) {
      expect(dataOf<Api[]>(await call(w.owner, "GET", url)).map((row) => row.stopped), url).toEqual([stopped]);
    }

    const stranger = (await accessWorld()).owner;
    const take = (userId: string) => call(userId, "POST", `/data-table-apis/${api.id}/take-over`);
    expect([(await take(reader)).statusCode, (await take(maria)).statusCode, (await take(stranger)).statusCode]).toEqual([403, 403, 404]);
    const taken = await take(w.owner);
    expect(taken.statusCode, taken.body).toBe(200);
    expect(dataOf(taken)).toMatchObject({ token: api.token, createdBy: { id: w.owner }, stopped: null });
    expect((await send(api, "POST")).statusCode).toBe(201);
  });
});
