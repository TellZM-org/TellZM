// Live-DB tests for scope-aware event mutations (feature 055-master-calendar).
// The scope discriminator is the highest-risk surface — verifies the three
// branches (all / this_and_future / this_only) drive the right DB state.
import { beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import {
  createEvent,
  deleteEvent,
  resetOverride,
  updateEvent,
} from "../calendar-event.service.js";
import {
  createSubCalendar,
  deleteSubCalendar,
} from "../sub-calendar.service.js";
import { seedCanonicalWorkspace } from "../../../__tests__/fixtures.js";

const prisma = new PrismaClient();

// The fixed records of seedCanonicalWorkspace.
const TEST_WORKSPACE = "cmfixtureworkspace0000001";
const TEST_USER = "cmfixtureuser000000000001";

// The global beforeEach(resetDb) in setup.ts truncates Workspace/User before
// every test; re-seed the baseline this suite's hardcoded ids reference.
beforeEach(async () => {
  await seedCanonicalWorkspace(prisma);
});

async function withFixture<T>(testName: string, fn: (subId: string) => Promise<T>): Promise<T> {
  const created = await createSubCalendar(
    prisma,
    null,
    TEST_WORKSPACE,
    {
      name: `[test] ${testName}`,
      description: "Cleanup target — vitest fixture",
      color: "#7C6FF7",
      scope: "WORKSPACE",
    },
    { userId: TEST_USER, role: "OWNER" },
  );
  if (!created.ok) throw new Error(`fixture: createSubCalendar failed: ${JSON.stringify(created.error)}`);
  try {
    return await fn(created.data.id);
  } finally {
    await deleteSubCalendar(prisma, null, created.data.id, { userId: TEST_USER, role: "OWNER" });
  }
}

describe("calendar-event.service — scope-aware update", () => {
  it("scope=all mutates the original event row", async () => {
    await withFixture("scope=all", async (subId) => {
      const created = await createEvent(
        prisma,
        null,
        subId,
        { title: "Annual Review", startDate: "2026-01-01", recurrenceType: "GREGORIAN_YEARLY" },
        { userId: TEST_USER, role: "OWNER" },
      );
      expect(created.ok).toBe(true);
      const ev = (created as { ok: true; data: { id: string } }).data;

      const updated = await updateEvent(
        prisma,
        null,
        ev.id,
        { scope: "all", patch: { title: "Annual Review (Renamed)" } },
        { userId: TEST_USER, role: "OWNER" },
      );
      expect(updated.ok).toBe(true);
      const u = updated as { ok: true; data: { result: string } };
      expect(u.data.result).toBe("all");

      const row = await prisma.calendarEvent.findUnique({ where: { id: ev.id } });
      expect(row?.title).toBe("Annual Review (Renamed)");
    });
  });

  it("scope=this_and_future clips the original and creates a new event with parentEventId", async () => {
    await withFixture("scope=split", async (subId) => {
      const created = await createEvent(
        prisma,
        null,
        subId,
        { title: "Q-Sync", startDate: "2024-01-15", recurrenceType: "GREGORIAN_YEARLY" },
        { userId: TEST_USER, role: "OWNER" },
      );
      const ev = (created as { ok: true; data: { id: string } }).data;

      const split = await updateEvent(
        prisma,
        null,
        ev.id,
        {
          scope: "this_and_future",
          occurrenceDate: "2027-01-15",
          patch: { title: "Q-Sync (Updated)" },
        },
        { userId: TEST_USER, role: "OWNER" },
      );
      expect(split.ok).toBe(true);
      const s = split as { ok: true; data: { result: string; event: { id: string; seriesEndDate: string | null }; newEvent?: { id: string; parentEventId: string | null; title: string } } };
      expect(s.data.result).toBe("split");
      expect(s.data.event.seriesEndDate).toBe("2027-01-14");
      expect(s.data.newEvent?.parentEventId).toBe(ev.id);
      expect(s.data.newEvent?.title).toBe("Q-Sync (Updated)");

      // Original is clipped
      const original = await prisma.calendarEvent.findUnique({ where: { id: ev.id } });
      expect(original?.seriesEndDate?.toISOString().slice(0, 10)).toBe("2027-01-14");
    });
  });

  it("scope=this_only creates an override row and leaves the original unchanged", async () => {
    await withFixture("scope=override", async (subId) => {
      const created = await createEvent(
        prisma,
        null,
        subId,
        { title: "Eid", startDate: "2026-03-20", recurrenceType: "GREGORIAN_YEARLY" },
        { userId: TEST_USER, role: "OWNER" },
      );
      const ev = (created as { ok: true; data: { id: string } }).data;

      const override = await updateEvent(
        prisma,
        null,
        ev.id,
        {
          scope: "this_only",
          occurrenceDate: "2027-03-20",
          patch: { title: "Eid (Special)", colorOverride: "#34D399" },
        },
        { userId: TEST_USER, role: "OWNER" },
      );
      expect(override.ok).toBe(true);
      const o = override as { ok: true; data: { result: string; override?: { occurrenceDate: string; suppressed: boolean; overridePayload: unknown } } };
      expect(o.data.result).toBe("override");
      expect(o.data.override?.suppressed).toBe(false);
      expect(o.data.override?.overridePayload).toMatchObject({
        title: "Eid (Special)",
        colorOverride: "#34D399",
      });

      // Original event untouched
      const row = await prisma.calendarEvent.findUnique({ where: { id: ev.id } });
      expect(row?.title).toBe("Eid");
    });
  });

  it("rejects recurring updates without scope", async () => {
    await withFixture("missing-scope", async (subId) => {
      const created = await createEvent(
        prisma,
        null,
        subId,
        { title: "X", startDate: "2026-01-01", recurrenceType: "GREGORIAN_YEARLY" },
        { userId: TEST_USER, role: "OWNER" },
      );
      const ev = (created as { ok: true; data: { id: string } }).data;

      const result = await updateEvent(
        prisma,
        null,
        ev.id,
        { patch: { title: "Y" } } as never,
        { userId: TEST_USER, role: "OWNER" },
      );
      expect(result.ok).toBe(false);
      expect((result as { ok: false; error: { code: string } }).error.code).toBe("RECURRENCE_SCOPE_REQUIRED");
    });
  });

  it("rejects HIJRI_YEARLY events outside the supported range", async () => {
    await withFixture("hijri-range", async (subId) => {
      const result = await createEvent(
        prisma,
        null,
        subId,
        { title: "Old", startDate: "1900-01-01", recurrenceType: "HIJRI_YEARLY" },
        { userId: TEST_USER, role: "OWNER" },
      );
      expect(result.ok).toBe(false);
      expect((result as { ok: false; error: { code: string } }).error.code).toBe("HIJRI_RANGE_UNSUPPORTED");
    });
  });

  it("rejects endDate < startDate", async () => {
    await withFixture("end-before-start", async (subId) => {
      const result = await createEvent(
        prisma,
        null,
        subId,
        { title: "Bad", startDate: "2026-05-15", endDate: "2026-05-10" },
        { userId: TEST_USER, role: "OWNER" },
      );
      expect(result.ok).toBe(false);
      expect((result as { ok: false; error: { code: string } }).error.code).toBe("END_BEFORE_START");
    });
  });
});

describe("calendar-event.service — scope-aware delete", () => {
  it("scope=this_only suppresses one occurrence (override.suppressed=true)", async () => {
    await withFixture("delete-this-only", async (subId) => {
      const created = await createEvent(
        prisma,
        null,
        subId,
        { title: "Holiday", startDate: "2026-01-01", recurrenceType: "GREGORIAN_YEARLY" },
        { userId: TEST_USER, role: "OWNER" },
      );
      const ev = (created as { ok: true; data: { id: string } }).data;

      const del = await deleteEvent(
        prisma,
        null,
        ev.id,
        { scope: "this_only", occurrenceDate: "2027-01-01" },
        { userId: TEST_USER, role: "OWNER" },
      );
      expect(del.ok).toBe(true);
      expect((del as { ok: true; data: { result: string } }).data.result).toBe("suppressed");

      const ovs = await prisma.calendarEventOverride.findMany({ where: { calendarEventId: ev.id } });
      expect(ovs).toHaveLength(1);
      expect(ovs[0]!.suppressed).toBe(true);

      // Original event still alive
      const row = await prisma.calendarEvent.findUnique({ where: { id: ev.id } });
      expect(row?.deletedAt).toBeNull();
    });
  });

  it("scope=this_and_future clips the series", async () => {
    await withFixture("delete-future", async (subId) => {
      const created = await createEvent(
        prisma,
        null,
        subId,
        { title: "Old", startDate: "2024-01-01", recurrenceType: "GREGORIAN_YEARLY" },
        { userId: TEST_USER, role: "OWNER" },
      );
      const ev = (created as { ok: true; data: { id: string } }).data;

      const del = await deleteEvent(
        prisma,
        null,
        ev.id,
        { scope: "this_and_future", occurrenceDate: "2027-01-01" },
        { userId: TEST_USER, role: "OWNER" },
      );
      expect(del.ok).toBe(true);
      expect((del as { ok: true; data: { result: string; seriesEndDate?: string } }).data.result).toBe("clipped");
      expect((del as { ok: true; data: { seriesEndDate: string } }).data.seriesEndDate).toBe("2026-12-31");
    });
  });

  it("scope=all soft-deletes the event", async () => {
    await withFixture("delete-all", async (subId) => {
      const created = await createEvent(
        prisma,
        null,
        subId,
        { title: "Whole", startDate: "2026-01-01", recurrenceType: "GREGORIAN_YEARLY" },
        { userId: TEST_USER, role: "OWNER" },
      );
      const ev = (created as { ok: true; data: { id: string } }).data;

      const del = await deleteEvent(
        prisma,
        null,
        ev.id,
        { scope: "all" },
        { userId: TEST_USER, role: "OWNER" },
      );
      expect(del.ok).toBe(true);

      const row = await prisma.calendarEvent.findUnique({ where: { id: ev.id } });
      expect(row?.deletedAt).not.toBeNull();
    });
  });

  it("resetOverride removes a per-occurrence override (revert-to-series)", async () => {
    await withFixture("reset-override", async (subId) => {
      const created = await createEvent(
        prisma,
        null,
        subId,
        { title: "X", startDate: "2026-01-01", recurrenceType: "GREGORIAN_YEARLY" },
        { userId: TEST_USER, role: "OWNER" },
      );
      const ev = (created as { ok: true; data: { id: string } }).data;

      // Create override
      await updateEvent(
        prisma,
        null,
        ev.id,
        { scope: "this_only", occurrenceDate: "2027-01-01", patch: { title: "Special" } },
        { userId: TEST_USER, role: "OWNER" },
      );
      let ovs = await prisma.calendarEventOverride.findMany({ where: { calendarEventId: ev.id } });
      expect(ovs).toHaveLength(1);

      // Reset
      const reset = await resetOverride(
        prisma,
        null,
        ev.id,
        "2027-01-01",
        { userId: TEST_USER, role: "OWNER" },
      );
      expect(reset.ok).toBe(true);

      ovs = await prisma.calendarEventOverride.findMany({ where: { calendarEventId: ev.id } });
      expect(ovs).toHaveLength(0);
    });
  });
});

describe("sub-calendar.service — permissions", () => {
  it("GUEST cannot create a sub-calendar", async () => {
    const result = await createSubCalendar(
      prisma,
      null,
      TEST_WORKSPACE,
      { name: "guest-attempt", color: "#7C6FF7", scope: "WORKSPACE" },
      { userId: TEST_USER, role: "GUEST" },
    );
    expect(result.ok).toBe(false);
    expect((result as { ok: false; error: { code: string } }).error.code).toBe("GUEST_NOT_ALLOWED");
  });

  it("rejects color that's not #RRGGBB", async () => {
    const result = await createSubCalendar(
      prisma,
      null,
      TEST_WORKSPACE,
      { name: "x", color: "not-a-color", scope: "WORKSPACE" },
      { userId: TEST_USER, role: "OWNER" },
    );
    expect(result.ok).toBe(false);
    expect((result as { ok: false; error: { code: string } }).error.code).toBe("VALIDATION_ERROR");
  });
});
