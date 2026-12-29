import type { FastifyRequest, FastifyReply } from "fastify";
import { hasCapability } from "../services/permission-resolver.service.js";
import { capabilityName, type PlainCapability, type ReachCapability } from "@axon/shared-types";
import { error } from "./response.js";

type WorkspaceResolver = (request: FastifyRequest) => Promise<string | null> | string | null;

/**
 * Default resolver — the workspace comes from the URL params ONLY. A
 * workspaceId in the request BODY is never used to authorise (spec 078 R4):
 * a caller could otherwise pair a body workspace they belong to with someone
 * else's resource named in the URL. Call sites whose route has no
 * :workspaceId param pass an explicit resolver deriving the workspace from
 * the resource the URL names.
 */
function defaultResolver(request: FastifyRequest): string | null {
  const params = request.params as Record<string, string> | undefined;
  return params?.["workspaceId"] ?? null;
}

type CapabilityArgument = PlainCapability | { capability: ReachCapability; anyReach: string };

/** A right with a reach is asked by workspaceGuard, which knows whose thing it is; here only with the reason why it has no meaning. */
export function requireCapability(
  right: CapabilityArgument,
  resolveWorkspace: WorkspaceResolver = defaultResolver,
) {
  const capability = typeof right === "string" ? right : right.capability;
  return async function (request: FastifyRequest, reply: FastifyReply) {
    if (!request.user) {
      return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    }

    const workspaceId = await resolveWorkspace(request);
    if (!workspaceId) {
      return reply.status(403).send(
        error("FORBIDDEN", `Missing workspace context for capability check: ${capability}`),
      );
    }

    const allowed = await hasCapability(
      request.server.prisma,
      request.user.id,
      workspaceId,
      capability,
    );

    if (!allowed) {
      return reply.status(403).send(
        error("FORBIDDEN", `Your role does not include "${capabilityName(capability)}".`),
      );
    }
  };
}

/**
 * Convenience: resolve workspaceId from a `templateId` URL param.
 */
export function resolveWorkspaceFromTemplate(): WorkspaceResolver {
  return async (request) => {
    const params = request.params as { templateId?: string };
    if (!params.templateId) return null;
    const tpl = await request.server.prisma.formProcessTemplate.findUnique({
      where: { id: params.templateId },
      select: { workspaceId: true },
    });
    return tpl?.workspaceId ?? null;
  };
}

/**
 * Convenience: resolve workspaceId from an `instanceId` URL param.
 */
export function resolveWorkspaceFromInstance(): WorkspaceResolver {
  return async (request) => {
    const params = request.params as { instanceId?: string };
    if (!params.instanceId) return null;
    const inst = await request.server.prisma.formProcessInstance.findUnique({
      where: { id: params.instanceId },
      select: { workspaceId: true },
    });
    return inst?.workspaceId ?? null;
  };
}

/**
 * Convenience: resolve workspaceId from a `formId` URL param.
 */
export function resolveWorkspaceFromForm(): WorkspaceResolver {
  return async (request) => {
    const params = request.params as { formId?: string };
    if (!params.formId) return null;
    const form = await request.server.prisma.form.findUnique({
      where: { id: params.formId },
      select: { workspaceId: true },
    });
    return form?.workspaceId ?? null;
  };
}
