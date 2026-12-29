import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import {
  workspaceGuard,
  resolveBaseTable,
  resolveBaseField,
  resolveBaseFieldAnyState,
} from "../lib/workspace-guard.js";
import { spaceStructureGuard } from "../lib/space-structure-guard.js";
import * as fieldService from "../services/base/base-field.service.js";
import { tableInUrlOpens } from "../services/base/table-access.js";
import type { FieldType, FieldTypeConfig } from "@axon/shared-types";

const FieldTypeEnum = z.enum([
  "text",
  "long_text",
  "rich_text",
  "number",
  "date",
  "datetime",
  "checkbox",
  "select",
  "multi_select",
  "user",
  "attachment",
  "relation",
  "checklist",
  "url",
  "email",
  "formula",
]);

const CreateFieldSchema = z.object({
  name: z.string().min(1).max(80),
  type: FieldTypeEnum,
  config: z.record(z.string(), z.unknown()),
});

const UpdateFieldSchema = z.object({
  name: z.string().min(1).max(80).optional(),
  position: z.number().int().min(0).optional(),
  type: FieldTypeEnum.optional(),
  config: z.record(z.string(), z.unknown()).optional(),
  confirm: z.boolean().optional(),
});

const ReorderSchema = z.object({
  fieldIds: z.array(z.string().min(1)).min(1),
});

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "NAME_CONFLICT") return 409;
  if (code === "PRIMARY_REQUIRED") return 409;
  if (code === "EXPIRED") return 410;
  return 400;
}

export default async function baseFieldsRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before every member-class route in this plugin ───
  //
  // Authenticating the caller is not authorising the request (spec 078,
  // contracts/access-control.md §2): fields are looked up by URL id through
  // their table, so without this a signed-in stranger could rename, retype,
  // reorder and delete another workspace's fields by id (retyping destroys
  // data). One plugin-level preHandler resolves table → workspace /
  // field → table → workspace, requires an ACTIVE membership (404 to
  // strangers — the same body as a missing id), then checks the route's right
  // from §2a: writes are member-or-above (guests refused).
  //
  // `except` — the restore route resolves its field in AnyState (the plugin
  // resolver 404s soft-deleted rows, so a legitimate member could never reach
  // the route it exists for); it carries its own route-level guard below.
  //
  // A relation field's `config.targetTableId` and a linked select's
  // `config.sourceTableId` name another table in the BODY — not visible here;
  // base-field.service refuses targets from another workspace.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { tableId: resolveBaseTable, fieldId: resolveBaseField },
      opens: tableInUrlOpens,
      rights: {
        "POST /base-tables/:tableId/fields": { minRole: "MEMBER" },
        "PATCH /base-fields/:fieldId": { minRole: "MEMBER" },
        "POST /base-tables/:tableId/fields/reorder": { minRole: "MEMBER" },
        "DELETE /base-fields/:fieldId": { minRole: "MEMBER" },
      },
      except: ["POST /base-fields/:fieldId/restore"],
    }),
  );
  fastify.addHook("preHandler", spaceStructureGuard);

  fastify.post<{ Params: { tableId: string } }>(
    "/base-tables/:tableId/fields",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateFieldSchema, request.body);
      const result = await fieldService.createField(fastify.prisma, request.params.tableId, {
        name: data.name,
        type: data.type as FieldType,
        config: data.config as unknown as FieldTypeConfig,
      }, request.user.id);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));

      const table = await fastify.prisma.baseTable.findUnique({
        where: { id: request.params.tableId },
        select: { workspaceId: true },
      });
      if (table) {
        fastify.socketService?.emitToWorkspace(table.workspaceId, "base:field_updated", {
          workspaceId: table.workspaceId,
          tableId: request.params.tableId,
          fieldId: result.data.id,
        });
      }
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { fieldId: string } }>("/base-fields/:fieldId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const data = validate(UpdateFieldSchema, request.body);
    const result = await fieldService.updateField(fastify.prisma, request.params.fieldId, {
      name: data.name,
      position: data.position,
      type: data.type as FieldType | undefined,
      config: data.config as unknown as FieldTypeConfig | undefined,
      confirm: data.confirm,
    });
    if (isServiceError(result))
      return reply.status(statusFor(result.error)).send(error(result.error, result.message));

    if (!result.data.dryRun) {
      const field = result.data.field;
      const table = await fastify.prisma.baseTable.findUnique({
        where: { id: field.tableId },
        select: { workspaceId: true },
      });
      if (table) {
        fastify.socketService?.emitToWorkspace(table.workspaceId, "base:field_updated", {
          workspaceId: table.workspaceId,
          tableId: field.tableId,
          fieldId: field.id,
        });
      }
    }
    return reply.send(success(result.data));
  });

  fastify.post<{ Params: { tableId: string } }>(
    "/base-tables/:tableId/fields/reorder",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(ReorderSchema, request.body);
      const result = await fieldService.reorderFields(
        fastify.prisma,
        request.params.tableId,
        data.fieldIds,
      );
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      const table = await fastify.prisma.baseTable.findUnique({
        where: { id: request.params.tableId },
        include: { fields: { where: { deletedAt: null }, orderBy: { position: "asc" } } },
      });
      if (table) {
        fastify.socketService?.emitToWorkspace(table.workspaceId, "base:table_updated", {
          workspaceId: table.workspaceId,
          tableId: table.id,
        });
      }
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { fieldId: string } }>(
    "/base-fields/:fieldId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await fieldService.deleteField(fastify.prisma, request.params.fieldId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      const table = await fastify.prisma.baseTable.findUnique({
        where: { id: result.data.tableId },
        select: { workspaceId: true },
      });
      if (table) {
        fastify.socketService?.emitToWorkspace(table.workspaceId, "base:field_updated", {
          workspaceId: table.workspaceId,
          tableId: result.data.tableId,
          fieldId: result.data.fieldId,
          deleted: true,
        });
      }
      return reply.status(204).send();
    },
  );

  fastify.post<{ Params: { fieldId: string } }>(
    "/base-fields/:fieldId/restore",
    {
      // Route-level guard with the AnyState resolver — see the plugin guard's
      // `except` note. Restore is a write: member-or-above (§2a).
      preHandler: [
        workspaceGuard({
          resolvers: { fieldId: resolveBaseFieldAnyState },
          opens: tableInUrlOpens,
          rights: { "POST /base-fields/:fieldId/restore": { minRole: "MEMBER" } },
        }),
        spaceStructureGuard,
      ],
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await fieldService.restoreField(fastify.prisma, request.params.fieldId);
      if (isServiceError(result))
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      const table = await fastify.prisma.baseTable.findUnique({
        where: { id: result.data.tableId },
        select: { workspaceId: true },
      });
      if (table) {
        fastify.socketService?.emitToWorkspace(table.workspaceId, "base:field_updated", {
          workspaceId: table.workspaceId,
          tableId: result.data.tableId,
          fieldId: result.data.id,
        });
      }
      return reply.send(success(result.data));
    },
  );
}
