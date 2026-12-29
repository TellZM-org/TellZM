/** A stored result is only for people who may read every table it was calculated from (spec 088). */
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, teardownAuthzHarness, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import type { CacheRedis } from "../formula-cache.js";
import { loadFormulaForRun, runPublishedFormula } from "../formula-run.service.js";
import { runFormula } from "../formula.service.js";

let world: TwoWorkspaceWorld;
let formulaId: string;
let redis: CacheRedis;
let stored: Map<string, string>;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  const { workspace, owner, guest } = world.a;
  const role = await prisma.workspaceRole.create({ data: { workspaceId: workspace.id, name: "Reads formulas", capabilities: { view_formulas: "workspace" } } });
  await prisma.workspaceMember.updateMany({ where: { workspaceId: workspace.id, userId: guest.id }, data: { roleId: role.id } });
  const table = await prisma.baseTable.create({ data: { workspaceId: workspace.id, name: "Orders", createdById: owner.id } });
  await prisma.baseRecord.createMany({ data: [1, 2, 3].map(() => ({ tableId: table.id, createdById: owner.id, values: {} })) });
  formulaId = (await prisma.formula.create({
    data: {
      workspaceId: workspace.id, name: "Count", slug: "count", token: `tok-${workspace.id}`, status: "published", template: "{{ rows | length }} rows",
      declaredInputs: [], dataDependencies: [{ alias: "rows", tableId: table.id }], readsPlatformData: true, ownerId: owner.id, createdById: owner.id,
    },
  })).id;
  stored = new Map();
  redis = { get: async (key) => stored.get(key) ?? null, set: async (key, value) => stored.set(key, value) };
});
afterAll(teardownAuthzHarness);

const outputFor = async (userId: string) => {
  const result = await runFormula(prisma, userId, formulaId, {}, { redis });
  if (!("data" in result) || !("output" in result.data)) throw new Error(JSON.stringify(result));
  return result.data.output;
};

describe("the stored result of a formula", () => {
  it("does not reach a guest who may not read the table", async () => {
    expect(await outputFor(world.a.member.id)).toBe("3 rows");
    expect(stored.size).toBe(1);
    expect(await outputFor(world.a.guest.id)).toBe("0 rows");
  });

  it("is not the empty one of a guest who came first", async () => {
    expect(await outputFor(world.a.guest.id)).toBe("0 rows");
    expect(await outputFor(world.a.member.id)).toBe("3 rows");
  });

  it("the interface refuses instead, also when a result is stored", async () => {
    await outputFor(world.a.member.id);
    const endpoint = await loadFormulaForRun(prisma, formulaId);
    const run = await runPublishedFormula(prisma, endpoint!, {}, { source: "api", callerUserId: world.a.guest.id, redis, failClosedOnDataAccess: true });
    expect(run).toMatchObject({ error: "FORBIDDEN", message: "Caller does not have access to required platform data" });
  });
});
