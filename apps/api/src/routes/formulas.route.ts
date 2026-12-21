// Feature 074 — Formula Playground preview + management API (Clerk-authenticated).
//
// US1: POST /formulas/preview — unsaved template execution.
// US2: CRUD, versions, publish, saved run — delegate to services/formula/.

import type { FastifyInstance, FastifyReply } from "fastify";
import {
  CreateFormulaSchema,
  IssueFormulaKeySchema,
  PreviewFormulaSchema,
  RunFormulaSchema,
  UpdateFormulaSchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { clientAddress } from "../lib/client-address.js";
import { previewFormula } from "../services/formula/formula-preview.service.js";
import * as formulaSvc from "../services/formula/formula.service.js";
import * as keySvc from "../services/formula/formula-api-key.service.js";
import type { SocketService } from "../lib/socket-service.js";

function statusFor(code: string): number {
  if (code === "NOT_FOUND") return 404;
  if (code === "FORBIDDEN") return 403;
  if (code === "CONFLICT") return 409;
  if (code === "VALIDATION_ERROR") return 400;
  return 400;
}

// Spec 078 (review): a plan refusal answers 403 through the standard
// envelope, never the generic 400 mapping below.
function sendServiceError(
  reply: FastifyReply,
  result: { error: string; message: string; details?: unknown },
) {
  if (isPlanError(result)) return sendPlanError(reply, result);
  return reply.status(statusFor(result.error)).send(error(result.error, result.message));
}

function socketService(fastify: FastifyInstance): SocketService | null {
  return (fastify as unknown as { socketService?: SocketService }).socketService ?? null;
}

export default async function formulasRoute(fastify: FastifyInstance) {
  fastify.post("/formulas/preview", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }

    const parsed = PreviewFormulaSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(error("VALIDATION_ERROR", "Invalid request body", parsed.error.flatten()));
    }

    const result = await previewFormula(fastify.prisma, request.user.id, parsed.data, {
      // clientAddress, not request.ip: on the production hosting platform
      // request.ip is an edge node shared by many visitors (spec 078 T020).
      ip: clientAddress(request),
    });
    return reply.send(success(result));
  });

  fastify.post<{ Params: { id: string } }>(
    "/workspaces/:id/formulas",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const parsed = CreateFormulaSchema.safeParse(request.body);
      if (!parsed.success) {
        return reply
          .status(400)
          .send(error("VALIDATION_ERROR", "Invalid request body", parsed.error.flatten()));
      }

      const result = await formulaSvc.createFormula(
        fastify.prisma,
        request.user.id,
        request.params.id,
        parsed.data,
        socketService(fastify),
      );
      if (isServiceError(result)) {
        return sendServiceError(reply, result);
      }
      return reply.status(201).send(success(result.data));
    },
  );

  fastify.get<{ Params: { id: string } }>(
    "/workspaces/:id/formulas",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const result = await formulaSvc.listFormulasForWorkspace(
        fastify.prisma,
        request.user.id,
        request.params.id,
      );
      if (isServiceError(result)) {
        return sendServiceError(reply, result);
      }
      return reply.send(success(result.data));
    },
  );

  fastify.get<{ Params: { id: string } }>("/formulas/:id", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }

    const result = await formulaSvc.getFormula(fastify.prisma, request.user.id, request.params.id);
    if (isServiceError(result)) {
      return sendServiceError(reply, result);
    }
    return reply.send(success(result.data));
  });

  fastify.patch<{ Params: { id: string } }>("/formulas/:id", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }

    const parsed = UpdateFormulaSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(error("VALIDATION_ERROR", "Invalid request body", parsed.error.flatten()));
    }

    const result = await formulaSvc.updateFormula(
      fastify.prisma,
      request.user.id,
      request.params.id,
      parsed.data,
      socketService(fastify),
    );
    if (isServiceError(result)) {
      return sendServiceError(reply, result);
    }
    return reply.send(success(result.data));
  });

  fastify.delete<{ Params: { id: string } }>("/formulas/:id", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }

    const result = await formulaSvc.deleteFormula(
      fastify.prisma,
      request.user.id,
      request.params.id,
      socketService(fastify),
    );
    if (isServiceError(result)) {
      return sendServiceError(reply, result);
    }
    return reply.send(success(result.data));
  });

  fastify.get<{ Params: { id: string } }>(
    "/formulas/:id/versions",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const result = await formulaSvc.listFormulaVersions(
        fastify.prisma,
        request.user.id,
        request.params.id,
      );
      if (isServiceError(result)) {
        return sendServiceError(reply, result);
      }
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/formulas/:id/publish",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const result = await formulaSvc.publishFormula(
        fastify.prisma,
        request.user.id,
        request.params.id,
        socketService(fastify),
      );
      if (isServiceError(result)) {
        return sendServiceError(reply, result);
      }
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/formulas/:id/acknowledge-public",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const result = await formulaSvc.acknowledgePublicFormula(
        fastify.prisma,
        request.user.id,
        request.params.id,
        socketService(fastify),
      );
      if (isServiceError(result)) {
        return sendServiceError(reply, result);
      }
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { id: string } }>(
    "/formulas/:id/cache/purge",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const result = await formulaSvc.purgeFormulaCache(
        fastify.prisma,
        request.user.id,
        request.params.id,
        socketService(fastify),
      );
      if (isServiceError(result)) {
        return sendServiceError(reply, result);
      }
      return reply.send(success(result.data));
    },
  );

  // POST /formulas/:id/keys — issue an ADDITIONAL API key (edit_formulas).
  // The plaintext secret is returned exactly once.
  fastify.post<{ Params: { id: string }; Body: unknown }>(
    "/formulas/:id/keys",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const parsed = IssueFormulaKeySchema.safeParse(request.body ?? {});
      if (!parsed.success) {
        return reply.status(400).send(error("VALIDATION_ERROR", parsed.error.message));
      }

      const result = await keySvc.issueKey(
        fastify.prisma,
        request.user.id,
        request.params.id,
        parsed.data.name,
      );
      if (isServiceError(result)) {
        return sendServiceError(reply, result);
      }
      return reply.status(201).send(success(result.data));
    },
  );

  // GET /formulas/:id/keys — list active keys as display metadata (edit_formulas).
  fastify.get<{ Params: { id: string } }>("/formulas/:id/keys", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }

    const result = await keySvc.listKeys(fastify.prisma, request.user.id, request.params.id);
    if (isServiceError(result)) {
      return sendServiceError(reply, result);
    }
    return reply.send(success(result.data));
  });

  // DELETE /formulas/:id/keys/:keyId — revoke a key (edit_formulas).
  fastify.delete<{ Params: { id: string; keyId: string } }>(
    "/formulas/:id/keys/:keyId",
    async (request, reply) => {
      if (!request.user) {
        return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      }

      const result = await keySvc.revokeKey(
        fastify.prisma,
        request.user.id,
        request.params.id,
        request.params.keyId,
      );
      if (isServiceError(result)) {
        return sendServiceError(reply, result);
      }
      return reply.send(success(result.data));
    },
  );

  fastify.post<{ Params: { id: string } }>("/formulas/:id/run", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }

    const parsed = RunFormulaSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply
        .status(400)
        .send(error("VALIDATION_ERROR", "Invalid request body", parsed.error.flatten()));
    }

    const result = await formulaSvc.runFormula(
      fastify.prisma,
      request.user.id,
      request.params.id,
      parsed.data.variables,
      {
        redis: fastify.hasDecorator("redis") ? fastify.redis : undefined,
        ip: clientAddress(request),
      },
    );
    if (isServiceError(result)) {
      return sendServiceError(reply, result);
    }
    return reply.send(success(result.data));
  });
}
