/**
 * Drafts of processes and their earlier versions ask one right for every route, "Trigger Processes": drafts belong
 * to everybody who starts processes (spec 088).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import {
  buildAuthzApp,
  expectForbidden,
  expectUnchanged,
  seedTwoWorkspaces,
  setActingUser,
  snapshotRows,
  teardownAuthzHarness,
  type TwoWorkspaceWorld,
} from "./authz-harness.js";
import draftsRoute from "../process-instance-drafts.route.js";
import revisionsRoute from "../process-instance-draft-revisions.route.js";

type Call = { method: "GET" | "POST" | "PATCH" | "DELETE"; url: string; payload?: Record<string, unknown> };

let app: FastifyInstance;
let world: TwoWorkspaceWorld;
let templateId: string;
let otherTemplateId: string;
let draftId: string;
let savedId: string;

beforeAll(async () => {
  app = await buildAuthzApp([draftsRoute, revisionsRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  world = await seedTwoWorkspaces({ lacksCapability: "trigger_processes" });
  const [workspaceId, createdById] = [world.a.workspace.id, world.a.owner.id];
  const table = await prisma.baseTable.create({ data: { workspaceId, name: "Entries", createdById } });
  const form = await prisma.form.create({
    data: { workspaceId, slug: `f-${workspaceId}`, name: "Start", tableId: table.id, status: "published", fields: [], fieldMappings: [], createdById },
  });
  const template = async (name: string) =>
    (await prisma.formProcessTemplate.create({
      data: { workspaceId, name, status: "PUBLISHED", triggerFormId: form.id, triggerFormRef: "start", masterTableId: table.id, nodes: [], edges: [], createdById },
    })).id;
  [templateId, otherTemplateId] = [await template("First"), await template("Second")];
  const values = { start: { title: world.secret } };
  draftId = (await prisma.processInstanceDraft.create({
    data: { workspaceId, templateId, values, createdById, lastEditedById: createdById },
  })).id;
  await prisma.processInstanceDraftRevision.create({ data: { draftId, version: 1, valuesSnapshot: values, fieldUpdatedAtSnapshot: {}, takenById: createdById } });
  savedId = (await prisma.processInstanceDraftTemplate.create({ data: { workspaceId, sourceTemplateId: templateId, name: "Saved", values, createdById } })).id;
});

const reads = (): Call[] => [
  { method: "GET", url: `/workspaces/${world.a.workspace.id}/drafts` },
  { method: "GET", url: `/drafts/${draftId}` },
  { method: "GET", url: `/workspaces/${world.a.workspace.id}/templates/${templateId}/draft-templates` },
  { method: "GET", url: `/drafts/${draftId}/revisions` },
  { method: "GET", url: `/drafts/${draftId}/revisions/1/diff` },
];
const writes = (): Call[] => [
  { method: "PATCH", url: `/drafts/${draftId}/revisions/1/note`, payload: { note: "Changed" } },
  { method: "POST", url: `/drafts/${draftId}/revisions/1/restore` },
  { method: "POST", url: `/workspaces/${world.a.workspace.id}/templates/${templateId}/draft/save-as-template`, payload: { name: "Again" } },
  { method: "POST", url: `/workspaces/${world.a.workspace.id}/templates/${templateId}/draft-templates/${savedId}/instantiate` },
  { method: "DELETE", url: `/workspaces/${world.a.workspace.id}/draft-templates/${savedId}` },
  { method: "POST", url: `/drafts/${draftId}/transfer-to/${otherTemplateId}` },
  { method: "DELETE", url: `/drafts/${draftId}` },
];

describe("drafts of processes", () => {
  it.each(["guest", "limited"] as const)("a %s without \"Trigger Processes\" neither reads nor changes one", async (who) => {
    const before = await snapshotRows({
      drafts: () => prisma.processInstanceDraft.findMany({ orderBy: { id: "asc" } }),
      versions: () => prisma.processInstanceDraftRevision.findMany({ orderBy: { id: "asc" } }),
      saved: () => prisma.processInstanceDraftTemplate.findMany({ orderBy: { id: "asc" } }),
    });
    setActingUser(world.a[who]!);
    for (const call of [...reads(), ...writes()]) {
      const res = await app.inject(call);
      expectForbidden(res);
      expect(res.body).not.toContain(world.secret);
    }
    await expectUnchanged(before);
  });

  it("a member works on the draft of a colleague, also moves and deletes it", async () => {
    setActingUser(world.a.member);
    for (const call of [...reads(), ...writes().slice(0, 5)]) {
      const res = await app.inject(call);
      expect(res.statusCode, `${call.method} ${call.url}: ${res.body}`).toBeLessThan(300);
    }
    const moved = await app.inject({ method: "POST", url: `/drafts/${draftId}/transfer-to/${otherTemplateId}` });
    expect(moved.statusCode, moved.body).toBe(201);
    const left = await prisma.processInstanceDraft.findMany({ select: { id: true } });
    for (const { id } of left) expect((await app.inject({ method: "DELETE", url: `/drafts/${id}` })).statusCode).toBe(200);
    expect(await prisma.processInstanceDraft.count()).toBe(0);
  });

  it("somebody of another workspace gets the answer of a missing draft", async () => {
    setActingUser(world.b.owner);
    for (const call of [...reads(), ...writes()]) expect((await app.inject(call)).statusCode, `${call.method} ${call.url}`).toBe(404);
  });
});
