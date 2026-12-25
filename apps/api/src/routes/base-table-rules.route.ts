import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import {
  workspaceGuard,
  resolveBaseTable,
} from "../lib/workspace-guard.js";
import { spaceStructureGuard } from "../lib/space-structure-guard.js";
import * as ruleService from "../services/base/base-table-rules.service.js";
import { tableInUrlOpens } from "../services/base/table-access.js";

const ConditionSchema = z.object({
  fieldId: z.string().min(1),
  op: z.enum([
    "equals",
    "not_equals",
    "is_empty",
    "is_not_empty",
    "contains",
    "gt",
    "lt",
  ]),
  value: z.unknown().optional(),
});

const ActionSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("set"), fieldId: z.string().min(1), value: z.unknown().optional() }),
  z.object({ type: z.literal("soft_delete") }),
]);

const CreateRuleSchema = z.object({
  name: z.string().min(1).max(200),
  trigger: z.enum(["created", "updated", "deleted"]),
  conditions: z.array(ConditionSchema).default([]),
  actions: z.array(ActionSchema).min(1),
});

const PatchRuleSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  trigger: z.enum(["created", "updated", "deleted"]).optional(),
  conditions: z.array(ConditionSchema).optional(),
  actions: z.array(ActionSchema).optional(),
  isActive: z.boolean().optional(),
});

export default async function baseTableRulesRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before every route in this plugin ────────────────
  //
  // Authenticating the caller is not authorising the request (spec 078,
  // contracts/access-control.md §2): rules are looked up by URL id, so without
  // this a signed-in stranger could read, plant, edit or delete another
  // workspace's rules — a planted rule edits or soft-deletes records on every
  // change. One plugin-level preHandler resolves table → workspace /
  // rule → workspace (the rule resolver also pins parentId to the rule's own
  // tableId, so a ruleId from another workspace is refused even though PATCH
  // and DELETE carry no table id), requires an ACTIVE membership (404 to
  // strangers — the same body as a missing id), then checks the route's right
  // from §2a: writes are member-or-above (guests refused).
  //
  // A rule action's `fieldId` arrives in the BODY — not visible here;
  // assertRuleFieldsInTable refuses fields that are not live fields of the
  // rule's own table.
  //
  // ruleId uses the service's AnyState resolver (lib/workspace-guard.ts has no
  // rule variant): DELETE is idempotent, so a member re-deleting an already
  // soft-deleted rule must keep its 2xx instead of the plain resolver's 404.
  fastify.addHook(
    "preHandler",
    workspaceGuard({
      resolvers: { tableId: resolveBaseTable, ruleId: ruleService.resolveBaseTableRuleAnyState },
      opens: tableInUrlOpens,
      rights: {
        "POST /base-tables/:tableId/rules": { minRole: "MEMBER" },
        "PATCH /base-table-rules/:ruleId": { minRole: "MEMBER" },
        "DELETE /base-table-rules/:ruleId": { minRole: "MEMBER" },
      },
    }),
  );
  fastify.addHook("preHandler", spaceStructureGuard);

  fastify.get<{ Params: { tableId: string } }>(
    "/base-tables/:tableId/rules",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const rules = await ruleService.listRules(fastify.prisma, request.params.tableId);
      return reply.send(success(rules));
    },
  );

  fastify.post<{ Params: { tableId: string } }>(
    "/base-tables/:tableId/rules",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateRuleSchema, request.body);
      // Rule actions/conditions arrive in the BODY — the guard only sees URL
      // params. Every referenced field must be a live field of THIS table;
      // anything else (another workspace's field, or another table's) is 404.
      const fieldErr = await ruleService.assertRuleFieldsInTable(fastify.prisma, request.params.tableId, {
        conditions: data.conditions,
        actions: data.actions,
      });
      if (fieldErr) return reply.status(404).send(error(fieldErr.error, fieldErr.message));
      const table = await fastify.prisma.baseTable.findUnique({
        where: { id: request.params.tableId },
        select: { workspaceId: true },
      });
      if (!table) return reply.status(404).send(error("NOT_FOUND", "Table not found"));
      const created = await ruleService.createRule(fastify.prisma, {
        tableId: request.params.tableId,
        workspaceId: table.workspaceId,
        name: data.name,
        trigger: data.trigger,
        conditions: data.conditions as Parameters<typeof ruleService.createRule>[1]["conditions"],
        actions: data.actions as Parameters<typeof ruleService.createRule>[1]["actions"],
        createdById: request.user.id,
      });
      return reply.status(201).send(success(created));
    },
  );

  fastify.patch<{ Params: { ruleId: string } }>(
    "/base-table-rules/:ruleId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(PatchRuleSchema, request.body);
      // Same body-borne check as create: an action/condition patch must only
      // reference live fields of the rule's own table.
      const fieldErr = await ruleService.assertRulePatchFields(fastify.prisma, request.params.ruleId, data);
      if (fieldErr) return reply.status(404).send(error(fieldErr.error, fieldErr.message));
      const updated = await ruleService.updateRule(
        fastify.prisma,
        request.params.ruleId,
        data as Parameters<typeof ruleService.updateRule>[2],
      );
      return reply.send(success(updated));
    },
  );

  fastify.delete<{ Params: { ruleId: string } }>(
    "/base-table-rules/:ruleId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      await ruleService.deleteRule(fastify.prisma, request.params.ruleId);
      return reply.status(204).send();
    },
  );
}
