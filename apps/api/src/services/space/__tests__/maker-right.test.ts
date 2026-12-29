// What writes by itself writes with the present role of its maker (spec 088).
import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import { makerRefusal, stoppedMakers } from "../maker-right.service.js";
import { spaceIn, type SpaceWorld } from "./space-world.js";

let w: AccessWorld;
let s: SpaceWorld;
let maria: string;
const contribute = { kind: "contribute" } as const;

beforeEach(async () => {
  w = await accessWorld();
  s = await spaceIn(w);
  maria = await w.person("Maria", { view: "workspace" });
});

describe("makerRefusal", () => {
  it("says nothing about a table without a space", async () => {
    const plain = await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: "Plain", createdById: w.owner } });
    expect(await makerRefusal(prisma, { tableId: plain.id, makerId: maria, write: contribute })).toBeNull();
  });

  it("follows the role in the space, and is over as soon as the role is back", async () => {
    const ask = () => makerRefusal(prisma, { tableId: s.tableId, makerId: maria, write: contribute });
    expect(await ask()).toEqual({
      reason: "NO_SPACE_ROLE",
      message: "Stopped: Maria no longer has the contributor role in the space Ideas.",
      makerName: "Maria",
    });
    await s.give(maria, "contributor");
    expect(await ask()).toBeNull();
  });

  it("a role that outlived the membership does not count", async () => {
    await s.give(maria, "contributor");
    await prisma.workspaceMember.deleteMany({ where: { userId: maria } });
    expect(await makerRefusal(prisma, { tableId: s.tableId, makerId: maria, write: contribute })).toEqual({
      reason: "NOT_A_MEMBER",
      message: "Stopped: Maria is no longer an active member of this workspace.",
      makerName: "Maria",
    });
  });

  it("a contributor changes own entries only and never the fields", async () => {
    await s.give(maria, "contributor");
    const [own, foreign] = [await s.entry(maria), await s.entry(w.owner)];
    const ask = (write: Parameters<typeof makerRefusal>[1]["write"]) => makerRefusal(prisma, { tableId: s.tableId, makerId: maria, write });
    expect(await ask({ kind: "edit", entryIds: [own] })).toBeNull();
    expect((await ask({ kind: "edit", entryIds: [foreign] }))?.reason).toBe("NO_SPACE_ROLE");
    expect((await ask({ kind: "structure" }))?.message).toBe("Stopped: Maria no longer manages the space Ideas.");
  });
});

it("stoppedMakers answers for each row of a list", async () => {
  const rows = [
    { tableId: s.tableId, makerId: maria },
    { tableId: s.tableId, makerId: w.owner },
  ];
  const stopped = await stoppedMakers(prisma, rows);
  expect(rows.map((row) => stopped.get(row)?.makerName ?? null)).toEqual(["Maria", null]);
});
