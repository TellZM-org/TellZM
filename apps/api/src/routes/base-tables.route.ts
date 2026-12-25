import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import {
  workspaceGuard,
  resolveBaseTable,
  resolveBaseTableAnyState,
} from "../lib/workspace-guard.js";
import { spaceStructureGuard } from "../lib/space-structure-guard.js";
import { openTableIds, tableInUrlOpens } from "../services/base/table-access.js";
import * as tableService from "../services/base/base-table.service.js";

const CreateTableSchema = z.object({
  name: z.string().min(1).max(80),
  icon: z.string().max(40).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
});

const UpdateTableSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  icon: z.string().max(40).nullable().optional(),
  description: z.string().max(2000).nullable().optional(),
  primaryFieldId: z.string().min(1).optional(),
  assignedToCompanyId: z.string().nullable().optional(),
});

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "NAME_CONFLICT") return 409;
  if (code === "EXPIRED") return 410;
  if (code === "VALIDATION") return 400;
  return 400;
}

export default async function baseTablesRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before every member-class route in this plugin ───
  //
  // Authenticating the caller is not authorising the request (spec 078,
  // contracts/access-control.md §2): tables are looked up by URL id, so without
  // this a signed-in stranger could read, rename, delete and restore another
  // workspace's tables by id. One plugin-level preHandler resolves
  // table → workspace (or the :workspaceId param where no table is addressed),
  // requires an ACTIVE membership (404 to strangers — the same body as a
  // missing id), then checks the route's right from §2a: writes are
  // member-or-above (guests refused), table delete is workspace admin/owner.
  //
  // `except` — the restore route resolves its table in AnyState (the plugin
  // resolver 404s soft-deleted rows, so a legitimate member could never reach
  // the route it exists for); it carries its own route-level guard below.
  //
  // `assignedToCompanyId` on PATCH names a destination company in the BODY —
  // not visible here; updateTable checks the caller's role in THAT company.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { tableId: resolveBaseTable },
      opens: tableInUrlOpens,
      rights: {
        "POST /workspaces/:workspaceId/base-tables": { minRole: "MEMBER" },
        "PATCH /base-tables/:tableId": { minRole: "MEMBER" },
        "DELETE /base-tables/:tableId": { minRole: "ADMIN" },
      },
      except: ["POST /base-tables/:tableId/restore"],
    }),
  );
  fastify.addHook("preHandler", spaceStructureGuard);

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/base-tables",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await tableService.listTables(fastify.prisma, request.user.id, request.params.workspaceId);
      if (isServiceError(result)) return reply.status(400).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { tableId: string } }>("/base-tables/:tableId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await tableService.getTable(fastify.prisma, request.params.tableId);
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/base-tables",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateTableSchema, request.body);
      const result = await tableService.createTable(fastify.prisma, {
        workspaceId: request.params.workspaceId,
        name: data.name,
        icon: data.icon ?? null,
        description: data.description ?? null,
        createdById: request.user.id,
      });
      if (isPlanError(result)) return sendPlanError(reply, result);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      fastify.socketService?.emitToWorkspace(
        request.params.workspaceId,
        "base:table_updated",
        { workspaceId: request.params.workspaceId, tableId: result.data.id },
      );
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { tableId: string } }>("/base-tables/:tableId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(UpdateTableSchema, request.body);
    const result = await tableService.updateTable(
      fastify.prisma,
      request.params.tableId,
      data,
      request.user.id,
    );
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    fastify.socketService?.emitToWorkspace(
      result.data.workspaceId,
      "base:table_updated",
      { workspaceId: result.data.workspaceId, tableId: result.data.id },
    );
    return reply.send(success(result.data));
  });

  fastify.delete<{ Params: { tableId: string } }>("/base-tables/:tableId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await tableService.deleteTable(fastify.prisma, request.params.tableId);
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    fastify.socketService?.emitToWorkspace(
      result.data.workspaceId,
      "base:table_deleted",
      { workspaceId: result.data.workspaceId, tableId: result.data.tableId },
    );
    return reply.status(204).send();
  });

  fastify.post<{ Params: { tableId: string } }>(
    "/base-tables/:tableId/restore",
    {
      // Route-level guard with the AnyState resolver — see the plugin guard's
      // `except` note. Restore is workspace admin/owner (§2a).
      preHandler: workspaceGuard({
        resolvers: { tableId: resolveBaseTableAnyState },
        opens: tableInUrlOpens,
        rights: { "POST /base-tables/:tableId/restore": { minRole: "ADMIN" } },
      }),
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await tableService.restoreTable(fastify.prisma, request.params.tableId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      fastify.socketService?.emitToWorkspace(
        result.data.workspaceId,
        "base:table_updated",
        { workspaceId: result.data.workspaceId, tableId: result.data.id },
      );
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/base-tables/system-fields — get inverse relation fields from system tables
  fastify.get<{ Params: { workspaceId: string }; Querystring: { entityType?: string } }>(
    "/workspaces/:workspaceId/base-tables/system-fields",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const entityType = request.query.entityType;
      if (!entityType) return reply.send(success([]));
      const systemTableName = `__system_${entityType}s`;
      const systemTable = await fastify.prisma.baseTable.findFirst({
        where: { name: systemTableName, workspaceId: request.params.workspaceId, deletedAt: null },
      });
      if (!systemTable) return reply.send(success([]));
      const fields = await fastify.prisma.baseField.findMany({
        where: { tableId: systemTable.id, deletedAt: null, type: "relation" },
        orderBy: { position: "asc" },
      });
      // A task has a relation to a table: the field is not shown to somebody for whom that table is closed.
      const targetOf = (field: (typeof fields)[number]) => (field.config as { targetTableId?: string } | null)?.targetTableId;
      const open = await openTableIds(fastify.prisma, request.user.id, fields.flatMap((field) => targetOf(field) ?? []));
      return reply.send(success(fields.filter((field) => open.has(targetOf(field) ?? ""))));
    },
  );
}
