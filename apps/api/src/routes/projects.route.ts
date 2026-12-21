import type { FastifyInstance, preHandlerHookHandler } from "fastify";
import {
  CreateProjectSchema,
  UpdateProjectSchema,
  CreateProjectViewSchema,
  UpdateProjectViewSchema,
  UpdateProjectDocumentSchema,
  DEFAULT_PMO_SECTIONS,
  type ProjectDocumentSection,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { validate } from "../lib/validate.js";
import { isServiceError, isPlanError, sendPlanError } from "../lib/service-result.js";
import { requireCapability } from "../lib/require-capability.js";
import { workspaceGuard } from "../lib/workspace-guard.js";
import * as projectService from "../services/project.service.js";
import { emitEvent } from "../services/outbound-events/event-bus.js";
import * as projectLinkService from "../services/project-link.service.js";
import * as projectViewService from "../services/project-view.service.js";

export default async function projectsRoute(fastify: FastifyInstance) {
  // GET /workspaces/:workspaceId/projects
  // Accepts ?includeProcess=true to also list process-spawned projects (which
  // are normally accessed via the Process page and hidden from the generic
  // Projects view to keep the list focused on user-authored projects).
  fastify.get<{
    Params: { workspaceId: string };
    Querystring: { includeProcess?: string | boolean; memberId?: string; search?: string; limit?: string };
  }>("/workspaces/:workspaceId/projects", { preHandler: fastify.requirePermission("PROJECT", "VIEW") }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const includeProcess =
      request.query.includeProcess === true ||
      request.query.includeProcess === "true" ||
      request.query.includeProcess === "1";
    const memberId = typeof request.query.memberId === "string" && request.query.memberId ? request.query.memberId : undefined;
    const search = typeof request.query.search === "string" ? request.query.search : undefined;
    const limitRaw = request.query.limit;
    const limit =
      typeof limitRaw === "string" && limitRaw ? Number.parseInt(limitRaw, 10) : undefined;
    const result = await projectService.listProjects(
      fastify.prisma,
      request.params.workspaceId,
      request.user.id,
      { includeProcess, memberId, search, limit: Number.isFinite(limit) ? limit : undefined },
    );
    if (isServiceError(result)) {
      return reply.status(403).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // POST /workspaces/:workspaceId/projects
  fastify.post<{ Params: { workspaceId: string } }>("/workspaces/:workspaceId/projects", { preHandler: [fastify.requirePermission("PROJECT", "CREATE"), requireCapability("create_projects")] }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(CreateProjectSchema, request.body);
    const result = await projectService.createProject(fastify.prisma, request.params.workspaceId, request.user.id, data);

    if (isPlanError(result)) {
      return sendPlanError(reply, result);
    }
    if (isServiceError(result)) {
      return reply.status(403).send(error(result.error, result.message));
    }
    fastify.socketService?.emitToWorkspace(request.params.workspaceId, "project:created", { project: result.data });
    fireAndForget(emitEvent(fastify.prisma, request.params.workspaceId, "project.created", result.data), "projects:project-created-event");
    return reply.status(201).send(success(result.data));
  });

  // GET /projects/:projectId
  fastify.get<{ Params: { projectId: string } }>("/projects/:projectId", { preHandler: fastify.requirePermission("PROJECT", "VIEW", (req) => (req.params as Record<string, string>)["projectId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const project = await projectService.getProject(fastify.prisma, request.params.projectId, request.user.id);
    if (!project) return reply.status(404).send(error("NOT_FOUND", "Project not found"));

    const childLinksResult = await projectLinkService.getChildLinks(fastify.prisma, request.params.projectId);
    const projectWithLinks = { ...project, childLinks: childLinksResult.data };

    return reply.send(success(projectWithLinks));
  });

  // GET /projects/:projectId/document — auto-seeds PMO defaults if missing
  fastify.get<{ Params: { projectId: string } }>(
    "/projects/:projectId/document",
    { preHandler: fastify.requirePermission("PROJECT", "VIEW", (req) => (req.params as Record<string, string>)["projectId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const project = await fastify.prisma.project.findUnique({
        where: { id: request.params.projectId },
        select: { id: true, documentSections: true },
      });
      if (!project) return reply.status(404).send(error("NOT_FOUND", "Project not found"));
      let sections = project.documentSections as ProjectDocumentSection[] | null;
      if (!sections || !Array.isArray(sections) || sections.length === 0) {
        // Seed and persist on first read so admins always see a populated structure.
        sections = DEFAULT_PMO_SECTIONS;
        await fastify.prisma.project.update({
          where: { id: project.id },
          data: { documentSections: sections as unknown as object },
        });
      }
      return reply.send(success({ sections }));
    },
  );

  // PATCH /projects/:projectId/document — admin replaces the whole document
  fastify.patch<{ Params: { projectId: string } }>(
    "/projects/:projectId/document",
    { preHandler: fastify.requirePermission("PROJECT", "EDIT", (req) => (req.params as Record<string, string>)["projectId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const data = validate(UpdateProjectDocumentSchema, request.body);
      const project = await fastify.prisma.project.findUnique({
        where: { id: request.params.projectId },
        select: { id: true, workspaceId: true },
      });
      if (!project) return reply.status(404).send(error("NOT_FOUND", "Project not found"));
      const updated = await fastify.prisma.project.update({
        where: { id: project.id },
        data: { documentSections: data.sections as unknown as object },
        select: { documentSections: true },
      });
      return reply.send(success({ sections: updated.documentSections as ProjectDocumentSection[] }));
    },
  );

  // PATCH /projects/:projectId
  fastify.patch<{ Params: { projectId: string } }>("/projects/:projectId", { preHandler: fastify.requirePermission("PROJECT", "EDIT", (req) => (req.params as Record<string, string>)["projectId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(UpdateProjectSchema, request.body);
    const result = await projectService.updateProject(fastify.prisma, request.params.projectId, request.user.id, data);

    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // DELETE /projects/:projectId
  fastify.delete<{ Params: { projectId: string } }>("/projects/:projectId", { preHandler: fastify.requirePermission("PROJECT", "DELETE", (req) => (req.params as Record<string, string>)["projectId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await projectService.deleteProject(fastify.prisma, request.params.projectId, request.user.id);

    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // POST /projects/:projectId/duplicate
  fastify.post<{ Params: { projectId: string } }>("/projects/:projectId/duplicate", { preHandler: fastify.requirePermission("PROJECT", "CREATE", (req) => (req.params as Record<string, string>)["projectId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await projectService.duplicateProject(fastify.prisma, request.params.projectId, request.user.id);

    if (isPlanError(result)) {
      return sendPlanError(reply, result);
    }
    if (isServiceError(result)) {
      const status = result.error === "FORBIDDEN" ? 403 : 404;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  // ─── Project Members ─────────────────────────────────────────
  //
  // Tenancy guard on the three member-write routes (spec 078 T055): the
  // project in the URL decides the owning workspace, membership of it is the
  // floor, and a :memberId must belong to that project. Guests are refused
  // the writes (minRole MEMBER). On top of the guard, requireProjectMemberManager
  // applies contract §2a: a workspace OWNER/ADMIN, the manage_members
  // capability, or the caller's own OWNER/ADMIN role on the project.
  const memberGuard = workspaceGuard({
    resolvers: { projectId: projectService.resolveProject },
    belongs: projectService.memberBelongsToProject,
    rights: {
      "GET /projects/:projectId/members": { capability: "view_members" },
      "POST /projects/:projectId/members": { minRole: "MEMBER" },
      "PATCH /projects/:projectId/members/:memberId": { minRole: "MEMBER" },
      "DELETE /projects/:projectId/members/:memberId": { minRole: "MEMBER" },
    },
  });

  // After the tenancy guard: the caller must also be allowed to manage this
  // project's members (contract §2a) — otherwise 403.
  const requireProjectMemberManager: preHandlerHookHandler = async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const { projectId } = request.params as { projectId: string };
    const allowed = await projectService.canManageProjectMembers(fastify.prisma, projectId, request.user.id);
    if (!allowed) {
      return reply
        .status(403)
        .send(error("FORBIDDEN", "Only a project owner or admin, or a workspace admin, can manage this project's members"));
    }
  };
  const memberWrite = [memberGuard, requireProjectMemberManager];

  // GET /projects/:projectId/members
  fastify.get<{ Params: { projectId: string } }>(
    "/projects/:projectId/members",
    { preHandler: memberGuard },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const members = await fastify.prisma.projectMember.findMany({
        where: { projectId: request.params.projectId },
      });
      const userIds = members.map((m) => m.userId);
      const users = await fastify.prisma.user.findMany({
        where: { id: { in: userIds } },
        select: { id: true, name: true, email: true, avatarUrl: true },
      });
      const userMap = new Map(users.map((u) => [u.id, u]));
      const data = members.map((m) => ({
        id: m.id,
        userId: m.userId,
        role: m.role,
        user: userMap.get(m.userId) ?? { id: m.userId, name: null, email: "", avatarUrl: null },
      }));
      return reply.send(success(data));
    },
  );

  // POST /projects/:projectId/members
  fastify.post<{ Params: { projectId: string } }>("/projects/:projectId/members", { preHandler: memberWrite }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const body = request.body as { userId: string; role?: string };
    if (!body?.userId) return reply.status(400).send(error("BAD_REQUEST", "userId is required"));

    const project = await fastify.prisma.project.findUnique({ where: { id: request.params.projectId } });
    if (!project) return reply.status(404).send(error("NOT_FOUND", "Project not found"));

    const wsMember = await fastify.prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId: project.workspaceId, userId: body.userId },
        isActive: true,
        workspace: { deletedAt: null },
      },
    });
    if (!wsMember) return reply.status(400).send(error("BAD_REQUEST", "User is not a workspace member"));

    const existing = await fastify.prisma.projectMember.findUnique({
      where: { projectId_userId: { projectId: project.id, userId: body.userId } },
    });
    if (existing) return reply.status(409).send(error("CONFLICT", "User is already a project member"));

    const member = await fastify.prisma.projectMember.create({
      data: {
        projectId: project.id,
        userId: body.userId,
        role: (body.role as "OWNER" | "ADMIN" | "MEMBER" | "GUEST") ?? "MEMBER",
      },
    });
    return reply.status(201).send(success(member));
  });

  // PATCH /projects/:projectId/members/:memberId
  fastify.patch<{ Params: { projectId: string; memberId: string } }>("/projects/:projectId/members/:memberId", { preHandler: memberWrite }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    const body = request.body as { role: string };
    if (!body?.role) return reply.status(400).send(error("BAD_REQUEST", "role is required"));

    const member = await fastify.prisma.projectMember.findUnique({ where: { id: request.params.memberId } });
    if (!member || member.projectId !== request.params.projectId) {
      return reply.status(404).send(error("NOT_FOUND", "Member not found"));
    }

    const updated = await fastify.prisma.projectMember.update({
      where: { id: request.params.memberId },
      data: { role: body.role as "OWNER" | "ADMIN" | "MEMBER" | "GUEST" },
    });
    return reply.send(success(updated));
  });

  // DELETE /projects/:projectId/members/:memberId
  fastify.delete<{ Params: { projectId: string; memberId: string } }>("/projects/:projectId/members/:memberId", { preHandler: memberWrite }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const member = await fastify.prisma.projectMember.findUnique({ where: { id: request.params.memberId } });
    if (!member || member.projectId !== request.params.projectId) {
      return reply.status(404).send(error("NOT_FOUND", "Member not found"));
    }

    await fastify.prisma.projectMember.delete({ where: { id: request.params.memberId } });
    return reply.send(success({ deleted: true }));
  });

  // GET /projects/:projectId/statuses — the statuses valid for this project:
  // the standard ones plus any other value its tasks use, with counts (spec 080
  // R14, T047). The permission plugin answers a foreign or missing project 404.
  fastify.get<{ Params: { projectId: string } }>(
    "/projects/:projectId/statuses",
    { preHandler: fastify.requirePermission("PROJECT", "VIEW", (req) => (req.params as Record<string, string>)["projectId"]) },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const statuses = await projectService.listProjectStatuses(fastify.prisma, request.params.projectId);
      return reply.send(success(statuses));
    },
  );

  // ─── Project Views ──────────────────────────────────────────

  // GET /projects/:projectId/views
  fastify.get<{ Params: { projectId: string } }>("/projects/:projectId/views", { preHandler: fastify.requirePermission("PROJECT", "VIEW", (req) => (req.params as Record<string, string>)["projectId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const result = await projectViewService.listViews(fastify.prisma, request.params.projectId, request.user.id);
    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });

  // POST /projects/:projectId/views
  fastify.post<{ Params: { projectId: string } }>("/projects/:projectId/views", { preHandler: fastify.requirePermission("PROJECT", "EDIT", (req) => (req.params as Record<string, string>)["projectId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(CreateProjectViewSchema, request.body);
    const result = await projectViewService.createView(fastify.prisma, request.params.projectId, request.user.id, data);

    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.status(201).send(success(result.data));
  });

  // PATCH /projects/:projectId/views/:viewId
  fastify.patch<{ Params: { projectId: string; viewId: string } }>("/projects/:projectId/views/:viewId", { preHandler: fastify.requirePermission("PROJECT", "EDIT", (req) => (req.params as Record<string, string>)["projectId"]) }, async (request, reply) => {
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));

    const data = validate(UpdateProjectViewSchema, request.body);
    const result = await projectViewService.updateView(
      fastify.prisma,
      request.params.viewId,
      request.user.id,
      data,
      request.params.projectId,
    );

    if (isServiceError(result)) {
      const status = result.error === "NOT_FOUND" ? 404 : 403;
      return reply.status(status).send(error(result.error, result.message));
    }
    return reply.send(success(result.data));
  });
}
