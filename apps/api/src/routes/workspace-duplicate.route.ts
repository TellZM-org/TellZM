import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { workspaceDuplicationQueue } from "../services/workspace-duplication/queue.js";
import type { JobState, DuplicateRequest } from "../services/workspace-duplication/types.js";
import { assertDuplicationPreflight } from "../services/workspace-duplication/preflight.js";
import { sendPlanError } from "../lib/service-result.js";
import {
  authorizeDuplication,
  duplicationJobId,
  isJobActor,
  PROJECTS_CLOSED_MESSAGE,
} from "../services/workspace-duplication/access.js";

const EntitySchema = z.object({
  roles: z.enum(["skip", "include"]),
  members: z.enum(["skip", "overlap_only"]),
  teams: z.enum(["skip", "structure", "with_members"]),
  projects: z.enum(["skip", "structure_only", "with_content"]),
  tables: z.enum(["skip", "structure_only", "with_content"]),
  processes: z.enum(["skip", "structure_only", "with_content"]),
  pages: z.enum(["skip", "structure_only", "with_content"]),
  forms: z.enum(["skip", "structure_only", "with_submissions"]),
  workflows: z.enum(["skip", "include"]),
  custom_fields: z.enum(["skip", "include"]),
  tags: z.enum(["skip", "include"]),
  calendars: z.enum(["skip", "structure_only", "with_events"]),
  apps: z.enum(["skip", "structure_only", "with_instances"]),
  whiteboards: z.enum(["skip", "with_content"]),
});

const DuplicateSchema = z.object({
  targetCompanyId: z.string().min(1),
  newName: z.string().min(1).max(120),
  newSlug: z.string().min(2).max(80).regex(/^[a-z0-9-]+$/).optional(),
  entities: EntitySchema,
});

export default async function workspaceDuplicateRoute(fastify: FastifyInstance) {
  fastify.post<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/duplicate",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      // Feature 060: demo accounts are confined to their sandbox workspace —
      // the same refusal POST /workspaces makes.
      if ((request.user as { isDemoUser?: boolean }).isDemoUser) {
        return reply.status(403).send(
          error("DEMO_FORBIDDEN", "Demo accounts cannot duplicate workspaces. Sign up to keep your work."),
        );
      }
      const idempotencyKey = request.headers["idempotency-key"];
      if (typeof idempotencyKey !== "string" || idempotencyKey.length < 8 || idempotencyKey.length > 200) {
        return reply.status(400).send(
          error("VALIDATION_ERROR", "Idempotency-Key header is required (UUID)"),
        );
      }
      const data = validate(DuplicateSchema, request.body);
      const authz = await authorizeDuplication(fastify.prisma, {
        sourceWorkspaceId: request.params.workspaceId,
        targetCompanyId: data.targetCompanyId,
        actorId: request.user.id,
      });
      if (authz === "not_found") {
        return reply.status(404).send(error("NOT_FOUND", "Workspace not found"));
      }
      if (authz === "forbidden") {
        return reply
          .status(403)
          .send(error("FORBIDDEN", "Only the owner, or an admin with all rights, can duplicate a workspace"));
      }
      if (authz === "projects_closed") return reply.status(403).send(error("FORBIDDEN", PROJECTS_CLOSED_MESSAGE));
      const reqPayload: DuplicateRequest = {
        sourceWorkspaceId: request.params.workspaceId,
        actorId: request.user.id,
        targetCompanyId: data.targetCompanyId,
        newName: data.newName,
        newSlug: data.newSlug,
        entities: data.entities,
      };

      const preflight = await assertDuplicationPreflight(
        fastify.prisma,
        reqPayload,
        request.user.id,
      );
      if (!preflight.ok) return sendPlanError(reply, preflight.error);

      // Reuse existing job under the same idempotency key (replay-safe). The
      // queue job id is derived from the actor and the key — see
      // duplicationJobId — never the raw caller-supplied key.
      const jobId = duplicationJobId(request.user.id, idempotencyKey);
      const existing = await workspaceDuplicationQueue.getJob(jobId);
      if (existing) {
        if (!isJobActor(existing.data, request.user.id)) {
          return reply.status(409).send(error("CONFLICT", "Idempotency-Key already used"));
        }
        return reply.status(200).send(
          success({ jobId: existing.id, statusUrl: `/jobs/${existing.id}` }),
        );
      }

      const job = await workspaceDuplicationQueue.add("duplicate", reqPayload, {
        jobId,
      });
      return reply.status(202).send(success({ jobId: job.id, statusUrl: `/jobs/${job.id}` }));
    },
  );

  fastify.get<{ Params: { jobId: string } }>("/jobs/:jobId", async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const job = await workspaceDuplicationQueue.getJob(request.params.jobId);
    if (!job || !isJobActor(job.data, request.user.id)) {
      return reply.status(404).send(error("NOT_FOUND", "Job not found"));
    }
    const state = await job.getState();
    const progress = (job.progress ?? { entitiesTotal: 0, entitiesDone: 0 }) as JobState["progress"];
    return reply.send(
      success({
        status: state,
        progress,
        result: job.returnvalue,
        failedReason: job.failedReason,
      }),
    );
  });
}
