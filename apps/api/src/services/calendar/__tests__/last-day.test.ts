/** The last day of the shown range counts in full: things on it often carry a time. */
import { beforeEach, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { queryRange } from "../master-calendar.service.js";

const DAY = 86_400_000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const at = (days: number, time: string) => new Date(`${iso(new Date(Date.now() + days * DAY))}T${time}:00.000Z`);

let world: TwoWorkspaceWorld;
beforeEach(async () => {
  world = await seedTwoWorkspaces();
});

async function days(from: Date, to: Date, kind: "task" | "routine_run") {
  const range = await queryRange(prisma, {
    workspaceId: world.a.workspace.id,
    callerUserId: world.a.owner.id,
    callerRole: "OWNER",
    from: iso(from),
    to: iso(to),
    sources: [kind],
  });
  return range.entries.map((e) => e.startDate).sort();
}

it("a daily routine at 9:30 is there from today to the last day shown", async () => {
  await prisma.routine.create({
    data: { workspaceId: world.a.workspace.id, name: "Opening", creatorId: world.a.owner.id, frequency: "DAILY", startDate: at(-5, "09:30") },
  });
  expect(await days(at(0, "00:00"), at(2, "00:00"), "routine_run")).toEqual([0, 1, 2].map((n) => iso(at(n, "00:00"))));
});

it("a routine runs on its own last day too, and not after it", async () => {
  await prisma.routine.create({
    data: {
      workspaceId: world.a.workspace.id, name: "Sale", creatorId: world.a.owner.id, frequency: "DAILY",
      startDate: at(-5, "09:30"), endDate: at(1, "00:00"),
    },
  });
  expect(await days(at(0, "00:00"), at(4, "00:00"), "routine_run")).toEqual([0, 1].map((n) => iso(at(n, "00:00"))));
});

it("a task due in the afternoon of the last day is there", async () => {
  const project = await prisma.project.create({ data: { workspaceId: world.a.workspace.id, name: "P", slug: `p-${Date.now()}` } });
  await prisma.task.create({
    data: {
      projectId: project.id, workspaceId: world.a.workspace.id, title: "Report", status: "todo",
      creatorId: world.a.owner.id, dueDate: new Date("2026-05-31T15:00:00.000Z"),
    },
  });
  expect(await days(new Date("2026-05-01"), new Date("2026-05-31"), "task")).toEqual(["2026-05-31"]);
});
