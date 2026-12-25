import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import fp from "fastify-plugin";
import { checkPermission } from "../services/permission-check.js";
import { isActiveWorkspaceMember } from "../lib/workspace-guard.js";
import { openProject } from "../services/project-access/index.js";
import { error } from "../lib/response.js";

type PermissionResourceType = "WORKSPACE" | "PROJECT" | "TEAM" | "ROUTINE" | "TEMPLATE" | "WORKFLOW" | "INTEGRATION";
type PermissionLevel = "NONE" | "VIEW" | "CREATE" | "EDIT" | "DELETE" | "MANAGE";

declare module "fastify" {
  interface FastifyInstance {
    requirePermission: (
      resourceType: PermissionResourceType,
      level: PermissionLevel,
      getResourceId?: (request: FastifyRequest) => string | undefined,
    ) => (request: FastifyRequest, reply: FastifyReply) => Promise<void>;
  }
}

async function permissionPlugin(fastify: FastifyInstance) {
  fastify.decorate(
    "requirePermission",
    (
      resourceType: PermissionResourceType,
      level: PermissionLevel,
      getResourceId?: (request: FastifyRequest) => string | undefined,
    ) => {
      return async (request: FastifyRequest, reply: FastifyReply) => {
        if (!request.user) {
          return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
        }

        const resourceId = getResourceId?.(request);

        // Spec 086: whether the project is open comes before the question what the person may do with it. A closed
        // project answers like a missing one; 403 is only for people who can open it.
        if (resourceType === "PROJECT" && resourceId !== undefined) {
          const opened = await openProject(fastify.prisma, resourceId, request.user.id, "read");
          if ("error" in opened) return reply.status(404).send(error("NOT_FOUND", "Not found"));
          const { workspaceId } = opened.project;
          if (!(await checkPermission(fastify.prisma, request.user.id, workspaceId, resourceType, level, resourceId))) {
            return reply.status(403).send(error("FORBIDDEN", "Insufficient permissions"));
          }
          return;
        }

        // Extract workspaceId from params or body
        const params = request.params as Record<string, string>;
        let workspaceId = params["workspaceId"];

        // If no workspaceId in params, try to find it from the resource
        if (!workspaceId) {
          // For routes like /projects/:projectId, look up the workspace
          const projectId = params["projectId"];
          const workflowId = params["workflowId"];
          const routineId = params["routineId"];
          const templateId = params["templateId"];
          const integrationId = params["integrationId"];
          const teamId = params["teamId"];

          if (projectId) {
            const project = await fastify.prisma.project.findUnique({
              where: { id: projectId },
              select: { workspaceId: true },
            });
            workspaceId = project?.workspaceId;
          } else if (workflowId) {
            const workflow = await fastify.prisma.workflow.findUnique({
              where: { id: workflowId },
              select: { workspaceId: true },
            });
            workspaceId = workflow?.workspaceId;
          } else if (routineId) {
            const routine = await fastify.prisma.routine.findUnique({
              where: { id: routineId },
              select: { workspaceId: true },
            });
            workspaceId = routine?.workspaceId;
          } else if (templateId) {
            const template = await fastify.prisma.template.findUnique({
              where: { id: templateId },
              select: { workspaceId: true },
            });
            workspaceId = template?.workspaceId;
          } else if (integrationId) {
            const integration = await fastify.prisma.integration.findUnique({
              where: { id: integrationId },
              select: { workspaceId: true },
            });
            workspaceId = integration?.workspaceId;
          } else if (teamId) {
            const team = await fastify.prisma.team.findUnique({
              where: { id: teamId },
              select: { workspaceId: true },
            });
            workspaceId = team?.workspaceId;
          }
        }

        if (!workspaceId) {
          return reply.status(404).send(error("NOT_FOUND", "Not found"));
        }

        // Spec 078 T216: non-active members (outsiders, deactivated members,
        // soft-deleted workspaces/users) answer the exact same 404 body as a
        // missing resource so probing ids never confirms existence.
        const isMember = await isActiveWorkspaceMember(fastify.prisma, workspaceId, request.user.id);
        if (!isMember) {
          return reply.status(404).send(error("NOT_FOUND", "Not found"));
        }

        const allowed = await checkPermission(
          fastify.prisma,
          request.user.id,
          workspaceId,
          resourceType,
          level,
          resourceId,
        );

        if (!allowed) {
          return reply.status(403).send(error("FORBIDDEN", "Insufficient permissions"));
        }
      };
    },
  );
}

export default fp(permissionPlugin);
