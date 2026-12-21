/**
 * calendar.create_event (spec 080, T086): creates the event in a sub-calendar of this workspace, publishes
 * calendar.event_created with the run's origin, refuses another workspace's calendar, and writes nothing on a
 * dry run. Runs against the test database.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { publishWorkflowEvents } from "../../../../services/workflow/events.js";
import { calendarCreateEvent } from "../calendar-create-event.js";
import { contextIn, eventFor, seedRunIn, sfx, type RunIn } from "./create-actions-fixtures.js";
import { addMember } from "./action-fixtures.js";

// The realtime slot hands the calendar write a socket. The stub records the emits the real emitCalendarEvent makes.
const socket = vi.hoisted(() => ({ emitToWorkspace: vi.fn(), emitToUser: vi.fn() }));
vi.mock("../../../realtime-slot.js", () => ({ getRealtimeSocketService: () => socket }));

vi.mock("../../../../services/workflow/events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../services/workflow/events.js")>();
  return {
    ...actual,
    publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
  };
});

const publish = vi.mocked(publishWorkflowEvents);

let world: TwoWorkspaceWorld;
let run: RunIn;
let subCalendarB: string;
let subCalendarA: string;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  publish.mockClear();
  const subB = await prisma.subCalendar.create({
    data: { workspaceId: world.b.workspace.id, createdById: world.b.owner.id, name: `Team ${sfx()}`, color: "#7C6FF7", scope: "WORKSPACE" },
  });
  const subA = await prisma.subCalendar.create({
    data: { workspaceId: world.a.workspace.id, createdById: world.a.owner.id, name: `Team ${sfx()}`, color: "#7C6FF7", scope: "WORKSPACE" },
  });
  subCalendarB = subB.id;
  subCalendarA = subA.id;
  run = await seedRunIn(world.b.workspace.id, world.b.owner.id);
});

function ctxForB(config: unknown) {
  return contextIn(run, world.b.workspace.id, world.b.owner.id, config, {
    event: eventFor(world.b.workspace.id, world.b.owner.id, { kind: "none", id: null }),
  });
}

describe("calendar.create_event", () => {
  it("creates the all-day event on the given day in the sub-calendar", async () => {
    const result = await calendarCreateEvent.run(
      ctxForB({ subCalendarId: subCalendarB, title: "Launch review", start: "2026-05-01" }),
    );

    expect(result.status).toBe("succeeded");
    const eventId = String(result.status === "succeeded" ? result.outputs?.["eventId"] : "");
    const row = await prisma.calendarEvent.findUniqueOrThrow({ where: { id: eventId } });
    expect(row).toMatchObject({ subCalendarId: subCalendarB, title: "Launch review", allDay: true });
    expect(row.startDate.toISOString().slice(0, 10)).toBe("2026-05-01");
  });

  it("publishes calendar.event_created with the run's origin, so the event can chain", async () => {
    const ctx = ctxForB({ subCalendarId: subCalendarB, title: "Launch review", start: "2026-05-01" });

    await calendarCreateEvent.run(ctx);

    expect(publish).toHaveBeenCalledTimes(1);
    expect(publish.mock.calls[0]?.[1]).toEqual([expect.objectContaining({ type: "calendar.event_created" })]);
    expect(publish.mock.calls[0]?.[2]).toEqual(ctx.source.origin);
  });

  it("emits calendar_event:created to the workspace, the event a person's create emits (R5, T086)", async () => {
    socket.emitToWorkspace.mockClear();
    const result = await calendarCreateEvent.run(
      ctxForB({ subCalendarId: subCalendarB, title: "Live review", start: "2026-05-01" }),
    );

    expect(result.status).toBe("succeeded");
    expect(socket.emitToWorkspace).toHaveBeenCalledWith(
      world.b.workspace.id,
      "calendar_event:created",
      expect.objectContaining({ workspaceId: world.b.workspace.id, subCalendarId: subCalendarB }),
    );
  });

  it("refuses a calendar of another workspace, and creates no event", async () => {
    const before = await prisma.calendarEvent.count({ where: { subCalendarId: subCalendarA } });

    const result = await calendarCreateEvent.run(
      ctxForB({ subCalendarId: subCalendarA, title: "Planted", start: "2026-05-01" }),
    );

    expect(result).toMatchObject({ status: "failed", plainReason: "That calendar is not in this workspace" });
    expect(await prisma.calendarEvent.count({ where: { subCalendarId: subCalendarA } })).toBe(before);
    expect(publish).not.toHaveBeenCalled();
  });

  it("a dry run reports the event it would create and writes nothing", async () => {
    const before = await prisma.calendarEvent.count({ where: { subCalendarId: subCalendarB } });

    const result = await calendarCreateEvent.plan(
      ctxForB({ subCalendarId: subCalendarB, title: "Launch review", start: "2026-05-01" }),
    );

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true, startDate: "2026-05-01" } });
    expect(await prisma.calendarEvent.count({ where: { subCalendarId: subCalendarB } })).toBe(before);
    expect(publish).not.toHaveBeenCalled();
  });
});

describe("calendar.create_event authority and approved authority (T088, R6)", () => {
  const approval = { kind: "approved-workflow" as const, approvalId: "approval-1" };

  /** A plain MEMBER of workspace B: not the calendar's creator, not an admin, so no edit right on it. */
  async function memberOfB(): Promise<string> {
    return addMember(world.b.workspace.id);
  }

  const config = (subCalendarId: string) => ({ subCalendarId, title: "Approved review", start: "2026-05-01" });

  it("authority refuses an owner who may not edit the calendar, and allows its creator", async () => {
    const memberId = await memberOfB();
    const refused = await calendarCreateEvent.authority(
      { prisma, ownerId: memberId, workspaceId: world.b.workspace.id },
      config(subCalendarB),
    );
    const allowed = await calendarCreateEvent.authority(
      { prisma, ownerId: world.b.owner.id, workspaceId: world.b.workspace.id },
      config(subCalendarB),
    );

    expect(refused).toMatchObject({ allowed: false, requirement: "edit rights on the calendar" });
    expect(allowed).toEqual({ allowed: true });
  });

  it("authority refuses a calendar of another workspace, even for the creator", async () => {
    const decision = await calendarCreateEvent.authority(
      { prisma, ownerId: world.b.owner.id, workspaceId: world.b.workspace.id },
      config(subCalendarA),
    );

    expect(decision).toMatchObject({ allowed: false });
  });

  it("without an approval, the member's run is refused by the edit rule and writes no event", async () => {
    const memberId = await memberOfB();
    const before = await prisma.calendarEvent.count({ where: { subCalendarId: subCalendarB } });

    const result = await calendarCreateEvent.run(
      contextIn(run, world.b.workspace.id, memberId, config(subCalendarB), {
        event: eventFor(world.b.workspace.id, memberId, { kind: "none", id: null }),
      }),
    );

    expect(result.status).toBe("failed");
    expect(await prisma.calendarEvent.count({ where: { subCalendarId: subCalendarB } })).toBe(before);
  });

  it("with an approval, the member creates the event in the workflow's workspace", async () => {
    const memberId = await memberOfB();

    const result = await calendarCreateEvent.run(
      contextIn(run, world.b.workspace.id, memberId, config(subCalendarB), {
        event: eventFor(world.b.workspace.id, memberId, { kind: "none", id: null }),
        approvedAuthority: approval,
      }),
    );

    expect(result.status).toBe("succeeded");
    const eventId = String(result.status === "succeeded" ? result.outputs?.["eventId"] : "");
    expect(await prisma.calendarEvent.findUnique({ where: { id: eventId } })).not.toBeNull();
  });

  it("with an approval, another workspace's calendar is still refused and no event is written", async () => {
    const memberId = await memberOfB();
    const before = await prisma.calendarEvent.count({ where: { subCalendarId: subCalendarA } });

    const result = await calendarCreateEvent.run(
      contextIn(run, world.b.workspace.id, memberId, config(subCalendarA), {
        event: eventFor(world.b.workspace.id, memberId, { kind: "none", id: null }),
        approvedAuthority: approval,
      }),
    );

    expect(result).toMatchObject({ status: "failed", plainReason: "That calendar is not in this workspace" });
    expect(await prisma.calendarEvent.count({ where: { subCalendarId: subCalendarA } })).toBe(before);
  });
});
