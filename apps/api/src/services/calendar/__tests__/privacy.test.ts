// Privacy tests for sub-calendar scoping (feature 055-master-calendar, US3).
//
// These complement the pure-function permission tests in permissions.test.ts
// by exercising the *whole stack*: service layer → DB → list/visibility filters.
// Specifically asserts that an ADMIN of the workspace cannot see another user's
// PERSONAL sub-calendar even when listing the master-calendar feed.

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { createSubCalendar, deleteSubCalendar, listSubCalendars, updateSubCalendar } from "../sub-calendar.service.js";
import { queryRange } from "../master-calendar.service.js";
import { createEvent } from "../calendar-event.service.js";
import { seedCanonicalWorkspace } from "../../../__tests__/fixtures.js";

const prisma = new PrismaClient();
const TEST_WORKSPACE = "cmfixtureworkspace0000001";
const USER_A = "cmfixtureuser000000000001"; // existing OWNER

// The global beforeEach(resetDb) in setup.ts truncates Workspace/User before
// every test; re-seed the baseline this suite's hardcoded ids reference.
beforeEach(async () => {
  await seedCanonicalWorkspace(prisma);
});

// Synthetic secondary user for cross-user privacy assertions.
const USER_B_ID = "test_055_user_b";

async function ensureUserB() {
  await prisma.user.upsert({
    where: { id: USER_B_ID },
    create: {
      id: USER_B_ID,
      clerkId: `clerk_${USER_B_ID}`,
      email: "userb-test@local",
      name: "User B (test)",
      updatedAt: new Date(),
    },
    update: {},
  });
  await prisma.workspaceMember.upsert({
    where: { workspaceId_userId: { workspaceId: TEST_WORKSPACE, userId: USER_B_ID } },
    create: {
      workspaceId: TEST_WORKSPACE,
      userId: USER_B_ID,
      role: "ADMIN",
      isActive: true,
    },
    update: { role: "ADMIN", isActive: true },
  });
}

afterAll(async () => {
  // Clean up the synthetic user + any sub-calendars they own
  await prisma.subCalendar.deleteMany({ where: { createdById: USER_B_ID } });
  await prisma.workspaceMember.deleteMany({
    where: { workspaceId: TEST_WORKSPACE, userId: USER_B_ID },
  });
  await prisma.user.deleteMany({ where: { id: USER_B_ID } });
  await prisma.$disconnect();
});

describe("US3 privacy — PERSONAL sub-calendars are hidden from other workspace members", () => {
  it("ADMIN cannot see another user's PERSONAL sub-calendar in the listing", async () => {
    await ensureUserB();
    // User A creates a Personal calendar
    const created = await createSubCalendar(
      prisma,
      null,
      TEST_WORKSPACE,
      { name: "[test] My private calendar", color: "#7C6FF7", scope: "PERSONAL" },
      { userId: USER_A, role: "OWNER" },
    );
    expect(created.ok).toBe(true);
    const subId = (created as { ok: true; data: { id: string } }).data.id;

    try {
      // User B (ADMIN) lists sub-calendars for the same workspace
      const listB = await listSubCalendars(prisma, TEST_WORKSPACE, { userId: USER_B_ID, role: "ADMIN" });
      // The PERSONAL one is NOT visible
      expect(listB.find((s) => s.id === subId)).toBeUndefined();

      // User A's own list DOES see it
      const listA = await listSubCalendars(prisma, TEST_WORKSPACE, { userId: USER_A, role: "OWNER" });
      expect(listA.find((s) => s.id === subId)).toBeDefined();
    } finally {
      await deleteSubCalendar(prisma, null, subId, { userId: USER_A, role: "OWNER" });
    }
  });

  it("ADMIN does not see another user's PERSONAL events in the master-calendar feed", async () => {
    await ensureUserB();
    const sc = await createSubCalendar(
      prisma,
      null,
      TEST_WORKSPACE,
      { name: "[test] My private", color: "#34D399", scope: "PERSONAL" },
      { userId: USER_A, role: "OWNER" },
    );
    expect(sc.ok).toBe(true);
    const subId = (sc as { ok: true; data: { id: string } }).data.id;

    try {
      const ev = await createEvent(
        prisma,
        null,
        subId,
        { title: "Doctor's appointment", startDate: "2026-05-15" },
        { userId: USER_A, role: "OWNER" },
      );
      expect(ev.ok).toBe(true);

      // User B queries the range — should NOT see the event
      const feedB = await queryRange(prisma, {
        workspaceId: TEST_WORKSPACE,
        callerUserId: USER_B_ID,
        callerRole: "ADMIN",
        from: "2026-05-01",
        to: "2026-05-31",
      });
      const personalEntries = feedB.entries.filter((e) => e.kind === "calendar_event" && e.subCalendarId === subId);
      expect(personalEntries).toHaveLength(0);

      // User A queries the range — DOES see it
      const feedA = await queryRange(prisma, {
        workspaceId: TEST_WORKSPACE,
        callerUserId: USER_A,
        callerRole: "OWNER",
        from: "2026-05-01",
        to: "2026-05-31",
      });
      const personalA = feedA.entries.filter((e) => e.kind === "calendar_event" && e.subCalendarId === subId);
      expect(personalA.length).toBeGreaterThanOrEqual(1);
    } finally {
      await deleteSubCalendar(prisma, null, subId, { userId: USER_A, role: "OWNER" });
    }
  });

  it("ADMIN cannot privatise / publicise another user's calendar (scope flip is creator-only)", async () => {
    await ensureUserB();
    const sc = await createSubCalendar(
      prisma,
      null,
      TEST_WORKSPACE,
      { name: "[test] User A's workspace cal", color: "#FB923C", scope: "WORKSPACE" },
      { userId: USER_A, role: "OWNER" },
    );
    expect(sc.ok).toBe(true);
    const subId = (sc as { ok: true; data: { id: string } }).data.id;

    try {
      // User B (ADMIN) tries to flip scope to PERSONAL — should fail
      const result = await updateSubCalendar(
        prisma,
        null,
        subId,
        { scope: "PERSONAL" },
        { userId: USER_B_ID, role: "ADMIN" },
      );
      expect(result.ok).toBe(false);
      expect((result as { ok: false; error: { code: string } }).error.code).toBe("SCOPE_TRANSITION_NOT_ALLOWED");

      // User A (the creator) can flip it
      const ok = await updateSubCalendar(
        prisma,
        null,
        subId,
        { scope: "PERSONAL" },
        { userId: USER_A, role: "OWNER" },
      );
      expect(ok.ok).toBe(true);
    } finally {
      await deleteSubCalendar(prisma, null, subId, { userId: USER_A, role: "OWNER" });
    }
  });

  it("scope flip PERSONAL → WORKSPACE makes the calendar visible to the workspace", async () => {
    await ensureUserB();
    const sc = await createSubCalendar(
      prisma,
      null,
      TEST_WORKSPACE,
      { name: "[test] To-be-shared", color: "#60A5FA", scope: "PERSONAL" },
      { userId: USER_A, role: "OWNER" },
    );
    const subId = (sc as { ok: true; data: { id: string } }).data.id;

    try {
      // Pre-flip: B can't see
      const beforeB = await listSubCalendars(prisma, TEST_WORKSPACE, { userId: USER_B_ID, role: "ADMIN" });
      expect(beforeB.find((s) => s.id === subId)).toBeUndefined();

      // Flip to WORKSPACE
      const flipped = await updateSubCalendar(
        prisma,
        null,
        subId,
        { scope: "WORKSPACE" },
        { userId: USER_A, role: "OWNER" },
      );
      expect(flipped.ok).toBe(true);

      // Post-flip: B can see
      const afterB = await listSubCalendars(prisma, TEST_WORKSPACE, { userId: USER_B_ID, role: "ADMIN" });
      const found = afterB.find((s) => s.id === subId);
      expect(found).toBeDefined();
      // B is not the creator and is ADMIN — `canEdit` should be true (workspace admin)
      expect(found?.canEdit).toBe(true);
    } finally {
      await deleteSubCalendar(prisma, null, subId, { userId: USER_A, role: "OWNER" });
    }
  });

  it("MEMBER (non-creator, non-admin) sees a Workspace sub-calendar but cannot edit", async () => {
    await ensureUserB();
    // Demote B to MEMBER for this test
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: TEST_WORKSPACE, userId: USER_B_ID } },
      data: { role: "MEMBER" },
    });

    const sc = await createSubCalendar(
      prisma,
      null,
      TEST_WORKSPACE,
      { name: "[test] Workspace shared", color: "#FBBF24", scope: "WORKSPACE" },
      { userId: USER_A, role: "OWNER" },
    );
    const subId = (sc as { ok: true; data: { id: string } }).data.id;

    try {
      const list = await listSubCalendars(prisma, TEST_WORKSPACE, { userId: USER_B_ID, role: "MEMBER" });
      const found = list.find((s) => s.id === subId);
      expect(found).toBeDefined();
      expect(found?.canEdit).toBe(false);

      // Attempted edit fails
      const update = await updateSubCalendar(
        prisma,
        null,
        subId,
        { name: "I shouldn't be able to do this" },
        { userId: USER_B_ID, role: "MEMBER" },
      );
      expect(update.ok).toBe(false);
      expect((update as { ok: false; error: { code: string } }).error.code).toBe("FORBIDDEN");
    } finally {
      await deleteSubCalendar(prisma, null, subId, { userId: USER_A, role: "OWNER" });
      // Restore B to ADMIN for other tests
      await prisma.workspaceMember.update({
        where: { workspaceId_userId: { workspaceId: TEST_WORKSPACE, userId: USER_B_ID } },
        data: { role: "ADMIN" },
      });
    }
  });
});
