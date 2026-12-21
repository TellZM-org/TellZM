import { beforeEach, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { createTemplate, getRun, listRuns, setRunItemStatus, startRun } from "../process-checklist.service.js";

let world: TwoWorkspaceWorld;
let templateId: string;
let runId: string;

function data<T>(result: { data?: T; error?: string; message?: string }): T {
  if (!result.data) throw new Error(result.message);
  return result.data;
}

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  const items = ["Lights", "Till", "Door", "Alarm"].map((title, position) => ({ clientId: title, title, position }));
  templateId = data(await createTemplate(prisma, {
    workspaceId: world.a.workspace.id, createdById: world.a.owner.id, name: "Opening", items,
  })).id;
  runId = data(await startRun(prisma, { templateId, startedById: world.a.owner.id })).runId;
});

const run = async () => data(await getRun(prisma, runId, world.a.owner.id));

it("the items keep their order when one is ticked", async () => {
  const before = (await run()).items;
  expect(before.map((i) => i.item.title)).toEqual(["Lights", "Till", "Door", "Alarm"]);
  await setRunItemStatus(prisma, { runItemId: before[1]!.id, actorUserId: world.a.owner.id, nextStatus: "completed" });
  expect((await run()).items.map((i) => [i.item.title, i.status === "completed"])).toEqual([
    ["Lights", false], ["Till", true], ["Door", false], ["Alarm", false],
  ]);
});

it("the list of runs says who started each and how far it is", async () => {
  const till = (await run()).items[1]!;
  await setRunItemStatus(prisma, { runItemId: till.id, actorUserId: world.a.owner.id, nextStatus: "completed" });
  const runs = data(await listRuns(prisma, world.a.workspace.id, world.a.owner.id, { templateId }));
  expect(runs).toMatchObject([{ id: runId, startedBy: { id: world.a.owner.id }, progress: { done: 1, total: 4 } }]);
});
