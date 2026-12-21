import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import type { RoutineListDTO } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import { listRoutines } from "../routine.service.js";

/**
 * The list DTO carried only `participantCount`, which cannot answer "is this
 * mine?" — so the Mine and by-participant filters were unbuildable. It now
 * carries identity, and deliberately nothing more.
 */
describe("routine list participants", () => {
  let workspaceId: string;
  let userId: string;
  let otherId: string;

  beforeEach(async () => {
    const mk = async (name: string) =>
      prisma.user.create({
        data: {
          clerkId: `c_${Math.random().toString(36).slice(2)}`,
          email: `${name}${Math.random().toString(36).slice(2, 6)}@local`,
          name,
          updatedAt: new Date(),
        },
      });
    const user = await mk("Ada");
    const other = await mk("Ben");
    userId = user.id;
    otherId = other.id;

    const company = await prisma.company.create({
      data: { name: "Co", slug: `co-${Math.random().toString(36).slice(2, 10)}` },
    });
    const ws = await prisma.workspace.create({
      data: {
        name: "WS",
        slug: `ws-${Math.random().toString(36).slice(2, 10)}`,
        companyId: company.id,
        updatedAt: new Date(),
      },
    });
    workspaceId = ws.id;
    await prisma.workspaceMember.create({
      data: { workspaceId: ws.id, userId: user.id, role: "OWNER" },
    });
  });

  async function makeRoutine(name: string, participantIds: string[]) {
    const r = await prisma.routine.create({
      data: {
        workspaceId,
        creatorId: userId,
        name,
        frequency: "DAILY",
        startDate: new Date(),
        updatedAt: new Date(),
      } as Prisma.RoutineUncheckedCreateInput,
    });
    for (const uid of participantIds) {
      await prisma.routineParticipant.create({
        data: { routineId: r.id, userId: uid },
      });
    }
    return r.id;
  }

  it("exposes each routine's participants", async () => {
    await makeRoutine("with-two", [userId, otherId]);
    const res = await listRoutines(prisma, workspaceId, userId);
    if ("error" in res) throw new Error(res.message);
    const rows = res.data as unknown as RoutineListDTO[];

    const row = rows.find((r) => r.name === "with-two")!;
    expect(row.participants.map((p) => p.userId).sort()).toEqual([userId, otherId].sort());
    expect(row.participantCount).toBe(2);
  });

  it("exposes only userId and name — not role, email or avatar", async () => {
    // The list must not disclose more about people than the viewer could
    // already see.
    await makeRoutine("one", [userId]);
    const res = await listRoutines(prisma, workspaceId, userId);
    if ("error" in res) throw new Error(res.message);
    const rows = res.data as unknown as RoutineListDTO[];

    const p = rows.find((r) => r.name === "one")!.participants[0]!;
    expect(Object.keys(p).sort()).toEqual(["name", "userId"]);
  });

  it("returns an empty array for a routine with no participants, not undefined", async () => {
    // A missing array would make every client write `?? []` at the call site.
    await makeRoutine("lonely", []);
    const res = await listRoutines(prisma, workspaceId, userId);
    if ("error" in res) throw new Error(res.message);
    const rows = res.data as unknown as RoutineListDTO[];

    const row = rows.find((r) => r.name === "lonely")!;
    expect(row.participants).toEqual([]);
    expect(row.participantCount).toBe(0);
  });
});
