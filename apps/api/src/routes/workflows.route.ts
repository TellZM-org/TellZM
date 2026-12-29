import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { workflowV2 } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { sendPlanError } from "../lib/service-result.js";
import { validate } from "../lib/validate.js";
import { requireCapability } from "../lib/require-capability.js";
import { socketIdFrom } from "../lib/socket-id.js";
import * as workflowService from "../services/workflow/workflow.service.js";
import { confirmAddress } from "../services/workflow/address-change.service.js";
import * as approvalService from "../services/workflow/approval.service.js";
import * as testService from "../services/workflow/test.service.js";

// Workflow routes (spec 080, contracts/api.md "Workflows" and "Runs and tests").
//
// Every route that names a workflow takes its workspace from the workflow, so the
// permission plugin answers a non-member with the same 404 as a missing workflow.
// The capability check (`manage_workflows`) follows it on every write.

const NameSchema = z.string().trim().min(1).max(workflowV2.MAX_WORKFLOW_NAME);
const DescriptionSchema = z.string().max(workflowV2.MAX_WORKFLOW_DESCRIPTION);

const CreateBodySchema = z.object({
  name: NameSchema,
  description: DescriptionSchema.optional(),
  projectId: z.string().min(1).max(64).nullable().optional(),
  recipe: z.object({ key: z.string().min(1).max(64), inputs: z.record(z.string(), z.unknown()) }).optional(),
});

const PatchBodySchema = z.object({
  name: NameSchema.optional(),
  description: DescriptionSchema.nullable().optional(),
  isActive: z.boolean().optional(),
  ownerId: z.string().min(1).max(64).optional(),
});

const RuleStateBodySchema = z.object({ isActive: z.boolean() });

const DuplicateBodySchema = z.object({ name: NameSchema.optional() });

const ListQuerySchema = z.object({
  projectId: z.string().min(1).max(64).optional(),
  q: z.string().max(200).optional(),
});

const TestItemSchema = z.object({
  kind: z.enum(workflowV2.WORKFLOW_ITEM_KINDS),
  id: z.string().min(1).max(64),
});

/** The sample a schedule or webhook trigger is tested with (or an item's changes). Other keys are dropped. */
const TestSampleSchema = z.object({
  before: z.record(z.string(), z.unknown()).optional(),
  after: z.record(z.string(), z.unknown()).optional(),
  changed: z.array(z.string().max(200)).max(200).optional(),
  data: z.record(z.string(), z.unknown()).optional(),
});

const TestBodySchema = z.object({
  rule: z.unknown().optional(),
  item: TestItemSchema.nullable().optional(),
  sample: TestSampleSchema.optional(),
});

/** Maps a dry run's refusal to its HTTP answer. A draft the save would refuse is a 400, as the save answers. */
function testFailureStatus(
  code:
    | "NOT_FOUND"
    | "FORBIDDEN"
    | "VALIDATION"
    | "VALIDATION_ERROR"
    | "APPROVAL_REQUIRED"
    | "WORKFLOW_NEEDS_CONVERSION"
    | "PLAN_LIMIT_EXCEEDED",
): number {
  switch (code) {
    case "NOT_FOUND":
      return 404;
    case "FORBIDDEN":
    case "PLAN_LIMIT_EXCEEDED":
      return 403;
    case "APPROVAL_REQUIRED":
    case "WORKFLOW_NEEDS_CONVERSION":
      return 409;
    case "VALIDATION":
    case "VALIDATION_ERROR":
      return 400;
  }
}

/**
 * Maps a service failure to its HTTP answer. An approval still needed is 409, and so is a workflow whose rules need
 * converting before a copy. A plan refusal is sent by sendFailure.
 */
function failureStatus(code: workflowService.ServiceFailure["error"]): number {
  switch (code) {
    case "NOT_FOUND":
      return 404;
    case "FORBIDDEN":
      return 403;
    case "VALIDATION":
      return 400;
    case "APPROVAL_REQUIRED":
    case "WORKFLOW_NEEDS_CONVERSION":
      return 409;
    case "PLAN_LIMIT_EXCEEDED":
      return 403;
  }
}

/**
 * Sends a service failure. A plan refusal goes through sendPlanError, as every other plan limit does (the standard
 * envelope with the plan and the upgrade link in details); the rest use failureStatus.
 */
function sendFailure(reply: FastifyReply, failure: workflowService.ServiceFailure) {
  if (failure.error === "PLAN_LIMIT_EXCEEDED") {
    return sendPlanError(reply, { error: failure.error, message: failure.message, details: failure.details });
  }
  return reply.status(failureStatus(failure.error)).send(error(failure.error, failure.message, failure.details));
}

/** Maps an approval refusal to its HTTP answer (contracts/api.md: APPROVAL_NOT_PENDING is 409). */
function approvalFailureStatus(code: approvalService.ApprovalFailure["error"]): number {
  switch (code) {
    case "NOT_FOUND":
      return 404;
    case "FORBIDDEN":
      return 403;
    case "APPROVAL_NOT_PENDING":
      return 409;
    case "VALIDATION":
      return 400;
  }
}

const ApprovalsQuerySchema = z.object({ status: z.enum(workflowV2.APPROVAL_STATUSES).optional() });

const ConfirmAddressSchema = z.object({ url: z.string().min(1).max(2048) });
const RejectBodySchema = z.object({ reason: z.string().trim().min(1).max(500) });

export default async function workflowsRoute(fastify: FastifyInstance) {
  const workspaceOfWorkflowParam = async (request: FastifyRequest): Promise<string | null> => {
    const workflowId = (request.params as Record<string, string | undefined>)["workflowId"];
    if (workflowId === undefined) return null;
    return workflowService.workspaceOfWorkflow(fastify.prisma, workflowId);
  };
  const editorOfWorkflow = [
    fastify.requirePermission("WORKFLOW", "VIEW", (req) => (req.params as Record<string, string>)["workflowId"]),
    requireCapability("manage_workflows", workspaceOfWorkflowParam),
  ];

  // ─── WORKFLOW RECORDS ─────────────────────────────────────

  // GET /workspaces/:workspaceId/workflows — viewer
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/workflows",
    { preHandler: fastify.requirePermission("WORKFLOW", "VIEW") },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const query = validate(ListQuerySchema, request.query);
      const result = await workflowService.listWorkflows(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        query,
      );
      if ("error" in result) return reply.status(failureStatus(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // GET /workspaces/:workspaceId/workflow-recipes — viewer (the recipes the new-workflow dialog offers, T110)
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/workflow-recipes",
    { preHandler: fastify.requirePermission("WORKFLOW", "VIEW") },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await workflowService.listRecipes(fastify.prisma, request.params.workspaceId, request.user.id);
      if ("error" in result) return reply.status(failureStatus(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // POST /workspaces/:workspaceId/workflows — editor (created off, no count limit; a recipe builds its rule, T110)
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/workflows",
    { preHandler: [fastify.requirePermission("WORKFLOW", "VIEW"), requireCapability("manage_workflows")] },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = validate(CreateBodySchema, request.body);
      const result = await workflowService.createWorkflow(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        body,
        socketIdFrom(request),
      );
      if ("error" in result) return sendFailure(reply, result);
      return reply.status(201).send(success(result));
    },
  );

  // POST /workflows/:workflowId/duplicate — editor (T111). The copy starts off and belongs to the caller.
  fastify.post<{ Params: { workflowId: string } }>(
    "/workflows/:workflowId/duplicate",
    { preHandler: editorOfWorkflow },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = validate(DuplicateBodySchema, request.body ?? {});
      const result = await workflowService.duplicateWorkflow(
        fastify.prisma,
        request.params.workflowId,
        request.user.id,
        body,
        socketIdFrom(request),
      );
      if ("error" in result) return sendFailure(reply, result);
      return reply.status(201).send(success(result));
    },
  );

  // GET /workflows/:workflowId — viewer
  fastify.get<{ Params: { workflowId: string } }>(
    "/workflows/:workflowId",
    { preHandler: fastify.requirePermission("WORKFLOW", "VIEW", (req) => (req.params as Record<string, string>)["workflowId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await workflowService.getWorkflowDetail(fastify.prisma, request.params.workflowId, request.user.id);
      if ("error" in result) return reply.status(failureStatus(result.error)).send(error(result.error, result.message));
      return reply.send(success(result));
    },
  );

  // PATCH /workflows/:workflowId — editor
  fastify.patch<{ Params: { workflowId: string } }>(
    "/workflows/:workflowId",
    { preHandler: editorOfWorkflow },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = validate(PatchBodySchema, request.body);
      const result = await workflowService.updateWorkflow(
        fastify.prisma,
        request.params.workflowId,
        request.user.id,
        body,
        socketIdFrom(request),
      );
      if ("error" in result) return sendFailure(reply, result);
      return reply.send(success(result));
    },
  );

  // DELETE /workflows/:workflowId — editor (WORKFLOW EDIT + manage_workflows); the service
  // then requires the owner or an admin (workflow.service.ts deleteWorkflow, permissionsFor).
  fastify.delete<{ Params: { workflowId: string } }>(
    "/workflows/:workflowId",
    { preHandler: editorOfWorkflow },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await workflowService.deleteWorkflow(
        fastify.prisma,
        request.params.workflowId,
        request.user.id,
        socketIdFrom(request),
      );
      if ("error" in result) return reply.status(failureStatus(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // ─── DEFINITION AND RULE STATE ────────────────────────────

  // PUT /workflows/:workflowId/definition — editor. The raw body goes to the service, which
  // parses it, so a shape error comes back as VALIDATION_ERROR naming its rule, step and field.
  fastify.put<{ Params: { workflowId: string } }>(
    "/workflows/:workflowId/definition",
    { preHandler: editorOfWorkflow },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await workflowService.saveWorkflowDefinition(fastify.prisma, {
        workflowId: request.params.workflowId,
        save: request.body,
        actorId: request.user.id,
        senderSocketId: socketIdFrom(request),
      });
      if (!result.ok) {
        if (result.code === "NOT_FOUND") return reply.status(404).send(error("NOT_FOUND", result.message));
        if (result.code === "WORKFLOW_VERSION_CONFLICT" || result.code === "WORKFLOW_NEEDS_CONVERSION") {
          return reply.status(409).send(error(result.code, result.message, result.details));
        }
        if (result.code === "PLAN_LIMIT_EXCEEDED") {
          return sendPlanError(reply, { error: result.code, message: result.message, details: result.details });
        }
        return reply.status(400).send(error(result.code, result.message, result.details));
      }
      const detail = await workflowService.getWorkflowDetail(fastify.prisma, request.params.workflowId, request.user.id);
      if ("error" in detail) return reply.status(failureStatus(detail.error)).send(error(detail.error, detail.message));
      return reply.send(success(detail));
    },
  );

  // PATCH /workflows/:workflowId/rules/:ruleId/state — editor
  fastify.patch<{ Params: { workflowId: string; ruleId: string } }>(
    "/workflows/:workflowId/rules/:ruleId/state",
    { preHandler: editorOfWorkflow },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = validate(RuleStateBodySchema, request.body);
      const result = await workflowService.setRuleState(
        fastify.prisma,
        request.params.workflowId,
        request.params.ruleId,
        request.user.id,
        body.isActive,
        socketIdFrom(request),
      );
      if ("error" in result) return sendFailure(reply, result);
      return reply.send(success(result.data));
    },
  );

  // ─── APPROVALS (spec 080, T101, R6) ───────────────────────

  // GET /workspaces/:workspaceId/workflow-approvals — admin. The service answers 403 for a member who is not
  // an OWNER or ADMIN; a non-member gets the permission plugin's 404.
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/workflow-approvals",
    { preHandler: fastify.requirePermission("WORKFLOW", "VIEW") },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const query = validate(ApprovalsQuerySchema, request.query);
      const result = await approvalService.listApprovals(
        fastify.prisma,
        request.params.workspaceId,
        request.user.id,
        query.status ?? "PENDING",
      );
      if ("error" in result) return reply.status(approvalFailureStatus(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );

  // POST /workflows/:workflowId/approvals/:approvalId/approve — admin
  fastify.post<{ Params: { workflowId: string; approvalId: string } }>(
    "/workflows/:workflowId/approvals/:approvalId/approve",
    // Not manage_workflows: an approval lets steps go beyond the rights of the workflow's owner, so the service
    // answers 403 to everybody but administrators (fix round 32d, item 7).
    { preHandler: fastify.requirePermission("WORKFLOW", "VIEW", (req) => (req.params as Record<string, string>)["workflowId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const decided = await approvalService.approve(fastify.prisma, {
        workflowId: request.params.workflowId,
        approvalId: request.params.approvalId,
        adminId: request.user.id,
        senderSocketId: socketIdFrom(request),
      });
      if ("error" in decided) return reply.status(approvalFailureStatus(decided.error)).send(error(decided.error, decided.message));
      const detail = await workflowService.getWorkflowDetail(fastify.prisma, request.params.workflowId, request.user.id);
      if ("error" in detail) return reply.status(failureStatus(detail.error)).send(error(detail.error, detail.message));
      return reply.send(success(detail));
    },
  );

  // POST /workflows/:workflowId/approvals/:approvalId/reject — admin, with a reason of 1 to 500 characters
  fastify.post<{ Params: { workflowId: string; approvalId: string } }>(
    "/workflows/:workflowId/approvals/:approvalId/reject",
    // See approve: the service's admin check decides, not manage_workflows (fix round 32d, item 7).
    { preHandler: fastify.requirePermission("WORKFLOW", "VIEW", (req) => (req.params as Record<string, string>)["workflowId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = validate(RejectBodySchema, request.body);
      const decided = await approvalService.reject(fastify.prisma, {
        workflowId: request.params.workflowId,
        approvalId: request.params.approvalId,
        adminId: request.user.id,
        reason: body.reason,
        senderSocketId: socketIdFrom(request),
      });
      if ("error" in decided) return reply.status(approvalFailureStatus(decided.error)).send(error(decided.error, decided.message));
      const detail = await workflowService.getWorkflowDetail(fastify.prisma, request.params.workflowId, request.user.id);
      if ("error" in detail) return reply.status(failureStatus(detail.error)).send(error(detail.error, detail.message));
      return reply.send(success(detail));
    },
  );

  // POST /workflows/:workflowId/addresses/:endpointId/confirm — the workflow's owner or an admin, for a new address
  fastify.post<{ Params: { workflowId: string; endpointId: string } }>(
    "/workflows/:workflowId/addresses/:endpointId/confirm",
    { preHandler: fastify.requirePermission("WORKFLOW", "VIEW", (req) => (req.params as Record<string, string>)["workflowId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const { workflowId, endpointId } = request.params;
      const { url } = validate(ConfirmAddressSchema, request.body);
      const confirmed = await confirmAddress(fastify.prisma, { workflowId, endpointId, url, userId: request.user.id, senderSocketId: socketIdFrom(request) });
      if ("error" in confirmed) {
        const status = { NOT_FOUND: 404, FORBIDDEN: 403, CONFLICT: 409 }[confirmed.error];
        return reply.status(status).send(error(confirmed.error, confirmed.message));
      }
      const detail = await workflowService.getWorkflowDetail(fastify.prisma, workflowId, request.user.id);
      if ("error" in detail) return reply.status(failureStatus(detail.error)).send(error(detail.error, detail.message));
      return reply.send(success(detail));
    },
  );

  // ─── TEST RUN (the runs themselves are in workflow-runs.route.ts) ──

  // POST /workflows/:workflowId/test — editor. A dry run of the UNSAVED rule (spec 080, T065, R16,
  // FR-017): it writes nothing. The draft gets the save's checks; the answer is the condition results
  // and, when they pass, each step on the path it takes with what it would do.
  fastify.post<{ Params: { workflowId: string } }>(
    "/workflows/:workflowId/test",
    {
      preHandler: editorOfWorkflow,
      // A dry run reads an item and plans its steps: 30 a minute, the same limit the other per-client
      // routes use (the limiter keys on the client address; see the report for why not per user).
      config: { rateLimit: { max: 30, timeWindow: "1 minute" } },
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const body = validate(TestBodySchema, request.body);
      if (body.rule === undefined) return reply.status(400).send(error("VALIDATION_ERROR", "A rule is required"));
      const result = await testService.dryRunRule(fastify.prisma, request.params.workflowId, request.user.id, {
        rule: body.rule,
        item: body.item ?? null,
        ...(body.sample === undefined ? {} : { sample: body.sample }),
      });
      if ("error" in result) {
        return reply
          .status(testFailureStatus(result.error))
          .send(error(result.error, result.message, "details" in result ? result.details : undefined));
      }
      return reply.send(success(result.data));
    },
  );
}
