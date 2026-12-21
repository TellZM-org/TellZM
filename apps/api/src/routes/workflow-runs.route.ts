import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { workflowV2 } from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { requireCapability } from "../lib/require-capability.js";
import * as runService from "../services/workflow/run.service.js";
import * as workflowService from "../services/workflow/workflow.service.js";

// Run history routes (spec 080, T064, contracts/api.md "Runs and tests", R12).
//
// The list is for the workflow's viewers; the detail is for the viewer of the run's workflow, found
// from the run (there is no workflow id in its path, so the service does the membership check: a
// non-member gets the standard 404, a guest 403). Cancelling a waiting run is an editor's act.

/** `status` takes one or more statuses, repeated or comma-separated. Each must be a run status. */
const RunStatusList = z.preprocess(
  (value) =>
    value === undefined
      ? []
      : (Array.isArray(value) ? value : [value])
          .flatMap((item) => String(item).split(","))
          .map((item) => item.trim())
          .filter((item) => item !== ""),
  z.array(z.enum(workflowV2.RUN_STATUSES)),
);

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A full ISO date-time (used as it is), or a date-only `YYYY-MM-DD` that is a real calendar day (read
 * by the service as a UTC day). Anything else is refused.
 */
const RunDate = z.string().refine((value) => {
  if (DATE_ONLY.test(value)) {
    const parsed = Date.parse(`${value}T00:00:00.000Z`);
    return !Number.isNaN(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
  }
  return /^\d{4}-\d{2}-\d{2}T/.test(value) && !Number.isNaN(Date.parse(value));
}, "must be an ISO date (YYYY-MM-DD) or an ISO date-time");

/** The most pages a caller may ask for: a deep page is a cost on the count, not a listing. */
const MAX_PAGE = 10_000;

const RunsQuerySchema = z.object({
  ruleId: z.string().min(1).max(64).optional(),
  status: RunStatusList,
  from: RunDate.optional(),
  to: RunDate.optional(),
  page: z.coerce.number().int().min(1).max(MAX_PAGE).default(1),
  pageSize: z.coerce.number().int().min(1).max(100).default(25),
});

/**
 * Maps a run service failure to its HTTP answer. A run not waiting is a 409 (contracts/api.md). The workflow-wide
 * codes come from the workflow service, so every one it may return has an answer here.
 */
function failureStatus(
  code: workflowService.ServiceFailure["error"] | "RUN_NOT_WAITING",
): number {
  switch (code) {
    case "NOT_FOUND":
      return 404;
    case "FORBIDDEN":
      return 403;
    case "RUN_NOT_WAITING":
    case "APPROVAL_REQUIRED":
    case "WORKFLOW_NEEDS_CONVERSION":
      return 409;
    case "PLAN_LIMIT_EXCEEDED":
      return 403;
    case "VALIDATION":
      return 400;
  }
}

export default async function workflowRunsRoute(fastify: FastifyInstance) {
  const workspaceOfWorkflowParam = async (request: FastifyRequest): Promise<string | null> => {
    const workflowId = (request.params as Record<string, string | undefined>)["workflowId"];
    if (workflowId === undefined) return null;
    return workflowService.workspaceOfWorkflow(fastify.prisma, workflowId);
  };

  // GET /workflows/:workflowId/runs — viewer. Newest first; filters ruleId, status, from, to; paged.
  fastify.get<{ Params: { workflowId: string } }>(
    "/workflows/:workflowId/runs",
    { preHandler: fastify.requirePermission("WORKFLOW", "VIEW", (req) => (req.params as Record<string, string>)["workflowId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const query = validate(RunsQuerySchema, request.query);
      const result = await runService.listWorkflowRuns(fastify.prisma, request.params.workflowId, request.user.id, {
        ...(query.ruleId === undefined ? {} : { ruleId: query.ruleId }),
        statuses: query.status,
        ...(query.from === undefined ? {} : { from: query.from }),
        ...(query.to === undefined ? {} : { to: query.to }),
        page: query.page,
        pageSize: query.pageSize,
      });
      if ("error" in result) return reply.status(failureStatus(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data, result.meta));
    },
  );

  // GET /workflow-runs/:runId — viewer of the run's workflow (checked by the service)
  fastify.get<{ Params: { runId: string } }>("/workflow-runs/:runId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const result = await runService.getWorkflowRunDetail(fastify.prisma, request.params.runId, request.user.id);
    if ("error" in result) return reply.status(failureStatus(result.error)).send(error(result.error, result.message));
    return reply.send(success(result.data));
  });

  // POST /workflows/:workflowId/runs/:runId/cancel — editor. Only a waiting run; it becomes CANCELLED.
  fastify.post<{ Params: { workflowId: string; runId: string } }>(
    "/workflows/:workflowId/runs/:runId/cancel",
    {
      preHandler: [
        fastify.requirePermission("WORKFLOW", "EDIT", (req) => (req.params as Record<string, string>)["workflowId"]),
        requireCapability("manage_workflows", workspaceOfWorkflowParam),
      ],
    },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await runService.cancelWorkflowRun(fastify.prisma, {
        workflowId: request.params.workflowId,
        runId: request.params.runId,
        userId: request.user.id,
      });
      if ("error" in result) return reply.status(failureStatus(result.error)).send(error(result.error, result.message));
      return reply.send(success(result.data));
    },
  );
}
