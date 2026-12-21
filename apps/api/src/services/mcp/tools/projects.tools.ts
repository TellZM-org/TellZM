import * as projectService from "../../project.service.js";
import * as sectionService from "../../section.service.js";
import * as customFieldService from "../../custom-field.service.js";
import { DEFAULT_PMO_SECTIONS, type ProjectDocumentSection } from "@axon/shared-types";
import type { ToolDefinition } from "./types.js";
import { stringArg } from "./types.js";
import {
  assertProjectFieldInWorkspace,
  assertProjectInWorkspace,
  assertSectionInWorkspace,
  assertTaskInWorkspace,
  assertTeamInWorkspace,
  assertWorkspaceMemberUser,
} from "./tenancy.js";
import { throwMcpIfPlanError } from "../errors.js";
import type { ToolContext } from "./types.js";

/**
 * Contract §2a: only a workspace OWNER/ADMIN, a holder of manage_members, or
 * the project's own OWNER/ADMIN may change who is on a project — the same
 * rule as the REST routes, for the person behind the connection.
 */
async function assertCanManageProjectMembers(ctx: ToolContext, projectId: string): Promise<void> {
  const allowed = await projectService.canManageProjectMembers(ctx.prisma, projectId, ctx.connection.userId);
  if (!allowed) {
    throw new Error("Only a project owner or admin, or a workspace admin, can manage this project's members");
  }
}

export function getProjectsTools(): ToolDefinition[] {
  return [
    {
      name: "list_projects",
      description:
        "List every project in the connected workspace that the user can view. Returns id, name, description, color, status, and task/section counts.",
      requiredScope: "projects.read",
      inputSchema: {
        type: "object",
        properties: {},
        additionalProperties: false,
      },
      handler: async (_args, ctx) => {
        const result = await projectService.listProjects(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
        );
        if ("error" in result) {
          throw new Error(result.message);
        }
        return {
          items: result.data.map((p) => ({
            id: p.id,
            name: p.name,
            description: p.description,
            color: p.color,
            status: p.status,
            defaultView: p.defaultView,
            teamId: (p as Record<string, unknown>)["teamId"] ?? null,
            sectionCount: p._count?.sections ?? 0,
            taskCount: p._count?.tasks ?? 0,
            createdAt: p.createdAt.toISOString(),
            updatedAt: p.updatedAt.toISOString(),
          })),
        };
      },
    },
    {
      name: "get_project",
      description:
        "Get one project's full detail — name, description, color, status, sections, and task/section counts. Pass `projectId` from list_projects.",
      requiredScope: "projects.read",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "The project's id" },
        },
        required: ["projectId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        if (!projectId) throw new Error("projectId is required");
        await assertProjectInWorkspace(ctx, projectId);
        const project = await projectService.getProject(
          ctx.prisma,
          projectId,
          ctx.connection.userId,
        );
        if (!project) {
          throw new Error("Project not found or you do not have access");
        }
        // Also fetch sections for a richer view
        const sections = await ctx.prisma.section.findMany({
          where: { projectId, deletedAt: null },
          orderBy: { sortOrder: "asc" },
          select: {
            id: true,
            name: true,
            color: true,
            parentSectionId: true,
            isMilestone: true,
            sortOrder: true,
            teamId: true,
          },
        });
        // Fetch project members
        const memberRows = await ctx.prisma.projectMember.findMany({
          where: { projectId },
        });
        const memberUserIds = memberRows.map((m) => m.userId);
        const users = memberUserIds.length > 0
          ? await ctx.prisma.user.findMany({
              where: { id: { in: memberUserIds } },
              select: { id: true, name: true, email: true },
            })
          : [];
        const userMap = new Map(users.map((u) => [u.id, u]));
        const members = memberRows.map((m) => ({
          id: m.id,
          userId: m.userId,
          role: m.role,
          name: userMap.get(m.userId)?.name ?? null,
          email: userMap.get(m.userId)?.email ?? null,
        }));
        return {
          id: project.id,
          name: project.name,
          description: project.description,
          color: project.color,
          status: project.status,
          defaultView: project.defaultView,
          teamId: (project as Record<string, unknown>)["teamId"] ?? null,
          sectionCount: project._count?.sections ?? 0,
          taskCount: project._count?.tasks ?? 0,
          sections,
          members,
          createdAt: project.createdAt.toISOString(),
          updatedAt: project.updatedAt.toISOString(),
        };
      },
    },
    {
      name: "create_project",
      description:
        "Create a new project in the connected workspace. Accepts name, description, color (hex), icon, and defaultView (BOARD / LIST / TABLE / TIMELINE / CALENDAR). Returns the created project.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Project name" },
          description: { type: "string" },
          color: { type: "string", description: "Hex color like #7C6FF7" },
          icon: { type: "string" },
          defaultView: {
            type: "string",
            enum: ["BOARD", "LIST", "TABLE", "TIMELINE", "CALENDAR"],
          },
          teamId: { type: "string", description: "Assign the project to a team" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const name = stringArg(args, "name");
        if (!name) throw new Error("name is required");
        const result = await projectService.createProject(
          ctx.prisma,
          ctx.connection.workspaceId,
          ctx.connection.userId,
          {
            name,
            description: stringArg(args, "description"),
            color: stringArg(args, "color"),
            icon: stringArg(args, "icon"),
            defaultView: stringArg(args, "defaultView") as
              | "BOARD"
              | "LIST"
              | "TABLE"
              | "TIMELINE"
              | "CALENDAR"
              | undefined,
          },
        );
        throwMcpIfPlanError(result);
        if ("error" in result) throw new Error(result.message);
        const p = result.data;
        // Set teamId separately (not in the typed service input)
        const teamId = stringArg(args, "teamId");
        if (teamId) {
          await assertTeamInWorkspace(ctx, teamId);
          await ctx.prisma.project.update({ where: { id: p.id }, data: { teamId } });
        }
        return {
          id: p.id,
          name: p.name,
          description: p.description,
          color: p.color,
          status: p.status,
          defaultView: p.defaultView,
          teamId: (p as Record<string, unknown>)["teamId"] ?? null,
          sectionCount: p._count?.sections ?? 0,
          taskCount: p._count?.tasks ?? 0,
        };
      },
    },
    {
      name: "update_project",
      description:
        "Update fields on an existing project. Pass `projectId` plus any subset of: name, description, color, icon, status (ACTIVE / ARCHIVED), defaultView, teamId.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string" },
          name: { type: "string" },
          description: { type: ["string", "null"] },
          color: { type: ["string", "null"] },
          icon: { type: ["string", "null"] },
          status: { type: "string", enum: ["ACTIVE", "ARCHIVED"] },
          defaultView: {
            type: "string",
            enum: ["BOARD", "LIST", "TABLE", "TIMELINE", "CALENDAR"],
          },
          teamId: { type: ["string", "null"], description: "Assign to a team, or null to unassign" },
        },
        required: ["projectId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        if (!projectId) throw new Error("projectId is required");
        await assertProjectInWorkspace(ctx, projectId);
        const patch: Record<string, unknown> = {};
        for (const key of ["name", "description", "color", "icon", "status", "defaultView", "teamId"]) {
          if (args[key] !== undefined) patch[key] = args[key];
        }
        const result = await projectService.updateProject(
          ctx.prisma,
          projectId,
          ctx.connection.userId,
          patch as Parameters<typeof projectService.updateProject>[3],
        );
        if ("error" in result) throw new Error(result.message);
        const p = result.data;
        return {
          id: p.id,
          name: p.name,
          description: p.description,
          color: p.color,
          status: p.status,
          defaultView: p.defaultView,
          teamId: (p as Record<string, unknown>)["teamId"] ?? null,
          sectionCount: p._count?.sections ?? 0,
          taskCount: p._count?.tasks ?? 0,
        };
      },
    },
    {
      name: "create_section",
      description:
        "Create a new section (or milestone sub-section) inside a project. Pass `isMilestone: true` and a `parentSectionId` to create a nested milestone. Returns the created section.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string" },
          name: { type: "string" },
          color: { type: "string", description: "Hex color like #7C6FF7" },
          parentSectionId: {
            type: "string",
            description: "Parent section id when creating a milestone",
          },
          isMilestone: { type: "boolean" },
          sortOrder: { type: "number" },
          teamId: { type: "string", description: "Assign the section to a team" },
        },
        required: ["projectId", "name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        const name = stringArg(args, "name");
        if (!projectId || !name) throw new Error("projectId and name are required");
        await assertProjectInWorkspace(ctx, projectId);
        const result = await sectionService.createSection(
          ctx.prisma,
          projectId,
          ctx.connection.userId,
          {
            name,
            color: stringArg(args, "color"),
            parentSectionId: stringArg(args, "parentSectionId") ?? null,
            isMilestone: (args["isMilestone"] as boolean | undefined) ?? false,
            sortOrder: typeof args["sortOrder"] === "number" ? (args["sortOrder"] as number) : undefined,
          },
        );
        if ("error" in result) throw new Error(result.message);
        // Set teamId separately
        const teamId = stringArg(args, "teamId");
        if (teamId && result.data?.id) {
          await assertTeamInWorkspace(ctx, teamId);
          await ctx.prisma.section.update({ where: { id: result.data.id }, data: { teamId } });
        }
        return result.data;
      },
    },
    {
      name: "update_section",
      description:
        "Update a section or milestone. Pass `sectionId` plus any subset of: name, color, isCollapsed, parentSectionId, isMilestone, teamId, sortOrder.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          sectionId: { type: "string" },
          name: { type: "string" },
          color: { type: ["string", "null"] },
          isCollapsed: { type: "boolean" },
          parentSectionId: { type: ["string", "null"] },
          isMilestone: { type: "boolean" },
          teamId: { type: ["string", "null"], description: "Assign to a team, or null to unassign" },
          sortOrder: { type: "number" },
        },
        required: ["sectionId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const sectionId = stringArg(args, "sectionId");
        if (!sectionId) throw new Error("sectionId is required");
        await assertSectionInWorkspace(ctx, sectionId);
        const patch: Record<string, unknown> = {};
        for (const key of ["name", "color", "isCollapsed", "parentSectionId", "isMilestone", "teamId", "sortOrder"]) {
          if (args[key] !== undefined) patch[key] = args[key];
        }
        const result = await sectionService.updateSection(
          ctx.prisma,
          sectionId,
          ctx.connection.userId,
          patch as Parameters<typeof sectionService.updateSection>[3],
        );
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },
    {
      name: "delete_section",
      description:
        "Delete a section. Tasks in the section are NOT deleted — they are moved to 'No section' in the same project.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: { sectionId: { type: "string" } },
        required: ["sectionId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const sectionId = stringArg(args, "sectionId");
        if (!sectionId) throw new Error("sectionId is required");
        await assertSectionInWorkspace(ctx, sectionId);
        const result = await sectionService.deleteSection(
          ctx.prisma,
          sectionId,
          ctx.connection.userId,
        );
        if ("error" in result) throw new Error(result.message);
        return { ok: true };
      },
    },

    // ─── Project members ─────────────────────────────────

    {
      name: "list_project_members",
      description:
        "List all members of a project with their roles.",
      requiredScope: "projects.read",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "The project id" },
        },
        required: ["projectId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        if (!projectId) throw new Error("projectId is required");
        await assertProjectInWorkspace(ctx, projectId);
        const memberRows = await ctx.prisma.projectMember.findMany({
          where: { projectId },
        });
        const userIds = memberRows.map((m) => m.userId);
        const users = userIds.length > 0
          ? await ctx.prisma.user.findMany({
              where: { id: { in: userIds } },
              select: { id: true, name: true, email: true },
            })
          : [];
        const userMap = new Map(users.map((u) => [u.id, u]));
        return {
          items: memberRows.map((m) => ({
            id: m.id,
            userId: m.userId,
            role: m.role,
            name: userMap.get(m.userId)?.name ?? null,
            email: userMap.get(m.userId)?.email ?? null,
          })),
        };
      },
    },

    {
      name: "add_project_member",
      description:
        "Add a user to a project as a member. Optionally specify role (OWNER, ADMIN, MEMBER, GUEST — default MEMBER).",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "The project id" },
          userId: { type: "string", description: "The user id to add" },
          role: {
            type: "string",
            enum: ["OWNER", "ADMIN", "MEMBER", "GUEST"],
            description: "Member role (default MEMBER)",
          },
        },
        required: ["projectId", "userId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        const userId = stringArg(args, "userId");
        if (!projectId || !userId) throw new Error("projectId and userId are required");
        await assertProjectInWorkspace(ctx, projectId);
        await assertCanManageProjectMembers(ctx, projectId);
        await assertWorkspaceMemberUser(ctx, userId);
        const role = stringArg(args, "role") as "OWNER" | "ADMIN" | "MEMBER" | "GUEST" | undefined;
        const member = await ctx.prisma.projectMember.create({
          data: {
            projectId,
            userId,
            role: role ?? "MEMBER",
          },
        });
        return { id: member.id, projectId, userId, role: member.role };
      },
    },

    {
      name: "remove_project_member",
      description:
        "Remove a member from a project. Pass the membership id (from list_project_members).",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "The project id" },
          memberId: { type: "string", description: "The project member id to remove" },
        },
        required: ["projectId", "memberId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        const memberId = stringArg(args, "memberId");
        if (!projectId || !memberId) throw new Error("projectId and memberId are required");
        await assertProjectInWorkspace(ctx, projectId);
        await assertCanManageProjectMembers(ctx, projectId);
        // Verify the member belongs to this project
        const member = await ctx.prisma.projectMember.findUnique({ where: { id: memberId } });
        if (!member || member.projectId !== projectId) {
          throw new Error("Project member not found");
        }
        await ctx.prisma.projectMember.delete({ where: { id: memberId } });
        return { ok: true };
      },
    },

    // ─── Custom fields (project columns) ─────────────────

    {
      name: "list_project_fields",
      description:
        "List all custom fields (columns) defined on a project. Custom fields let you add structured data to tasks — types include TEXT, NUMBER, DATE, SELECT, MULTI_SELECT, URL, EMAIL, CHECKBOX.",
      requiredScope: "projects.read",
      inputSchema: {
        type: "object",
        properties: { projectId: { type: "string" } },
        required: ["projectId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        if (!projectId) throw new Error("projectId is required");
        await assertProjectInWorkspace(ctx, projectId);
        const result = await customFieldService.getFieldsForProject(ctx.prisma, projectId, ctx.connection.userId);
        if ("error" in result) throw new Error(result.message);
        return { fields: result.data };
      },
    },

    {
      name: "create_project_field",
      description:
        "Add a new custom field (column) to a project. Types: TEXT, NUMBER, DATE, SELECT, MULTI_SELECT, URL, EMAIL, CHECKBOX. For SELECT/MULTI_SELECT include config.options array.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string" },
          name: { type: "string", description: "Field/column name" },
          type: {
            type: "string",
            enum: ["TEXT", "NUMBER", "DATE", "SELECT", "MULTI_SELECT", "URL", "EMAIL", "CHECKBOX"],
          },
          config: {
            type: "object",
            description: "Optional config — for SELECT/MULTI_SELECT include { options: [{value, label, color?}] }",
          },
          isRequired: { type: "boolean", description: "Whether this field is required on every task" },
        },
        required: ["projectId", "name", "type"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        const name = stringArg(args, "name");
        const type = stringArg(args, "type");
        if (!projectId || !name || !type) throw new Error("projectId, name, and type are required");
        await assertProjectInWorkspace(ctx, projectId);
        const result = await customFieldService.createField(
          ctx.prisma,
          projectId,
          ctx.connection.userId,
          {
            name,
            type: type as "TEXT",
            config: (args["config"] as Record<string, unknown>) ?? undefined,
            isRequired: args["isRequired"] === true,
          } as never,
        );
        if ("error" in result) throw new Error(result.message);
        return { fieldId: result.data.id, name: result.data.name, type: result.data.type };
      },
    },

    {
      name: "update_project_field",
      description:
        "Update a custom field — change its name, type, config (options), or required status.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          fieldId: { type: "string" },
          name: { type: "string" },
          type: {
            type: "string",
            enum: ["TEXT", "NUMBER", "DATE", "SELECT", "MULTI_SELECT", "URL", "EMAIL", "CHECKBOX"],
          },
          config: { type: "object" },
          isRequired: { type: "boolean" },
        },
        required: ["fieldId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const fieldId = stringArg(args, "fieldId");
        if (!fieldId) throw new Error("fieldId is required");
        await assertProjectFieldInWorkspace(ctx, fieldId);
        const result = await customFieldService.updateField(
          ctx.prisma,
          fieldId,
          ctx.connection.userId,
          {
            name: stringArg(args, "name"),
            type: stringArg(args, "type") as "TEXT" | undefined,
            config: args["config"] as Record<string, unknown> | undefined,
            isRequired: args["isRequired"] as boolean | undefined,
          } as never,






        );
        if ("error" in result) throw new Error(result.message);
        return { fieldId: result.data.id, name: result.data.name, updated: true };
      },
    },

    {
      name: "delete_project_field",
      description: "Delete a custom field from a project. All values for this field on all tasks will be lost.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: { fieldId: { type: "string" } },
        required: ["fieldId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const fieldId = stringArg(args, "fieldId");
        if (!fieldId) throw new Error("fieldId is required");
        await assertProjectFieldInWorkspace(ctx, fieldId);
        const result = await customFieldService.deleteField(ctx.prisma, fieldId, ctx.connection.userId);
        if ("error" in result) throw new Error(result.message);
        return { deleted: true };
      },
    },

    {
      name: "set_task_field_value",
      description:
        "Set the value of a custom field on a specific task. Pass the fieldId (from list_project_fields) and the value appropriate for the field type.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          taskId: { type: "string" },
          fieldId: { type: "string" },
          value: { description: "The value — string for TEXT/URL/EMAIL, number for NUMBER, boolean for CHECKBOX, ISO date for DATE, option value for SELECT" },
        },
        required: ["taskId", "fieldId", "value"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        const fieldId = stringArg(args, "fieldId");
        if (!taskId || !fieldId) throw new Error("taskId and fieldId are required");
        await assertTaskInWorkspace(ctx, taskId);
        const result = await customFieldService.setValue(ctx.prisma, taskId, fieldId, ctx.connection.userId, args["value"]);
        if ("error" in result) throw new Error(result.message);
        return { taskId, fieldId, value: args["value"], updated: true };
      },
    },

    // ─── PMO Project Document ─────────────────────────────────

    {
      name: "get_project_document",
      description:
        "Read the PMO project document for a project — array of { key, title, content } sections " +
        "(Executive Summary, Goals & Objectives, Scope, Stakeholders, Deliverables, Timeline & Milestones, " +
        "Budget & Resources, Success Criteria, Risks & Assumptions, Communication Plan, Approvals + any custom sections). " +
        "If the project has never had its document edited, the default PMO template is seeded and returned. " +
        "Pair with set_project_document_section to fill or update individual sections.",
      requiredScope: "projects.read",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string", description: "The project's id (from list_projects)" },
        },
        required: ["projectId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        if (!projectId) throw new Error("projectId is required");

        const project = await ctx.prisma.project.findFirst({
          where: { id: projectId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true, name: true, documentSections: true },
        });
        if (!project) throw new Error("Project not found in this workspace");

        let sections = project.documentSections as ProjectDocumentSection[] | null;
        if (!sections || !Array.isArray(sections) || sections.length === 0) {
          sections = DEFAULT_PMO_SECTIONS;
          await ctx.prisma.project.update({
            where: { id: project.id },
            data: { documentSections: sections as unknown as object },
          });
        }
        return {
          projectId: project.id,
          projectName: project.name,
          sections,
        };
      },
    },

    {
      name: "set_project_document_section",
      description:
        "Update a single section of a project's PMO document. Use the section's `key` (e.g. " +
        "'executive_summary', 'objectives', 'scope', 'stakeholders', 'deliverables', 'timeline', " +
        "'budget', 'success_criteria', 'risks', 'communication', 'approvals') from get_project_document. " +
        "If the key doesn't exist, it's created (with the supplied title, or the key as a fallback). " +
        "Returns the full updated sections array.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string" },
          key: { type: "string", description: "Section key (stable identifier, e.g. 'objectives')" },
          content: {
            type: "string",
            description: "Plain-text or Markdown content for this section. Max 50,000 characters.",
          },
          title: {
            type: "string",
            description: "Optional title override. Required when adding a new section that isn't in the defaults.",
          },
        },
        required: ["projectId", "key", "content"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        const key = stringArg(args, "key");
        const title = stringArg(args, "title");
        const content = typeof args["content"] === "string" ? (args["content"] as string) : "";
        if (!projectId || !key) throw new Error("projectId and key are required");
        if (content.length > 50000) throw new Error("content exceeds 50,000 characters");

        const project = await ctx.prisma.project.findFirst({
          where: { id: projectId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true, documentSections: true },
        });
        if (!project) throw new Error("Project not found in this workspace");

        const current = (project.documentSections as ProjectDocumentSection[] | null) ?? DEFAULT_PMO_SECTIONS;
        const next = [...current];
        const idx = next.findIndex((s) => s.key === key);
        if (idx >= 0) {
          next[idx] = { ...next[idx]!, content, ...(title ? { title } : {}) };
        } else {
          next.push({ key, title: title ?? key, content });
        }

        await ctx.prisma.project.update({
          where: { id: project.id },
          data: { documentSections: next as unknown as object },
        });
        return { projectId, sections: next, updatedKey: key, created: idx < 0 };
      },
    },

    {
      name: "replace_project_document",
      description:
        "Replace the entire PMO document for a project with the supplied sections array. " +
        "Use this when generating a full document at once. Each entry needs `{ key, title, content }`. " +
        "Max 40 sections; each content max 50,000 characters. Returns the saved sections.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          projectId: { type: "string" },
          sections: {
            type: "array",
            description: "Full ordered list of document sections.",
            items: {
              type: "object",
              properties: {
                key: { type: "string" },
                title: { type: "string" },
                content: { type: "string" },
              },
              required: ["key", "title", "content"],
              additionalProperties: false,
            },
          },
        },
        required: ["projectId", "sections"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const projectId = stringArg(args, "projectId");
        const sectionsArg = args["sections"];
        if (!projectId) throw new Error("projectId is required");
        if (!Array.isArray(sectionsArg)) throw new Error("sections must be an array");
        if (sectionsArg.length > 40) throw new Error("sections exceeds 40 entries");
        const sections = sectionsArg.map((raw, i) => {
          if (!raw || typeof raw !== "object") throw new Error(`sections[${i}] must be an object`);
          const r = raw as Record<string, unknown>;
          const k = typeof r["key"] === "string" ? r["key"] : null;
          const t = typeof r["title"] === "string" ? r["title"] : null;
          const c = typeof r["content"] === "string" ? r["content"] : null;
          if (!k || !t || c === null) throw new Error(`sections[${i}] needs key/title/content`);
          if (c.length > 50000) throw new Error(`sections[${i}].content exceeds 50,000 characters`);
          return { key: k, title: t, content: c };
        });

        const project = await ctx.prisma.project.findFirst({
          where: { id: projectId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true },
        });
        if (!project) throw new Error("Project not found in this workspace");

        await ctx.prisma.project.update({
          where: { id: project.id },
          data: { documentSections: sections as unknown as object },
        });
        return { projectId, sections, sectionCount: sections.length };
      },
    },
  ];
}
