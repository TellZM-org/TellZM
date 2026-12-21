import type { FastifyInstance } from "fastify";
import {
  AdminUpdateUserSchema,
  AdminUpdateWorkspaceSchema,
  UpdateSystemSettingsSchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import * as adminService from "../services/admin.service.js";
import * as statsService from "../services/mcp/stats.service.js";
export default async function adminRoute(fastify: FastifyInstance) {
  // All admin routes require system admin
  fastify.addHook("preHandler", fastify.requireAdmin);

  // GET /admin/stats
  fastify.get("/admin/stats", async (_request, reply) => {
    const result = await adminService.getStats(fastify.prisma);
    return reply.send(success(result.data));
  });

  // GET /admin/users
  fastify.get<{
    Querystring: { search?: string; limit?: string; offset?: string };
  }>("/admin/users", async (request, reply) => {
    const { search, limit, offset } = request.query;
    const parsedLimit = limit ? Number(limit) : 50;
    const parsedOffset = offset ? Number(offset) : 0;
    const result = await adminService.listUsers(fastify.prisma, {
      search,
      limit: parsedLimit,
      offset: parsedOffset,
    });
    return reply.send(success({
      users: result.data,
      meta: result.meta,
    }));
  });

  // PATCH /admin/users/:userId
  fastify.patch<{ Params: { userId: string } }>("/admin/users/:userId", async (request, reply) => {
    const data = validate(AdminUpdateUserSchema, request.body);
    const result = await adminService.updateUser(fastify.prisma, request.params.userId, data);

    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : result.error === "LAST_ADMIN" ? 409 : 400;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // GET /admin/workspaces
  fastify.get<{
    Querystring: { search?: string; plan?: string; limit?: string; offset?: string };
  }>("/admin/workspaces", async (request, reply) => {
    const { search, plan, limit, offset } = request.query;
    const parsedLimit = limit ? Number(limit) : 50;
    const parsedOffset = offset ? Number(offset) : 0;
    const result = await adminService.listWorkspaces(fastify.prisma, {
      search,
      plan,
      limit: parsedLimit,
      offset: parsedOffset,
    });
    return reply.send(success({
      workspaces: result.data,
      meta: result.meta,
    }));
  });

  // PATCH /admin/workspaces/:workspaceId
  fastify.patch<{ Params: { workspaceId: string } }>("/admin/workspaces/:workspaceId", async (request, reply) => {
    const data = validate(AdminUpdateWorkspaceSchema, request.body);
    const result = await adminService.updateWorkspace(fastify.prisma, request.params.workspaceId, data);

    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 400;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // GET /admin/settings
  fastify.get("/admin/settings", async (_request, reply) => {
    const result = await adminService.getSettings(fastify.prisma);
    return reply.send(success(result.data));
  });

  // PUT /admin/settings
  fastify.post("/admin/settings", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(UpdateSystemSettingsSchema, request.body);
    const result = await adminService.upsertSetting(fastify.prisma, data.key, data.value, request.user.id);

    if (isServiceError(result)) {
      return reply.status(400).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // ─── MCP audit dashboard ────────────────────────────────────

  // GET /admin/mcp/audit — paginated tool invocation log with filters
  fastify.get<{
    Querystring: {
      connectionId?: string;
      userId?: string;
      workspaceId?: string;
      vendor?: string;
      toolName?: string;
      resultStatus?: string;
      limit?: string;
      cursor?: string; // ISO datetime of the oldest row seen so far
    };
  }>("/admin/mcp/audit", async (request, reply) => {
    const q = request.query;
    const limit = Math.min(Number.parseInt(q.limit ?? "100", 10) || 100, 500);
    const where: Record<string, unknown> = {};
    if (q.connectionId) where["connectionId"] = q.connectionId;
    if (q.userId) where["userId"] = q.userId;
    if (q.workspaceId) where["workspaceId"] = q.workspaceId;
    if (q.vendor) where["assistantVendor"] = q.vendor;
    if (q.toolName) where["toolName"] = q.toolName;
    if (q.resultStatus) where["resultStatus"] = q.resultStatus;
    if (q.cursor) {
      where["createdAt"] = { lt: new Date(q.cursor) };
    }

    const rows = await fastify.prisma.mCPToolInvocation.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit + 1,
      select: {
        id: true,
        connectionId: true,
        userId: true,
        workspaceId: true,
        assistantVendor: true,
        toolName: true,
        paramsSummary: true,
        resultStatus: true,
        errorCode: true,
        durationMs: true,
        createdAt: true,
      },
    });

    const hasMore = rows.length > limit;
    const page = rows.slice(0, limit);
    const nextCursor = hasMore ? page[page.length - 1]!.createdAt.toISOString() : null;

    // Hydrate user + workspace names in one round trip each
    const userIds = Array.from(new Set(page.map((r) => r.userId)));
    const workspaceIds = Array.from(new Set(page.map((r) => r.workspaceId)));
    const [users, workspaces] = await Promise.all([
      fastify.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true, email: true },
      }),
      fastify.prisma.workspace.findMany({
        where: { id: { in: workspaceIds } },
        select: { id: true, name: true, slug: true },
      }),
    ]);
    const userMap = new Map(users.map((u) => [u.id, u]));
    const wsMap = new Map(workspaces.map((w) => [w.id, w]));

    return reply.send(
      success({
        items: page.map((r) => ({
          id: r.id,
          connectionId: r.connectionId,
          user: userMap.get(r.userId) ?? { id: r.userId, name: null, email: null },
          workspace: wsMap.get(r.workspaceId) ?? { id: r.workspaceId, name: null, slug: null },
          assistantVendor: r.assistantVendor,
          toolName: r.toolName,
          paramsSummary: r.paramsSummary,
          resultStatus: r.resultStatus,
          errorCode: r.errorCode,
          durationMs: r.durationMs,
          createdAt: r.createdAt.toISOString(),
        })),
        nextCursor,
      }),
    );
  });

  // GET /admin/mcp/stats — top-level counters for the last 24h and 7d
  fastify.get("/admin/mcp/stats", async (_request, reply) => {
    const now = new Date();
    const oneDayAgo = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const sevenDaysAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);

    const [
      totalConnections,
      activeConnections,
      last24hCalls,
      last24hErrors,
      last7dCalls,
      byVendor,
      byTool,
      byStatus,
    ] = await Promise.all([
      fastify.prisma.assistantConnection.count(),
      fastify.prisma.assistantConnection.count({ where: { revokedAt: null } }),
      fastify.prisma.mCPToolInvocation.count({ where: { createdAt: { gte: oneDayAgo } } }),
      fastify.prisma.mCPToolInvocation.count({
        where: {
          createdAt: { gte: oneDayAgo },
          resultStatus: { not: "ok" },
        },
      }),
      fastify.prisma.mCPToolInvocation.count({ where: { createdAt: { gte: sevenDaysAgo } } }),
      fastify.prisma.mCPToolInvocation.groupBy({
        by: ["assistantVendor"],
        where: { createdAt: { gte: sevenDaysAgo } },
        _count: true,
        orderBy: { _count: { assistantVendor: "desc" } },
      }),
      fastify.prisma.mCPToolInvocation.groupBy({
        by: ["toolName"],
        where: { createdAt: { gte: sevenDaysAgo } },
        _count: true,
        orderBy: { _count: { toolName: "desc" } },
        take: 10,
      }),
      fastify.prisma.mCPToolInvocation.groupBy({
        by: ["resultStatus"],
        where: { createdAt: { gte: sevenDaysAgo } },
        _count: true,
      }),
    ]);

    return reply.send(
      success({
        totals: {
          totalConnections,
          activeConnections,
          last24hCalls,
          last24hErrors,
          last7dCalls,
        },
        byVendor: byVendor.map((v) => ({
          vendor: v.assistantVendor,
          count: v._count as unknown as number,
        })),
        byTool: byTool.map((t) => ({
          toolName: t.toolName,
          count: t._count as unknown as number,
        })),
        byStatus: byStatus.map((s) => ({
          status: s.resultStatus,
          count: s._count as unknown as number,
        })),
      }),
    );
  });

  // GET /admin/mcp/stats/overview — rich dashboard stats (feature 028)
  fastify.get<{
    Querystring: {
      range?: string;
      workspaceId?: string;
      vendor?: string;
      userId?: string;
    };
  }>("/admin/mcp/stats/overview", async (request, reply) => {
    const range = request.query.range;
    if (range !== "24h" && range !== "7d" && range !== "30d") {
      return reply
        .status(400)
        .send(error("VALIDATION", "range must be 24h, 7d, or 30d"));
    }
    const data = await statsService.getStatsOverview(fastify.prisma, {
      range,
      workspaceId: request.query.workspaceId || undefined,
      vendor: request.query.vendor || undefined,
      userId: request.query.userId || undefined,
    });
    return reply.send(success(data));
  });

  // GET /admin/mcp/stats/timeseries — per-status call volume over time (feature 028)
  fastify.get<{
    Querystring: {
      range?: string;
      workspaceId?: string;
      vendor?: string;
      userId?: string;
    };
  }>("/admin/mcp/stats/timeseries", async (request, reply) => {
    const range = request.query.range;
    if (range !== "24h" && range !== "7d" && range !== "30d") {
      return reply
        .status(400)
        .send(error("VALIDATION", "range must be 24h, 7d, or 30d"));
    }
    const data = await statsService.getStatsTimeseries(fastify.prisma, {
      range,
      workspaceId: request.query.workspaceId || undefined,
      vendor: request.query.vendor || undefined,
      userId: request.query.userId || undefined,
    });
    return reply.send(success(data));
  });
}
