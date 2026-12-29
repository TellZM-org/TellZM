/** The review document shows a process like its other pages do: "View Processes", or a step of the run (spec 088). */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { buildAuthzApp, seedTwoWorkspaces, setActingUser, teardownAuthzHarness, type TwoWorkspaceWorld, type UserRow } from "./authz-harness.js";
import reviewDocumentsRoute from "../process-review-documents.route.js";

let app: FastifyInstance;
let world: TwoWorkspaceWorld;
let templateId: string;
let instanceId: string;

beforeAll(async () => {
  app = await buildAuthzApp([reviewDocumentsRoute]);
});
afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});
beforeEach(async () => {
  world = await seedTwoWorkspaces({ lacksCapability: "view_processes" });
  const [workspaceId, createdById] = [world.a.workspace.id, world.a.owner.id];
  const table = await prisma.baseTable.create({ data: { workspaceId, name: "Entries", createdById } });
  const form = await prisma.form.create({
    data: { workspaceId, slug: `f-${workspaceId}`, name: "Start", tableId: table.id, status: "published", fields: [], fieldMappings: [], createdById },
  });
  const nodes = [{ ref: "check", formId: form.id, label: `${world.secret} check`, ownerResolver: { type: "user", userId: createdById } }];
  templateId = (await prisma.formProcessTemplate.create({
    data: { workspaceId, name: world.secret, status: "PUBLISHED", triggerFormId: form.id, triggerFormRef: "start", masterTableId: table.id, nodes, edges: [], createdById },
  })).id;
  const record = await prisma.baseRecord.create({ data: { tableId: table.id, createdById, values: {} } });
  instanceId = (await prisma.formProcessInstance.create({
    data: {
      templateId, workspaceId, masterRecordId: record.id, triggeredById: createdById, status: "ACTIVE", activeNodeRefs: ["check"],
      completedNodes: [], nodeStates: [{ ref: "check", status: "active", assigneeId: createdById, currentRevision: 0, submissions: [] }], transitionLog: [],
    },
  })).id;
  await prisma.processReviewDocument.create({ data: { workspaceId, templateId, instanceId, templateSnapshot: { name: world.secret }, currentState: {} } });
});

const blueprint = () => app.inject({ method: "GET", url: `/workspaces/${world.a.workspace.id}/templates/${templateId}/review-document` });
const ofRun = () => app.inject({ method: "GET", url: `/process-review-documents/${instanceId}` });
async function answers(user: UserRow): Promise<number[]> {
  setActingUser(user);
  const all = [await blueprint(), await ofRun()];
  for (const res of all) if (res.statusCode !== 200) expect(res.json()).toMatchObject({ error: { code: "NOT_FOUND", message: "Not found" } });
  return all.map((res) => res.statusCode);
}

describe("review documents", () => {
  it("are closed to people whose role does not include viewing processes", async () => {
    expect(await answers(world.a.member)).toEqual([200, 200]);
    expect(await answers(world.a.guest)).toEqual([404, 404]);
    expect(await answers(world.a.limited)).toEqual([404, 404]);
    expect(await answers(world.b.owner)).toEqual([404, 404]);
  });

  it("the one of a run opens for somebody who holds a step of it", async () => {
    await prisma.formProcessInstance.update({
      where: { id: instanceId },
      data: { nodeStates: [{ ref: "check", status: "active", assigneeId: world.a.guest.id, currentRevision: 0, submissions: [] }] },
    });
    expect(await answers(world.a.guest)).toEqual([404, 200]);
  });
});
