/**
 * R23 / T112 — stop offering what does not run.
 *
 * The three report-schedule routes and the asynchronous page-export route
 * have no real workers behind them (the page-export processor still returns
 * fabricated URLs; report schedules have no delivery worker at all), so the
 * contract (api-changes.md §1) says they answer 410 NOT_AVAILABLE until the
 * workers exist. These cases pin that: an entitled member gets 410 with the
 * NOT_AVAILABLE code — and the page-export request must not create a
 * PageExportJob row. The neighbouring live routes (GET /reports/:reportId,
 * GET /export-jobs/:jobId) are kept as controls proving the harness itself
 * reaches the real handlers.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import reportsRoute from "../reports.route.js";
import wikiRoute from "../wiki.route.js";

let actingUserId = "";
let ownerId = "";
let workspaceId = "";
let reportId = "";
let pageId = "";

async function buildApp(): Promise<FastifyInstance> {
  const instance = Fastify({ logger: false });
  instance.decorate("prisma", prisma);
  instance.addHook("onRequest", async (request) => {
    request.user = actingUserId ? await prisma.user.findUnique({ where: { id: actingUserId } }) : null;
  });
  await instance.register(reportsRoute);
  await instance.register(wikiRoute);
  await instance.ready();
  return instance;
}

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildApp();
});

afterAll(async () => {
  await app.close();
});

beforeEach(async () => {
  // resetDb has already truncated (setup.ts global beforeEach).
  const owner = await prisma.user.create({
    data: { clerkId: `user_r23_owner_${Date.now()}`, email: "r23-owner@example.com", name: "R23 Owner" },
  });
  ownerId = owner.id;
  actingUserId = ownerId;
  const company = await prisma.company.create({
    data: { name: "R23 Co", slug: `r23-co-${Date.now()}` },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "R23 WS", slug: `r23-ws-${Date.now()}`, companyId: company.id },
  });
  workspaceId = workspace.id;
  const memberRole = await prisma.workspaceRole.create({
    data: {
      workspaceId,
      name: `R23 Member ${Date.now()}`,
      isBuiltIn: false,
      capabilities: BUILT_IN_ROLE_DEFAULTS.MEMBER.capabilities,
    },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId, userId: ownerId, role: "OWNER", roleId: memberRole.id, isActive: true },
  });
  const report = await prisma.report.create({
    data: { workspaceId, name: "R23 Report", createdById: ownerId },
  });
  reportId = report.id;
  const page = await prisma.page.create({
    data: { workspaceId, title: "R23 Page", ownerId },
  });
  pageId = page.id;
});

describe("report-schedule routes answer 410 NOT_AVAILABLE (R23)", () => {
  it("PUT /reports/:reportId/schedule — 410 for an entitled member, no row written", async () => {
    const res = await app.inject({
      method: "PUT",
      url: `/reports/${reportId}/schedule`,
      payload: { frequency: "weekly", enabled: true },
    });
    expect(res.statusCode).toBe(410);
    const body = res.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("NOT_AVAILABLE");
    expect(await prisma.reportSchedule.findUnique({ where: { reportId } })).toBeNull();
  });

  it("GET /reports/:reportId/schedule — 410 for an entitled member", async () => {
    const res = await app.inject({ method: "GET", url: `/reports/${reportId}/schedule` });
    expect(res.statusCode).toBe(410);
    expect(res.json().error.code).toBe("NOT_AVAILABLE");
  });

  it("DELETE /reports/:reportId/schedule — 410 for an entitled member", async () => {
    const res = await app.inject({ method: "DELETE", url: `/reports/${reportId}/schedule` });
    expect(res.statusCode).toBe(410);
    expect(res.json().error.code).toBe("NOT_AVAILABLE");
  });

  it("control — GET /reports/:reportId still answers 200 (the 410s are per-route)", async () => {
    const res = await app.inject({ method: "GET", url: `/reports/${reportId}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.id).toBe(reportId);
  });
});

describe("asynchronous page export answers 410 NOT_AVAILABLE (R23)", () => {
  it("POST /workspaces/:workspaceId/pages/:pageId/export — 410, no job row created", async () => {
    const before = await prisma.pageExportJob.count({ where: { workspaceId } });
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${workspaceId}/pages/${pageId}/export`,
      payload: { format: "pdf" },
    });
    expect(res.statusCode).toBe(410);
    const body = res.json();
    expect(body.success).toBe(false);
    expect(body.error.code).toBe("NOT_AVAILABLE");
    expect(await prisma.pageExportJob.count({ where: { workspaceId } })).toBe(before);
  });

  it("control — GET /export-jobs/:jobId stays live for the requester", async () => {
    const job = await prisma.pageExportJob.create({
      data: { pageId, workspaceId, userId: ownerId, format: "pdf", status: "pending" },
    });
    const res = await app.inject({ method: "GET", url: `/export-jobs/${job.id}` });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.id).toBe(job.id);
  });
});
