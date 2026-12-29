import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { isServiceError } from "../lib/service-result.js";
import * as svc from "../services/process-checklist.service.js";
import { workspaceGuard } from "../lib/workspace-guard.js";

const ItemInputSchema = z.object({
  clientId: z.string().min(1),
  parentClientId: z.string().nullable().optional(),
  position: z.number().int().nonnegative().optional(),
  title: z.string().min(1).max(500),
  description: z.string().max(5000).nullable().optional(),
  assigneeId: z.string().nullable().optional(),
  durationHours: z.number().int().min(0).max(8760).nullable().optional(),
  dependsOn: z.array(z.string()).optional(),
});

const CreateTemplateSchema = z.object({
  name: z.string().min(1).max(200),
  description: z.string().max(2000).nullable().optional(),
  items: z.array(ItemInputSchema).max(500).default([]),
});

const UpdateTemplateSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  description: z.string().max(2000).nullable().optional(),
  isActive: z.boolean().optional(),
  archive: z.boolean().optional(),
  items: z.array(ItemInputSchema).max(500).optional(),
});

const StartRunSchema = z.object({
  sourceFormProcessInstanceId: z.string().nullable().optional(),
  sourceNodeRef: z.string().nullable().optional(),
});

const SetItemStatusSchema = z.object({
  status: z.enum(["in_progress", "completed", "skipped"]),
});

function statusFor(code: string): number {
  if (code === "FORBIDDEN") return 403;
  if (code === "NOT_FOUND") return 404;
  if (code === "BAD_REQUEST") return 400;
  return 500;
}

export default async function processChecklistsRoute(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before EVERY route in this plugin ────────────────
  //
  // Authenticating the caller is not authorising the request (spec 078,
  // contracts/access-control.md §2): checklist templates, runs and run items
  // are looked up by URL id, so without this a signed-in stranger could read
  // and edit another workspace's checklists by id. Resolvers for these models
  // live in the checklist service (they are absent from lib/workspace-guard.ts).
  //
  // Rights (§2a): read view_processes; template writes edit_processes,
  // deleting one delete_processes, both of the maker of the checklist (the
  // services keep their stricter existing admin/owner rule as the backstop);
  // start a run trigger_processes.
  //
  // Spec 078 T225 — setting a run-item status has NO capability right here:
  // the item's own assignee may act on it without `act_on_process_stages`
  // (the same rule process steps apply in requireStageActor), and the plugin
  // guard cannot see the item to apply that. The route stays member-class —
  // the guard still 404s strangers — and process-checklist.service
  // .setRunItemStatus enforces the compound rule (assignee, else the scoped
  // capability).
  //
  // The sourceFormProcessInstanceId on the run-start route travels in the BODY
  // and is invisible here — startRun validates it against the template's
  // workspace (404 when it names another workspace's instance).
  fastify.addHook("preHandler", workspaceGuard({
    resolvers: {
      templateId: svc.resolveChecklistTemplate,
      runId: svc.resolveChecklistRun,
      runItemId: svc.resolveChecklistRunItem,
    },
    rights: {
      "GET /workspaces/:workspaceId/process-checklists": { capability: "view_processes" },
      "POST /workspaces/:workspaceId/process-checklists": { capability: "edit_processes", anyReach: "makes something new" },
      "GET /process-checklists/:templateId": { capability: "view_processes" },
      "PATCH /process-checklists/:templateId": { capability: "edit_processes", ofOwner: true },
      "DELETE /process-checklists/:templateId": { capability: "delete_processes", ofOwner: true },
      "POST /process-checklists/:templateId/runs": { capability: "trigger_processes" },
      "GET /workspaces/:workspaceId/process-checklist-runs": { capability: "view_processes" },
      "GET /process-checklist-runs/:runId": { capability: "view_processes" },
      // "PATCH /process-checklist-run-items/:runItemId/status" — no guard
      // right (T225): the assignee-without-capability rule lives in the
      // service, which owns the item context.
    },
  }));

  // ─── Templates ───────────────────────────────────────────

  fastify.get<{
    Params: { workspaceId: string };
    Querystring: { includeArchived?: string };
  }>("/workspaces/:workspaceId/process-checklists", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const includeArchived = request.query.includeArchived === "true";
    const result = await svc.listTemplates(fastify.prisma, request.params.workspaceId, request.user.id, { includeArchived });
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/process-checklists",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(CreateTemplateSchema, request.body);
      const result = await svc.createTemplate(fastify.prisma, {
        workspaceId: request.params.workspaceId,
        createdById: request.user.id,
        name: data.name,
        description: data.description ?? null,
        items: data.items as svc.ChecklistItemInput[],
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { templateId: string } }>(
    "/process-checklists/:templateId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await svc.getTemplate(fastify.prisma, request.params.templateId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.patch<{ Params: { templateId: string } }>(
    "/process-checklists/:templateId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateTemplateSchema, request.body);
      const result = await svc.updateTemplate(fastify.prisma, request.user.id, {
        templateId: request.params.templateId,
        name: data.name,
        description: data.description ?? undefined,
        isActive: data.isActive,
        archivedAt: data.archive === true ? new Date() : data.archive === false ? null : undefined,
        items: data.items as svc.ChecklistItemInput[] | undefined,
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { templateId: string } }>(
    "/process-checklists/:templateId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await svc.deleteTemplate(fastify.prisma, request.params.templateId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(204).send();
    },
  );

  // ─── Runs ────────────────────────────────────────────────

  fastify.post<{ Params: { templateId: string } }>(
    "/process-checklists/:templateId/runs",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(StartRunSchema, request.body ?? {});
      const result = await svc.startRun(fastify.prisma, {
        templateId: request.params.templateId,
        startedById: request.user.id,
        sourceFormProcessInstanceId: data.sourceFormProcessInstanceId ?? null,
        sourceNodeRef: data.sourceNodeRef ?? null,
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{
    Params: { workspaceId: string };
    Querystring: { templateId?: string; status?: string };
  }>("/workspaces/:workspaceId/process-checklist-runs", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await svc.listRuns(fastify.prisma, request.params.workspaceId, request.user.id, {
      ...(request.query.templateId ? { templateId: request.query.templateId } : {}),
      ...(request.query.status ? { status: request.query.status } : {}),
    });
    if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  fastify.get<{ Params: { runId: string } }>(
    "/process-checklist-runs/:runId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await svc.getRun(fastify.prisma, request.params.runId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.patch<{ Params: { runItemId: string } }>(
    "/process-checklist-run-items/:runItemId/status",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(SetItemStatusSchema, request.body);
      const result = await svc.setRunItemStatus(fastify.prisma, {
        runItemId: request.params.runItemId,
        actorUserId: request.user.id,
        nextStatus: data.status,
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
