import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import type { FormProcessNodeDef } from "@axon/shared-types";
import * as templateService from "../services/form-process/template.service.js";
import * as engineService from "../services/form-process/engine.service.js";
import * as commentService from "../services/form-process/comment.service.js";
import { RUN_NAME_TEMPLATE, runName, runSearch } from "../services/form-process/run-projects.js";
import { getProjectAccess, type ProjectAccess } from "../services/project-access/index.js";
import {
  flattenInstancesForTable,
  flattenedToCsv,
} from "../services/form-process/instance-flatten.service.js";
import { success, error } from "../lib/response.js";
import { isServiceError, type DetailedError } from "../lib/service-result.js";
import { mintInternalToken } from "../lib/internal-token.js";
import { appUrl } from "../lib/public-urls.js";
import {
  workspaceGuard,
  resolveFormProcessTemplate,
  resolveFormProcessInstance,
} from "../lib/workspace-guard.js";
import { hasCapability } from "../services/permission-resolver.service.js";

function statusFor(code: string): number {
  switch (code) {
    case "NOT_FOUND": return 404;
    case "BAD_REQUEST": case "VALIDATION": return 400;
    case "FORBIDDEN": return 403;
    case "PREFILLS_PENDING": return 400;
    default: return 500;
  }
}

export default async function formProcessRoutes(fastify: FastifyInstance) {
  // ─── Tenancy guard — runs before every member-class route in this plugin ───
  //
  // Authenticating the caller is not authorising the request (spec 078,
  // contracts/access-control.md §2): templates and instances are looked up by
  // URL id, so without this a signed-in stranger could read, edit and delete
  // another workspace's processes by id. One plugin-level preHandler resolves
  // template → workspace / instance → workspace, requires an ACTIVE membership
  // (404 to strangers — the same body as a missing id), then checks the route's
  // right from §2a.
  //
  // `except` — not member-class here:
  //   • GET /me/form-process-instances  — self-scoped (caller's own memberships).
  //   • the five act-on-a-step routes   — §2a compound rule: member with
  //     `act_on_process_stages` OR the step's assigned participant (who may hold
  //     no membership at all), so the plugin-level membership guard would
  //     wrongly 404 them; engine.service.requireStageActor enforces the
  //     compound rule instead.
  //
  // Body/query ids (spec values, nodeRefs, ?templateId= on list/export) are not
  // visible here — the services scope them by the URL's workspace.
  fastify.addHook("preHandler", workspaceGuard({
    resolvers: {
      templateId: resolveFormProcessTemplate,
      instanceId: resolveFormProcessInstance,
    },
    rights: {
      "GET /workspaces/:workspaceId/form-process-templates": { capability: "view_processes" },
      "GET /form-process-templates/:templateId": { capability: "view_processes" },
      "POST /workspaces/:workspaceId/form-process-templates/from-spec": { capability: "create_processes" },
      "PATCH /form-process-templates/:templateId/from-spec": { capability: "edit_processes", ofOwner: true },
      "POST /form-process-templates/:templateId/publish": { capability: "manage_process_status", ofOwner: true },
      "POST /form-process-templates/:templateId/archive": { capability: "manage_process_status", ofOwner: true },
      "PATCH /form-process-templates/:templateId/status": { capability: "manage_process_status", ofOwner: true },
      "POST /form-process-templates/:templateId/clone": { capability: "create_processes" },
      "POST /form-process-templates/:templateId/nodes": { capability: "edit_processes", ofOwner: true },
      "PATCH /form-process-templates/:templateId/nodes/:nodeRef": { capability: "edit_processes", ofOwner: true },
      "DELETE /form-process-templates/:templateId/nodes/:nodeRef": { capability: "edit_processes", ofOwner: true },
      "POST /form-process-templates/:templateId/edges": { capability: "edit_processes", ofOwner: true },
      "DELETE /form-process-templates/:templateId/edges": { capability: "edit_processes", ofOwner: true },
      "GET /workspaces/:workspaceId/form-process-instances": { capability: "view_processes" },
      "GET /workspaces/:workspaceId/form-process-instances/export.csv": { capability: "view_processes" },
      "POST /form-process-templates/:templateId/trigger": { capability: "trigger_processes" },
      "POST /form-process-templates/:templateId/simulate": { capability: "view_processes" },
      "POST /form-process-instances/:instanceId/cancel": { capability: "manage_process_status", anyReach: "the service asks act_on_process_stages for the run itself (cancelInstanceBy)" },
      "GET /workspaces/:workspaceId/form-process-instances/:instanceId/document.pdf": { capability: "view_processes" },
    },
    except: [
      "GET /me/form-process-instances",
      "PATCH /form-process-instances/:instanceId/working-values",
      "POST /form-process-instances/:instanceId/actions/:actionType",
      "POST /form-process-instances/:instanceId/nodes/:nodeRef/accept-prefills",
      "POST /form-process-instances/:instanceId/nodes/:nodeRef/submit",
      "POST /form-process-instances/:instanceId/reject",
    ],
  }));

  // ─── Template CRUD ──────────────────────────────────────────

  fastify.get<{ Params: { workspaceId: string }; Querystring: Record<string, string | undefined> }>(
    "/workspaces/:workspaceId/form-process-templates",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.listTemplates(fastify.prisma, request.params.workspaceId, { status: request.query.status });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { templateId: string } }>(
    "/form-process-templates/:templateId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.getTemplate(fastify.prisma, request.params.templateId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { workspaceId: string }; Body: Record<string, unknown> }>(
    "/workspaces/:workspaceId/form-process-templates/from-spec",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.createFromSpec(
        fastify.prisma, request.params.workspaceId, request.user.id,
        request.body.spec as any, request.body.dryRun === true,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { templateId: string }; Body: Record<string, unknown> }>(
    "/form-process-templates/:templateId/from-spec",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.updateFromSpec(
        fastify.prisma, request.params.templateId, request.user.id, request.body.spec as any, request.body.dryRun === true,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { templateId: string } }>(
    "/form-process-templates/:templateId/publish",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.publishTemplate(fastify.prisma, request.params.templateId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { templateId: string } }>(
    "/form-process-templates/:templateId/archive",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.archiveTemplate(fastify.prisma, request.params.templateId);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Generic status setter — supports DRAFT ⇄ PUBLISHED ⇄ ARCHIVED transitions.
  fastify.patch<{
    Params: { templateId: string };
    Body: { status: "DRAFT" | "PUBLISHED" | "ARCHIVED" };
  }>(
    "/form-process-templates/:templateId/status",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const newStatus = request.body?.status;
      if (!newStatus) return reply.status(400).send(error("BAD_REQUEST", "status is required"));
      const result = await templateService.setStatus(fastify.prisma, request.params.templateId, newStatus);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Clone a template into a new DRAFT — works regardless of source status.
  fastify.post<{
    Params: { templateId: string };
    Body: { name?: string; nameAr?: string };
  }>(
    "/form-process-templates/:templateId/clone",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.cloneTemplate(
        fastify.prisma,
        request.params.templateId,
        request.user.id,
        request.body ?? {},
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // Granular node/edge CRUD
  fastify.post<{ Params: { templateId: string }; Body: Record<string, unknown> }>(
    "/form-process-templates/:templateId/nodes",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.addNode(fastify.prisma, request.params.templateId, request.user.id, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.patch<{ Params: { templateId: string; nodeRef: string }; Body: Record<string, unknown> }>(
    "/form-process-templates/:templateId/nodes/:nodeRef",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.updateNode(
        fastify.prisma, request.params.templateId, request.params.nodeRef, request.user.id, request.body as any,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.delete<{ Params: { templateId: string; nodeRef: string } }>(
    "/form-process-templates/:templateId/nodes/:nodeRef",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.deleteNode(fastify.prisma, request.params.templateId, request.params.nodeRef);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { templateId: string }; Body: Record<string, unknown> }>(
    "/form-process-templates/:templateId/edges",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.addEdge(fastify.prisma, request.params.templateId, request.body as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.delete<{ Params: { templateId: string }; Body: { fromRef: string; toRef: string } }>(
    "/form-process-templates/:templateId/edges",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await templateService.deleteEdge(fastify.prisma, request.params.templateId, request.body.fromRef, request.body.toRef);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Instance Lifecycle ─────────────────────────────────────

  fastify.get<{
    Params: { workspaceId: string };
    Querystring: Record<string, string | undefined>;
  }>(
    "/workspaces/:workspaceId/form-process-instances",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const assigneeId = q.assigneeId === "me" ? request.user.id : q.assigneeId;
      const statuses = q.statuses
        ? q.statuses.split(",").map((s) => s.trim()).filter(Boolean)
        : undefined;

      // PR-O Phase C: ?format=table returns the flattened cross-instance grid
      // shape (frozen + master + per-stage columns + row-per-instance) used by
      // the InstanceTable component. The default shape is unchanged.
      if (q.format === "table") {
        const result = await flattenInstancesForTable(
          fastify.prisma,
          request.params.workspaceId,
          request.user.id,
          {
            templateId: q.templateId,
            statuses,
            search: q.search,
            assigneeId,
          },
        );
        if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
        return reply.send(success(result.data));
      }

      const involvingUserId = q.involvingUserId === "me" ? request.user.id : q.involvingUserId;
      const result = await engineService.listInstances(fastify.prisma, request.params.workspaceId, request.user.id, {
        templateId: q.templateId,
        status: q.status,
        statuses,
        search: q.search,
        assigneeId,
        involvingUserId,
        triggeredAfter: q.triggeredAfter,
        triggeredBefore: q.triggeredBefore,
        limit: q.limit ? Number(q.limit) : undefined,
        cursor: q.cursor,
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── CSV export of the flattened tabular view (PR-O Phase C) ─────
  // Two header rows: row 1 carries stable column keys (so re-import or
  // programmatic consumption is possible without label collisions); row 2
  // carries the human-readable labels. Hard-capped at 1000 instances per
  // export — the truncated count is surfaced via the X-Instance-Count and
  // X-Instance-Truncated headers so the UI can warn the user.
  fastify.get<{
    Params: { workspaceId: string };
    Querystring: Record<string, string | undefined>;
  }>(
    "/workspaces/:workspaceId/form-process-instances/export.csv",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const q = request.query;
      const assigneeId = q.assigneeId === "me" ? request.user.id : q.assigneeId;
      const statuses = q.statuses
        ? q.statuses.split(",").map((s) => s.trim()).filter(Boolean)
        : undefined;
      const ids = q.ids
        ? q.ids.split(",").map((s) => s.trim()).filter(Boolean)
        : undefined;

      const result = await flattenInstancesForTable(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        {
          templateId: q.templateId,
          statuses,
          search: q.search,
          assigneeId,
          ids,
          limit: 1000,
        },
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));

      const csv = flattenedToCsv(result.data);
      const filename = q.templateId
        ? `instances-${q.templateId.slice(-8)}-${new Date().toISOString().slice(0, 10)}.csv`
        : `instances-${new Date().toISOString().slice(0, 10)}.csv`;

      reply.header("Content-Type", "text/csv; charset=utf-8");
      reply.header("Content-Disposition", `attachment; filename="${filename}"`);
      reply.header("X-Instance-Count", String(result.data.total));
      if (result.data.truncated) {
        reply.header("X-Instance-Truncated", "true");
      }
      return reply.send(csv);
    },
  );

  // Cross-workspace search aggregator. Backs the Cmd+K palette, which runs at
  // the app-shell layer and doesn't have a workspace context. Returns instances
  // across every workspace the caller belongs to, capped tight (default 5).
  fastify.get<{
    Querystring: { search?: string; limit?: string; assigneeId?: string };
  }>("/me/form-process-instances", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const memberships = await fastify.prisma.workspaceMember.findMany({
      where: { userId: request.user.id, isActive: true, workspace: { deletedAt: null } },
      select: { workspaceId: true },
    });
    // Spec 078 T223 + T251: a workspace where the caller holds view_processes
    // contributes all of its instances; a workspace where they don't (a guest
    // can still be assigned a step) contributes exactly the instances where
    // the caller is assigned a step (activeAssigneeIds).
    if (memberships.length === 0) {
      return reply.send(success({ items: [], total: 0 }));
    }

    const q = request.query;
    const parsedLimit = Number(q.limit);
    const limit = Math.min(Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 5, 25);
    const assigneeId = q.assigneeId === "me" ? request.user.id : q.assigneeId;

    const search = q.search?.trim();
    const accessOf = new Map<string, ProjectAccess>();
    const workspaceScope: Prisma.FormProcessInstanceWhereInput[] = [];
    for (const { workspaceId } of memberships) {
      const access = await getProjectAccess(fastify.prisma, request.user.id, workspaceId);
      accessOf.set(workspaceId, access);
      const seesAll = await hasCapability(fastify.prisma, request.user.id, workspaceId, "view_processes");
      workspaceScope.push({
        workspaceId,
        ...(seesAll ? {} : { activeAssigneeIds: { has: request.user.id } }),
        ...(search ? { AND: runSearch(access, search) } : {}),
      });
    }
    const where: Prisma.FormProcessInstanceWhereInput = {
      OR: workspaceScope,
    };
    if (assigneeId) {
      where.activeAssigneeIds = { has: assigneeId };
    }

    const items = await fastify.prisma.formProcessInstance.findMany({
      where,
      orderBy: { triggeredAt: "desc" },
      take: limit,
      include: {
        template: { select: { ...RUN_NAME_TEMPLATE, nodes: true } },
        masterRecord: { select: { sourceEntityName: true } },
        workspace: { select: { slug: true } },
      },
    });

    return reply.send(success({
      items: items.map((i) => {
        const nodes = (i.template.nodes as FormProcessNodeDef[]) ?? [];
        const activeRefs = i.activeNodeRefs as string[];
        const access = accessOf.get(i.workspaceId);
        return {
          id: i.id,
          status: i.status,
          masterName: access ? runName(access, i, i.masterRecord?.sourceEntityName ?? "Untitled") : i.template.name,
          templateName: i.template.name,
          workspaceSlug: i.workspace.slug,
          activeStageLabels: activeRefs
            .map((ref) => nodes.find((n) => n.ref === ref)?.label)
            .filter((l): l is string => Boolean(l)),
        };
      }),
      total: items.length,
    }));
  });

  fastify.get<{ Params: { instanceId: string } }>(
    "/form-process-instances/:instanceId",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // view_processes, or a step held in this process (spec 078 T251).
      const refusal = await engineService.requireInstanceReader(fastify.prisma, request.params.instanceId, request.user.id);
      if (refusal) return reply.status(statusFor(refusal.error)).send(error(refusal.error, refusal.message));
      await engineService.clearIsNewIfViewerAssignee(fastify.prisma, request.params.instanceId, request.user.id);
      const result = await engineService.getInstance(fastify.prisma, request.params.instanceId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Feature 054 — Resume a REJECTED instance (process owner only).
  fastify.post<{ Params: { instanceId: string } }>(
    "/form-process-instances/:instanceId/resume",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await engineService.resumeRejected(
        fastify.prisma,
        request.params.instanceId,
        request.user.id,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // Feature 054 — save working (un-submitted) values from the multi-stage
  // Process editor's single Save button.
  fastify.patch<{
    Params: { instanceId: string };
    Body: { values: Record<string, Record<string, unknown>> };
  }>(
    "/form-process-instances/:instanceId/working-values",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const values = (request.body?.values ?? {}) as Record<string, Record<string, unknown>>;
      const result = await engineService.setWorkingValues(
        fastify.prisma,
        request.params.instanceId,
        request.user.id,
        values,
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      }
      return reply.send(success(result.data));
    },
  );

  // Feature 054 — fire one of the five stage-button actions.
  fastify.post<{
    Params: { instanceId: string; actionType: string };
    Body: {
      nodeRef?: string;
      reason?: string;
      comment?: string;
      values?: Record<string, unknown>;
      submissionId?: string;
    };
  }>(
    "/form-process-instances/:instanceId/actions/:actionType",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { instanceId, actionType } = request.params;
      const validTypes = ["request", "review", "cancel", "reject", "complete"];
      if (!validTypes.includes(actionType)) {
        return reply.status(400).send(error("BAD_REQUEST", `Invalid actionType '${actionType}'`));
      }
      // Target node: explicit body.nodeRef OR the single active node — resolved
      // inside applyAction, which also carries the §2a compound right
      // (act_on_process_stages OR the step's assigned participant).
      const result = await engineService.applyAction(
        fastify.prisma,
        instanceId,
        request.body?.nodeRef,
        actionType as "request" | "review" | "cancel" | "reject" | "complete",
        request.user.id,
        request.body ?? {},
      );
      if (isServiceError(result)) {
        return reply.status(statusFor(result.error)).send(error(result.error, result.message, (result as DetailedError).details));
      }
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { templateId: string }; Body: Record<string, unknown> }>(
    "/form-process-templates/:templateId/trigger",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const values = (request.body.values ?? {}) as Record<string, unknown>;
      const incomplete = await engineService.refuseIncompleteStart(fastify.prisma, request.params.templateId, values);
      if (incomplete) return reply.status(400).send(error(incomplete.error, incomplete.message, incomplete.details));
      const result = await engineService.triggerInstance(fastify.prisma, request.params.templateId, request.user.id, values);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success(result.data));
    },
  );

  // Feature 053 — accept pre-fills carried from the trigger user's draft.
  fastify.post<{ Params: { instanceId: string; nodeRef: string } }>(
    "/form-process-instances/:instanceId/nodes/:nodeRef/accept-prefills",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await engineService.acceptPrefills(
        fastify.prisma,
        request.params.instanceId,
        request.params.nodeRef,
        request.user.id,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { instanceId: string; nodeRef: string }; Body: Record<string, unknown> }>(
    "/form-process-instances/:instanceId/nodes/:nodeRef/submit",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = request.body;
      const result = await engineService.submitStep(
        fastify.prisma, request.params.instanceId, request.params.nodeRef, request.user.id,
        body.submissionId as string, (body.values ?? {}) as Record<string, unknown>,
        typeof body.comment === "string" ? body.comment : undefined,
        { checkFields: true },
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message, (result as DetailedError).details));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { instanceId: string }; Body: { fromNodeRef: string; toNodeRef: string; comment?: string } }>(
    "/form-process-instances/:instanceId/reject",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await engineService.rejectStep(
        fastify.prisma, request.params.instanceId, request.body.fromNodeRef, request.body.toNodeRef, request.user.id, request.body.comment,
      );
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { instanceId: string } }>(
    "/form-process-instances/:instanceId/cancel",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await engineService.cancelInstanceBy(fastify.prisma, request.params.instanceId, request.user.id);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // Simulate
  fastify.post<{ Params: { templateId: string }; Body: { steps: unknown[] } }>(
    "/form-process-templates/:templateId/simulate",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await engineService.simulateRun(fastify.prisma, request.params.templateId, request.body.steps as any);
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── Instance PDF export (PR-O Phase B) ─────────────────────
  //
  // Spawns a Playwright headless Chromium, navigates it to the Next.js
  // `/internal/print/instance/:id` route (which renders the canonical
  // InstanceDocument component), and captures the rendered DOM as PDF.
  //
  // Auth: the caller authenticates via the normal Clerk Bearer token. We
  // mint a short-lived internal token bound to userId+instanceId and pass
  // it to the print page via `?token=`; the print page uses it to fetch
  // the instance from the API. The token expires after 60 seconds and is
  // bound to a single resource id.
  fastify.get<{
    Params: { workspaceId: string; instanceId: string };
    Querystring: { include?: string };
  }>(
    "/workspaces/:workspaceId/form-process-instances/:instanceId/document.pdf",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

      const { workspaceId, instanceId } = request.params;
      const include = request.query.include === "all-revisions" ? "all-revisions" : "current";

      // Verify the instance belongs to this workspace. We don't perform a
      // deeper membership check here because getInstance (called by the
      // print page) carries the same effective scope as the on-screen tab,
      // and any user with a Bearer token can already hit that endpoint.
      const instance = await fastify.prisma.formProcessInstance.findFirst({
        where: { id: instanceId, workspaceId },
        select: { id: true },
      });
      if (!instance) return reply.status(404).send(error("NOT_FOUND", "Instance not found"));

      const token = mintInternalToken(request.user.id, instanceId);
      const webUrl = process.env["WEB_INTERNAL_URL"] ?? appUrl();
      const printUrl = `${webUrl}/internal/print/instance/${instanceId}?include=${include}&token=${encodeURIComponent(token)}`;

      // Dynamic import keeps Playwright out of the cold-start path for every
      // unrelated request. The browser is installed by `npx playwright install chromium`.
      const { chromium } = await import("playwright");
      const browser = await chromium.launch({
        // --no-sandbox is the conventional flag for running Chromium inside a
        // Docker container that doesn't carry the kernel SUID-sandbox bits.
        args: ["--no-sandbox", "--disable-setuid-sandbox"],
      });
      try {
        const page = await browser.newPage();
        // Switch to print media so the @media print rules in instance-document.css
        // apply (white bg, hidden chrome, real @page sizing).
        await page.emulateMedia({ media: "print" });
        await page.goto(printUrl, { waitUntil: "networkidle", timeout: 30_000 });

        const pdfBuffer = await page.pdf({
          format: "A4",
          margin: { top: "20mm", bottom: "20mm", left: "18mm", right: "18mm" },
          printBackground: true,
          displayHeaderFooter: false,
        });

        reply.header("Content-Type", "application/pdf");
        reply.header(
          "Content-Disposition",
          `attachment; filename="instance-${instanceId.slice(-8)}.pdf"`,
        );
        return reply.send(pdfBuffer);
      } finally {
        await browser.close();
      }
    },
  );

  // ─── Comments ───────────────────────────────────────────────

  fastify.post<{ Params: { instanceId: string }; Body: { content: unknown; nodeRef?: string; parentCommentId?: string } }>(
    "/form-process-instances/:instanceId/comments",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // A note is for whoever may open the run, as with tasks.
      const refusal = await engineService.requireInstanceReader(fastify.prisma, request.params.instanceId, request.user.id);
      if (refusal) return reply.status(statusFor(refusal.error)).send(error(refusal.error, refusal.message));
      const result = await commentService.addInstanceComment(fastify.prisma, {
        instanceId: request.params.instanceId,
        nodeRef: request.body.nodeRef,
        authorId: request.user.id,
        content: request.body.content as Prisma.InputJsonValue,
        parentCommentId: request.body.parentCommentId,
      });
      if (isServiceError(result)) return reply.status(statusFor(result.error)).send(error(result.error, result.message));
      return reply.status(201).send(success({ commentId: result.data.id }));
    },
  );
}
