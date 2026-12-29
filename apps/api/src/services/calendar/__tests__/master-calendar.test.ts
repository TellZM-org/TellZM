// Service-level test for queryRange — the master calendar aggregator.
// Uses a hand-rolled Prisma stub so we test the aggregation/derivation logic
// in isolation. End-to-end DB-roundtrip coverage lives in _db-poke.test.ts.
import { describe, expect, it } from "vitest";
import { queryRange } from "../master-calendar.service.js";
import type { PrismaClient } from "@prisma/client";

type Stub = {
  workspace?: any;
  tasks: any[];
  projects: any[];
  routineRuns: any[];
  routines: any[];
  formInstances: any[];
  pageSchedules: any[];
  subCalendars: any[];
  events: any[];
  // taskGroupBy is the project-fallback aggregate
  taskGroupBy?: any[];
};

function stubPrisma(d: Stub): PrismaClient {
  const ws = d.workspace ?? { id: "ws1", timezone: "Asia/Riyadh" };
  return {
    workspace: { findUnique: async () => ws, findFirst: async () => null },
    // The caller owns the workspace: every project is open. Closed ones: calendar.closed-project.test.ts.
    // The people of the workspace, for the access rule: an owner sees every project.
    $queryRaw: async () => [{ userId: "u1", role: "OWNER", roleId: null, capabilities: null }],
    workspaceMember: {
      findUnique: async () => ({ role: "OWNER", isActive: true, workspaceRole: null, workspace: { deletedAt: null }, user: { deletedAt: null } }),
    },
    teamMember: { findMany: async () => [] },
    task: {
      findMany: async () => d.tasks,
      groupBy: async () => d.taskGroupBy ?? [],
    },
    project: { findMany: async () => d.projects },
    routineRun: { findMany: async () => d.routineRuns },
    routine: { findMany: async () => d.routines },
    formProcessInstance: { findMany: async () => d.formInstances },
    pageSchedule: { findMany: async () => d.pageSchedules },
    subCalendar: { findMany: async () => d.subCalendars },
    calendarEvent: { findMany: async () => d.events },
  } as unknown as PrismaClient;
}

const D = (iso: string) => new Date(`${iso}T00:00:00.000Z`);

describe("queryRange — aggregation across all source kinds", () => {
  it("aggregates tasks with dueDate in range", async () => {
    const prisma = stubPrisma({
      tasks: [{ id: "t1", title: "Submit budget", dueDate: D("2026-05-15"), projectId: "p1", status: "TODO", priority: "HIGH" }],
      projects: [],
      routineRuns: [],
      routines: [],
      formInstances: [],
      pageSchedules: [],
      subCalendars: [],
      events: [],
    });
    const out = await queryRange(prisma, {
      workspaceId: "ws1",
      callerUserId: "u1",
      callerRole: "MEMBER",
      from: "2026-05-01",
      to: "2026-05-31",
    });
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]).toMatchObject({
      kind: "task",
      sourceId: "t1",
      title: "Submit budget",
      startDate: "2026-05-15",
      link: "/tasks/t1",
    });
    expect(out.workspaceTimezone).toBe("Asia/Riyadh");
  });

  it("aggregates projects with explicit startDate/endDate (derived=false)", async () => {
    const prisma = stubPrisma({
      tasks: [],
      projects: [{ id: "p1", name: "Q2 Brand Campaign", status: "ACTIVE", color: "#7C6FF7", startDate: D("2026-05-01"), endDate: D("2026-06-30") }],
      routineRuns: [], routines: [], formInstances: [], pageSchedules: [], subCalendars: [], events: [],
    });
    const out = await queryRange(prisma, {
      workspaceId: "ws1", callerUserId: "u1", callerRole: "MEMBER",
      from: "2026-05-01", to: "2026-06-30",
    });
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]).toMatchObject({
      kind: "project",
      title: "Q2 Brand Campaign",
      startDate: "2026-05-01",
      endDate: "2026-06-30",
      meta: { derived: false, status: "ACTIVE" },
    });
  });

  it("falls back to MIN/MAX(task.dueDate) for projects with no explicit dates", async () => {
    const prisma = stubPrisma({
      tasks: [],
      projects: [{ id: "p2", name: "Loose project", status: "ACTIVE", color: null, startDate: null, endDate: null }],
      taskGroupBy: [{ projectId: "p2", _min: { dueDate: D("2026-04-15") }, _max: { dueDate: D("2026-05-22") } }],
      routineRuns: [], routines: [], formInstances: [], pageSchedules: [], subCalendars: [], events: [],
    });
    const out = await queryRange(prisma, {
      workspaceId: "ws1", callerUserId: "u1", callerRole: "MEMBER",
      from: "2026-04-01", to: "2026-05-31",
    });
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]).toMatchObject({
      kind: "project",
      title: "Loose project",
      startDate: "2026-04-15",
      endDate: "2026-05-22",
      meta: { derived: true },
    });
  });

  it("excludes projects with no dates and no tasks", async () => {
    const prisma = stubPrisma({
      tasks: [],
      projects: [{ id: "p3", name: "Empty project", status: "ACTIVE", color: null, startDate: null, endDate: null }],
      taskGroupBy: [],
      routineRuns: [], routines: [], formInstances: [], pageSchedules: [], subCalendars: [], events: [],
    });
    const out = await queryRange(prisma, {
      workspaceId: "ws1", callerUserId: "u1", callerRole: "MEMBER",
      from: "2026-01-01", to: "2026-12-31",
    });
    expect(out.entries).toHaveLength(0);
  });

  it("includes only ACTIVE form instances and only when slaDeadline is set", async () => {
    const prisma = stubPrisma({
      tasks: [], projects: [], routineRuns: [], routines: [],
      formInstances: [
        {
          id: "fi1",
          workspaceId: "ws1",
          nodeStates: [],
          slaDeadline: D("2026-05-22"),
          templateId: "tpl1",
          template: { name: "Approve Budget" },
          masterRecord: { sourceEntityName: "Q2 Marketing Budget Request" },
        },
      ],
      pageSchedules: [], subCalendars: [], events: [],
    });
    const out = await queryRange(prisma, {
      workspaceId: "ws1", callerUserId: "u1", callerRole: "MEMBER",
      from: "2026-05-01", to: "2026-05-31",
    });
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]).toMatchObject({
      kind: "form_instance",
      title: "Q2 Marketing Budget Request",
      startDate: "2026-05-22",
      link: "/processes/instances/fi1/process",
    });
  });

  it("includes only active page schedules", async () => {
    const prisma = stubPrisma({
      tasks: [], projects: [], routineRuns: [], routines: [], formInstances: [],
      pageSchedules: [{ id: "ps1", name: "Weekly status doc", nextRunAt: D("2026-05-04"), templateId: "ptpl1" }],
      subCalendars: [], events: [],
    });
    const out = await queryRange(prisma, {
      workspaceId: "ws1", callerUserId: "u1", callerRole: "MEMBER",
      from: "2026-05-01", to: "2026-05-31",
    });
    expect(out.entries).toHaveLength(1);
    expect(out.entries[0]).toMatchObject({
      kind: "page",
      title: "Weekly status doc",
      startDate: "2026-05-04",
    });
  });

  it("respects sources filter — Projects and Tasks only", async () => {
    const prisma = stubPrisma({
      tasks: [{ id: "t1", title: "T", dueDate: D("2026-05-15"), projectId: "p1", status: "TODO", priority: "HIGH" }],
      projects: [{ id: "p1", name: "P", status: "ACTIVE", color: null, startDate: D("2026-05-01"), endDate: D("2026-06-30") }],
      routineRuns: [], routines: [], formInstances: [], pageSchedules: [], subCalendars: [], events: [],
    });
    const out = await queryRange(prisma, {
      workspaceId: "ws1", callerUserId: "u1", callerRole: "MEMBER",
      from: "2026-05-01", to: "2026-05-31",
      sources: ["task", "project"],
    });
    expect(out.entries.map((e) => e.kind)).toEqual(["project", "task"]);
  });

  it("filters PERSONAL sub-calendars to creator only", async () => {
    const prisma = stubPrisma({
      tasks: [], projects: [], routineRuns: [], routines: [], formInstances: [], pageSchedules: [],
      subCalendars: [
        { id: "scA", name: "Mine", color: "#FBBF24", scope: "PERSONAL", createdById: "u1" },
        { id: "scB", name: "Other's private", color: "#34D399", scope: "PERSONAL", createdById: "u_other" },
        { id: "scC", name: "Workspace shared", color: "#7C6FF7", scope: "WORKSPACE", createdById: "u_other" },
      ],
      events: [],
    });
    const out = await queryRange(prisma, {
      workspaceId: "ws1", callerUserId: "u1", callerRole: "ADMIN",
      from: "2026-05-01", to: "2026-05-31",
    });
    expect(out.meta.subCalendars.map((s) => s.id).sort()).toEqual(["scA", "scC"]);
    // ADMIN cannot see another user's PERSONAL sub-calendar
    expect(out.meta.subCalendars.find((s) => s.id === "scB")).toBeUndefined();
  });

  it("returns counts in meta and sorts entries by date+title", async () => {
    const prisma = stubPrisma({
      tasks: [
        { id: "t1", title: "Banana", dueDate: D("2026-05-15"), projectId: "p1", status: "TODO", priority: "HIGH" },
        { id: "t2", title: "Apple",  dueDate: D("2026-05-15"), projectId: "p1", status: "TODO", priority: "HIGH" },
      ],
      projects: [], routineRuns: [], routines: [], formInstances: [], pageSchedules: [], subCalendars: [], events: [],
    });
    const out = await queryRange(prisma, {
      workspaceId: "ws1", callerUserId: "u1", callerRole: "MEMBER",
      from: "2026-05-01", to: "2026-05-31",
    });
    expect(out.entries.map((e) => e.title)).toEqual(["Apple", "Banana"]);
    expect(out.meta.counts.task).toBe(2);
  });

  it("marks routine runs with a scheduled hour as timed (not all-day)", async () => {
    const prisma = stubPrisma({
      tasks: [],
      projects: [],
      routineRuns: [{
        id: "rr1",
        scheduledAt: D("2026-05-15"),
        routineId: "r1",
        routine: { id: "r1", name: "Morning sync", color: "#7C6FF7", runHour: 9, runMinute: 30 },
      }],
      routines: [],
      formInstances: [],
      pageSchedules: [],
      subCalendars: [],
      events: [],
    });
    const out = await queryRange(prisma, {
      workspaceId: "ws1",
      callerUserId: "u1",
      callerRole: "MEMBER",
      from: "2026-05-01",
      to: "2026-05-31",
    });
    const run = out.entries.find((e) => e.kind === "routine_run");
    expect(run).toMatchObject({
      title: "Morning sync",
      allDay: false,
      startTime: "09:30",
    });
  });

  it("rejects invalid date range (from > to)", async () => {
    const prisma = stubPrisma({
      tasks: [], projects: [], routineRuns: [], routines: [], formInstances: [], pageSchedules: [], subCalendars: [], events: [],
    });
    await expect(
      queryRange(prisma, {
        workspaceId: "ws1", callerUserId: "u1", callerRole: "MEMBER",
        from: "2026-12-31", to: "2026-01-01",
      }),
    ).rejects.toThrow(/from must be <= to/);
  });
});
