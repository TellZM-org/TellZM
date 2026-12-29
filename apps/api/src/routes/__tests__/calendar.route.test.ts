// Contract tests for the calendar range endpoint.
// Builds a minimal Fastify instance with stub auth + stub prisma so we can
// exercise the validation paths without DB / Clerk setup.
import { describe, expect, it, beforeEach } from "vitest";
import Fastify from "fastify";
import calendarRoute from "../calendar.route.js";

type Stub = {
  member: { role: string; isActive: boolean } | null;
  workspaceTimezone?: string;
};

function buildApp(stub: Stub) {
  const app = Fastify();

  // Decorate fake auth — set request.user from a header
  app.decorateRequest("user", null);
  app.addHook("preHandler", async (request) => {
    const u = request.headers["x-test-user"];
    if (typeof u === "string" && u) {
      (request as unknown as { user: { id: string } }).user = { id: u };
    }
  });

  // Decorate fake prisma
  const prismaStub = {
    workspace: {
      findUnique: async () => ({ id: "ws1", timezone: stub.workspaceTimezone ?? "UTC" }),
      findFirst: async () => null,
    },
    workspaceMember: {
      findUnique: async () => stub.member && { ...stub.member, workspaceRole: { id: "r1", name: "Member", capabilities: {} }, workspace: { deletedAt: null }, user: { deletedAt: null } },
    },
    teamMember: { findMany: async () => [] },
    // The people of the workspace, for the access rule: an owner sees every project.
    $queryRaw: async () => (stub.member?.isActive ? [{ userId: "u1", role: "OWNER", roleId: null, capabilities: null }] : []),
    task: { findMany: async () => [], groupBy: async () => [] },
    project: { findMany: async () => [] },
    routineRun: { findMany: async () => [] },
    routine: { findMany: async () => [] },
    formProcessInstance: { findMany: async () => [] },
    pageSchedule: { findMany: async () => [] },
    subCalendar: { findMany: async () => [] },
    calendarEvent: { findMany: async () => [] },
  };
  app.decorate("prisma", prismaStub as never);

  app.register(calendarRoute);
  return app;
}

describe("GET /workspaces/:workspaceId/calendar/range — contract", () => {
  let app: ReturnType<typeof buildApp>;

  beforeEach(async () => {
    app = buildApp({ member: { role: "MEMBER", isActive: true } });
    await app.ready();
  });

  it("401 when no auth", async () => {
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/calendar/range?from=2026-05-01&to=2026-05-31",
    });
    expect(r.statusCode).toBe(401);
    expect(r.json()).toMatchObject({ success: false, error: { code: "UNAUTHORIZED" } });
  });

  it("400 when 'from' missing", async () => {
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/calendar/range?to=2026-05-31",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("400 when dates malformed", async () => {
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/calendar/range?from=bad&to=2026-05-31",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.code).toBe("VALIDATION_ERROR");
  });

  it("400 when from > to", async () => {
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/calendar/range?from=2026-05-31&to=2026-05-01",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.message).toMatch(/<=/);
  });

  it("400 when range > 400 days", async () => {
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/calendar/range?from=2026-01-01&to=2027-12-31",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.message).toMatch(/400 days/);
  });

  it("400 on unknown source token", async () => {
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/calendar/range?from=2026-05-01&to=2026-05-31&sources=task,bogus",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(400);
    expect(r.json().error.message).toMatch(/Unknown source/);
  });

  it("404 when caller is not a workspace member (T216 uniform refusal)", async () => {
    const noMemberApp = buildApp({ member: null });
    await noMemberApp.ready();
    const r = await noMemberApp.inject({
      method: "GET",
      url: "/workspaces/ws1/calendar/range?from=2026-05-01&to=2026-05-31",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe("NOT_FOUND");
  });

  it("404 when member is inactive", async () => {
    const inactiveApp = buildApp({ member: { role: "MEMBER", isActive: false } });
    await inactiveApp.ready();
    const r = await inactiveApp.inject({
      method: "GET",
      url: "/workspaces/ws1/calendar/range?from=2026-05-01&to=2026-05-31",
      headers: { "x-test-user": "u1" },
    });
    // Spec 078 T216: an inactive member is refused with the same 404 as a
    // missing workspace, so probing never confirms existence.
    expect(r.statusCode).toBe(404);
    expect(r.json()).toMatchObject({ success: false, error: { code: "NOT_FOUND" } });
  });

  it("200 + envelope on valid request with empty workspace", async () => {
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/calendar/range?from=2026-05-01&to=2026-05-31",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
    const body = r.json();
    expect(body).toMatchObject({
      success: true,
      data: {
        from: "2026-05-01",
        to: "2026-05-31",
        workspaceTimezone: "UTC",
        entries: [],
      },
    });
    expect(body.data.meta).toMatchObject({
      counts: { task: 0, project: 0, routine_run: 0, form_instance: 0, page: 0, calendar_event: 0 },
      subCalendars: [],
    });
  });

  it("propagates workspaceTimezone from the Workspace.timezone column", async () => {
    const tzApp = buildApp({
      member: { role: "MEMBER", isActive: true },
      workspaceTimezone: "Asia/Riyadh",
    });
    await tzApp.ready();
    const r = await tzApp.inject({
      method: "GET",
      url: "/workspaces/ws1/calendar/range?from=2026-05-01&to=2026-05-31",
      headers: { "x-test-user": "u1" },
    });
    expect(r.json().data.workspaceTimezone).toBe("Asia/Riyadh");
  });

  it("accepts a sources subset", async () => {
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/calendar/range?from=2026-05-01&to=2026-05-31&sources=task,project",
      headers: { "x-test-user": "u1" },
    });
    expect(r.statusCode).toBe(200);
  });
});
