// Live-DB tests for the cross-feature action runners (feature 056-app-builder).
//
// These prove the four new ActionType runners actually create the right
// primitives and return `details.recordId` so the worker's pointer-fan-in
// hook can write it back to the AppInstanceRecord.

import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { executeAction, type ExecutorContext } from "../../../lib/workflow/action-executor.js";
import { seedCanonicalWorkspace } from "../../../__tests__/fixtures.js";

const prisma = new PrismaClient();

const TEST_WORKSPACE = "cmfixtureworkspace0000001";
const TEST_USER = "cmfixtureuser000000000001";

// The global beforeEach(resetDb) in setup.ts truncates Workspace/User before
// every test; re-seed the baseline this suite's hardcoded ids reference.
beforeEach(async () => {
  await seedCanonicalWorkspace(prisma);
});

// Stub queues — none of the runners we test enqueue jobs.
const stubQueues = {
  emails: { add: async () => undefined } as never,
  webhooks: { add: async () => undefined } as never,
  workflowRules: { add: async () => undefined } as never,
};

function ctx(payload: Record<string, unknown> = {}): ExecutorContext {
  return {
    about: { workspaceId: TEST_WORKSPACE },
    task: {},
    workspace: { id: TEST_WORKSPACE, name: "Test workspace" },
    trigger: { type: "form.submitted", payload },
    actor: { id: TEST_USER, name: "Test", email: "test@local" },
    depth: 0,
  };
}

describe("action-runner: project.create_from_template", () => {
  const createdProjectIds: string[] = [];

  afterAll(async () => {
    if (createdProjectIds.length) {
      await prisma.project.deleteMany({ where: { id: { in: createdProjectIds } } });
    }
  });

  it("creates a Project in the workspace and returns recordId", async () => {
    const result = await executeAction(
      prisma,
      { type: "project.create_from_template", config: { name: "[ar-test] Q3 Brand Refresh" } },
      ctx({ title: "Q3 Brand Refresh" }),
      false,
      stubQueues,
    );
    expect(result.status).toBe("executed");
    const recordId = result.details["recordId"] as string;
    expect(recordId).toBeTruthy();
    createdProjectIds.push(recordId);

    const row = await prisma.project.findUnique({ where: { id: recordId } });
    expect(row).toBeTruthy();
    expect(row?.workspaceId).toBe(TEST_WORKSPACE);
    expect(row?.name).toContain("Q3 Brand Refresh");
  });

  it("derives name from trigger payload when config.name is missing", async () => {
    const result = await executeAction(
      prisma,
      { type: "project.create_from_template", config: {} },
      ctx({ title: "[ar-test] Derived Name Project" }),
      false,
      stubQueues,
    );
    expect(result.status).toBe("executed");
    const recordId = result.details["recordId"] as string;
    createdProjectIds.push(recordId);

    const row = await prisma.project.findUnique({ where: { id: recordId } });
    expect(row?.name).toBe("[ar-test] Derived Name Project");
  });

  it("dry_run does NOT create a project", async () => {
    const before = await prisma.project.count({ where: { workspaceId: TEST_WORKSPACE, name: "[ar-test] Dry Run" } });
    const result = await executeAction(
      prisma,
      { type: "project.create_from_template", config: { name: "[ar-test] Dry Run" } },
      ctx(),
      true,
      stubQueues,
    );
    expect(result.status).toBe("dry_run");
    const after = await prisma.project.count({ where: { workspaceId: TEST_WORKSPACE, name: "[ar-test] Dry Run" } });
    expect(after).toBe(before);
  });
});

describe("action-runner: calendar.create_event", () => {
  const createdSubCalIds: string[] = [];
  const createdEventIds: string[] = [];

  afterAll(async () => {
    if (createdEventIds.length) {
      await prisma.calendarEvent.deleteMany({ where: { id: { in: createdEventIds } } });
    }
    if (createdSubCalIds.length) {
      await prisma.subCalendar.deleteMany({ where: { id: { in: createdSubCalIds } } });
    }
  });

  it("creates a CalendarEvent on the target sub-calendar", async () => {
    // Seed a sub-calendar to attach the event to
    const sub = await prisma.subCalendar.create({
      data: {
        workspaceId: TEST_WORKSPACE,
        createdById: TEST_USER,
        name: "[ar-test] action-runner test calendar",
        color: "#7C6FF7",
        scope: "WORKSPACE",
      },
    });
    createdSubCalIds.push(sub.id);

    const result = await executeAction(
      prisma,
      {
        type: "calendar.create_event",
        config: { subCalendarId: sub.id, title: "[ar-test] Launch", startDate: "2026-08-01" },
      },
      ctx(),
      false,
      stubQueues,
    );
    expect(result.status).toBe("executed");
    const recordId = result.details["recordId"] as string;
    expect(recordId).toBeTruthy();
    createdEventIds.push(recordId);

    const row = await prisma.calendarEvent.findUnique({ where: { id: recordId } });
    expect(row?.subCalendarId).toBe(sub.id);
    expect(row?.title).toBe("[ar-test] Launch");
    expect(row?.startDate.toISOString().slice(0, 10)).toBe("2026-08-01");
  });

  it("derives startDate from payload.launch_date when config.startDate is missing", async () => {
    const sub = await prisma.subCalendar.create({
      data: {
        workspaceId: TEST_WORKSPACE,
        createdById: TEST_USER,
        name: "[ar-test] payload-date test",
        color: "#FBBF24",
        scope: "WORKSPACE",
      },
    });
    createdSubCalIds.push(sub.id);

    const result = await executeAction(
      prisma,
      {
        type: "calendar.create_event",
        config: { subCalendarId: sub.id, title: "[ar-test] Inferred date" },
      },
      ctx({ launch_date: "2026-09-15" }),
      false,
      stubQueues,
    );
    expect(result.status).toBe("executed");
    const recordId = result.details["recordId"] as string;
    createdEventIds.push(recordId);

    const row = await prisma.calendarEvent.findUnique({ where: { id: recordId } });
    expect(row?.startDate.toISOString().slice(0, 10)).toBe("2026-09-15");
  });

  it("returns error when subCalendarId is missing or unknown", async () => {
    const r1 = await executeAction(
      prisma,
      { type: "calendar.create_event", config: { title: "x" } },
      ctx(),
      false,
      stubQueues,
    );
    expect(r1.status).toBe("error");

    const r2 = await executeAction(
      prisma,
      { type: "calendar.create_event", config: { subCalendarId: "nonexistent", title: "x" } },
      ctx(),
      false,
      stubQueues,
    );
    expect(r2.status).toBe("error");
  });
});

describe("action-runner: page.create", () => {
  const createdPageIds: string[] = [];

  afterAll(async () => {
    if (createdPageIds.length) {
      await prisma.page.deleteMany({ where: { id: { in: createdPageIds } } });
    }
  });

  it("creates a Page and returns recordId", async () => {
    const result = await executeAction(
      prisma,
      { type: "page.create", config: { title: "[ar-test] Brief doc" } },
      ctx(),
      false,
      stubQueues,
    );
    expect(result.status).toBe("executed");
    const recordId = result.details["recordId"] as string;
    expect(recordId).toBeTruthy();
    createdPageIds.push(recordId);

    const row = await prisma.page.findUnique({ where: { id: recordId } });
    expect(row?.title).toBe("[ar-test] Brief doc");
    expect(row?.workspaceId).toBe(TEST_WORKSPACE);
    expect(row?.ownerId).toBe(TEST_USER);
  });
});
