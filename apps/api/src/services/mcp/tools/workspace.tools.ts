import type { ToolDefinition } from "./types.js";
import { stringArg } from "./types.js";
import * as tagService from "../../tag.service.js";
import {
  assertBaseRecordInWorkspace,
  assertBucketEntityInWorkspace,
  assertBucketOwned,
  assertCrossEntityTargetInWorkspace,
  assertNotificationOwned,
  assertProjectInWorkspace,
  assertSectionInWorkspace,
  assertTagInWorkspace,
  assertTaskInWorkspace,
  assertWorkspaceMemberUser,
} from "./tenancy.js";

export function getWorkspaceTools(): ToolDefinition[] {
  return [
    {
      name: "list_workspace_members",
      description: "List all members of the connected workspace with their names, emails, and roles.",
      requiredScope: null,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const members = await ctx.prisma.workspaceMember.findMany({
          where: { workspaceId: ctx.connection.workspaceId, isActive: true },
          include: { user: { select: { id: true, name: true, email: true } } },
        });
        return {
          members: members.map(m => ({
            userId: m.userId,
            name: m.user.name,
            email: m.user.email,
            role: m.role,
            joinedAt: m.joinedAt.toISOString(),
          })),
          total: members.length,
        };
      },
    },

    {
      name: "list_sections",
      description: "List all sections (and sub-sections/milestones) for a project. Returns id, name, color, parentSectionId, sortOrder, isMilestone, task count.",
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
        const sections = await ctx.prisma.section.findMany({
          where: { projectId, deletedAt: null },
          include: { _count: { select: { tasks: true } } },
          orderBy: { sortOrder: "asc" },
        });
        return {
          sections: sections.map(s => ({
            id: s.id,
            name: s.name,
            color: s.color,
            parentSectionId: s.parentSectionId,
            sortOrder: s.sortOrder,
            isMilestone: s.isMilestone,
            taskCount: s._count.tasks,
          })),
        };
      },
    },

    {
      name: "update_section",
      description: "Update a section's properties: name, color, description, assigneeId, startDate, dueDate, estimateMinutes.",
      requiredScope: "projects.write",
      inputSchema: {
        type: "object",
        properties: {
          sectionId: { type: "string" },
          name: { type: "string" },
          color: { type: "string" },
          description: { type: "string" },
          assigneeId: { type: "string" },
          startDate: { type: "string" },
          dueDate: { type: "string" },
          estimateMinutes: { type: "number" },
        },
        required: ["sectionId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const sectionId = stringArg(args, "sectionId");
        if (!sectionId) throw new Error("sectionId is required");
        const patch: Record<string, unknown> = {};
        if (args["name"] !== undefined) patch.name = args["name"];
        if (args["color"] !== undefined) patch.color = args["color"];
        if (args["description"] !== undefined) patch.description = args["description"];
        if (args["assigneeId"] !== undefined) patch.assigneeId = args["assigneeId"];
        if (args["startDate"] !== undefined) patch.startDate = args["startDate"] ? new Date(args["startDate"] as string) : null;
        if (args["dueDate"] !== undefined) patch.dueDate = args["dueDate"] ? new Date(args["dueDate"] as string) : null;
        if (args["estimateMinutes"] !== undefined) patch.estimateMinutes = args["estimateMinutes"];
        await assertSectionInWorkspace(ctx, sectionId);
        const updated = await ctx.prisma.section.update({ where: { id: sectionId }, data: patch });
        return { id: updated.id, name: updated.name };
      },
    },

    {
      name: "list_tags",
      description: "List all tags in the connected workspace.",
      requiredScope: "tasks.read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const tags = await ctx.prisma.tag.findMany({
          where: { workspaceId: ctx.connection.workspaceId },
          select: { id: true, name: true, color: true },
        });
        return { tags, total: tags.length };
      },
    },

    {
      name: "add_tag_to_task",
      description: "Add a tag to a task. Use list_tags to get tag IDs.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: { taskId: { type: "string" }, tagId: { type: "string" } },
        required: ["taskId", "tagId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        const tagId = stringArg(args, "tagId");
        if (!taskId || !tagId) throw new Error("taskId and tagId are required");
        await assertTaskInWorkspace(ctx, taskId);
        await assertTagInWorkspace(ctx, tagId);
        const existing = await ctx.prisma.taskTag.findFirst({ where: { taskId, tagId } });
        if (existing) return { ok: true, message: "Tag already assigned" };
        // Through the service, so the activity row is written (T033).
        const result = await tagService.addTagToTask(ctx.prisma, taskId, tagId, ctx.connection.userId);
        if ("error" in result) throw new Error(result.message);
        return { ok: true };
      },
    },

    {
      name: "remove_tag_from_task",
      description: "Remove a tag from a task.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: { taskId: { type: "string" }, tagId: { type: "string" } },
        required: ["taskId", "tagId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const taskId = stringArg(args, "taskId");
        const tagId = stringArg(args, "tagId");
        if (!taskId || !tagId) throw new Error("taskId and tagId are required");
        await assertTaskInWorkspace(ctx, taskId);
        await assertTagInWorkspace(ctx, tagId);
        // Through the service, so the activity row is written (T033).
        const result = await tagService.removeTagFromTask(ctx.prisma, taskId, tagId, ctx.connection.userId);
        if ("error" in result) throw new Error(result.message);
        return { ok: true };
      },
    },

    {
      name: "list_buckets",
      description: "List the current user's personal buckets.",
      requiredScope: null,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const buckets = await ctx.prisma.bucket.findMany({
          where: { userId: ctx.connection.userId },
          select: { id: true, name: true, color: true, sortOrder: true },
          orderBy: { sortOrder: "asc" },
        });
        return { buckets, total: buckets.length };
      },
    },

    {
      name: "assign_to_bucket",
      description: "Assign an entity (task, project, section, routine) to a personal bucket. entityType: TASK, PROJECT, SECTION, ROUTINE.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: {
          bucketId: { type: "string" },
          entityType: { type: "string", enum: ["TASK", "PROJECT", "SECTION", "ROUTINE"] },
          entityId: { type: "string" },
        },
        required: ["bucketId", "entityType", "entityId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const bucketId = stringArg(args, "bucketId");
        const entityType = stringArg(args, "entityType");
        const entityId = stringArg(args, "entityId");
        if (!bucketId || !entityType || !entityId) throw new Error("bucketId, entityType, entityId required");
        await assertBucketOwned(ctx, bucketId);
        await assertBucketEntityInWorkspace(ctx, entityType, entityId);
        const existing = await ctx.prisma.bucketAssignment.findFirst({ where: { bucketId, entityType, entityId } });
        if (existing) return { ok: true, message: "Already assigned" };
        await ctx.prisma.bucketAssignment.create({ data: { bucketId, entityType, entityId, userId: ctx.connection.userId } });
        return { ok: true };
      },
    },

    {
      name: "list_notifications",
      description: "List the current user's recent notifications (last 50).",
      requiredScope: null,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const notifications = await ctx.prisma.notification.findMany({
          where: { userId: ctx.connection.userId },
          orderBy: { createdAt: "desc" },
          take: 50,
          select: { id: true, type: true, title: true, body: true, isRead: true, data: true, createdAt: true },
        });
        return { notifications: notifications.map(n => ({ ...n, createdAt: n.createdAt.toISOString() })), total: notifications.length };
      },
    },

    {
      name: "mark_notification_read",
      description: "Mark a notification as read, or pass 'all' to mark all as read.",
      requiredScope: "tasks.write",
      inputSchema: {
        type: "object",
        properties: { notificationId: { type: "string", description: "Notification ID, or 'all' to mark all read" } },
        required: ["notificationId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const id = stringArg(args, "notificationId");
        if (!id) throw new Error("notificationId is required");
        if (id === "all") {
          await ctx.prisma.notification.updateMany({ where: { userId: ctx.connection.userId, isRead: false }, data: { isRead: true } });
        } else {
          await assertNotificationOwned(ctx, id);
          await ctx.prisma.notification.update({ where: { id }, data: { isRead: true } });
        }
        return { ok: true };
      },
    },

    {
      name: "create_cross_entity_link",
      description: "Link a data table record to a project, task, or section. Uses the CrossEntityLink table.",
      requiredScope: "base.write",
      inputSchema: {
        type: "object",
        properties: {
          recordId: { type: "string", description: "BaseRecord ID" },
          fieldId: { type: "string", description: "The relation field ID" },
          entityType: { type: "string", enum: ["project", "task", "section"] },
          entityId: { type: "string" },
        },
        required: ["recordId", "fieldId", "entityType", "entityId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const recordId = stringArg(args, "recordId");
        const fieldId = stringArg(args, "fieldId");
        const entityType = stringArg(args, "entityType");
        const entityId = stringArg(args, "entityId");
        if (!recordId || !fieldId || !entityType || !entityId) throw new Error("recordId, fieldId, entityType, entityId required");
        await assertBaseRecordInWorkspace(ctx, recordId);
        await assertCrossEntityTargetInWorkspace(ctx, entityType, entityId);
        const { createCrossEntityLink } = await import("../../base/cross-entity.service.js");
        const result = await createCrossEntityLink(ctx.prisma, {
          recordId,
          fieldId,
          entityType,
          entityId,
        });
        if ("error" in result) throw new Error(result.message);
        return result.data;
      },
    },

    {
      name: "list_cross_entity_links",
      description: "List cross-entity links for a record or for an entity. Pass either recordId+fieldId OR entityType+entityId.",
      requiredScope: "base.read",
      inputSchema: {
        type: "object",
        properties: {
          recordId: { type: "string" },
          fieldId: { type: "string" },
          entityType: { type: "string" },
          entityId: { type: "string" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const { listLinksByRecord, listLinksByEntity } = await import("../../base/cross-entity.service.js");
        const recordId = args["recordId"] as string | undefined;
        const fieldId = args["fieldId"] as string | undefined;
        if (recordId && fieldId) {
          await assertBaseRecordInWorkspace(ctx, recordId);
          const result = await listLinksByRecord(ctx.prisma, recordId, fieldId);
          if ("error" in result) throw new Error(result.message);
          return result.data;
        }
        const entityType = args["entityType"] as string | undefined;
        const entityId = args["entityId"] as string | undefined;
        if (entityType && entityId) {
          const result = await listLinksByEntity(ctx.prisma, entityType, entityId, ctx.connection.workspaceId);
          if ("error" in result) throw new Error(result.message);
          return result.data;
        }
        throw new Error("Pass recordId+fieldId or entityType+entityId");
      },
    },

    // ─── Workspace Roles (many-to-many membership) ──────────

    {
      name: "list_workspace_roles",
      description: "List all workspace roles with their member counts. Roles are named user groups used for form-process ownership, notifications, and assignments.",
      requiredScope: null,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const roles = await ctx.prisma.workspaceRole.findMany({
          where: { workspaceId: ctx.connection.workspaceId },
          include: {
            _count: { select: { roleMembers: true } },
            roleMembers: { include: { user: { select: { id: true, name: true, email: true } } } },
          },
          orderBy: { name: "asc" },
        });
        return {
          roles: roles.map(r => ({
            id: r.id,
            name: r.name,
            description: r.description,
            isBuiltIn: r.isBuiltIn,
            memberCount: r._count.roleMembers,
            members: r.roleMembers.map(rm => ({ userId: rm.userId, name: rm.user.name, email: rm.user.email })),
          })),
        };
      },
    },

    {
      name: "create_workspace_role",
      description: "Create a new workspace role (named user group). Roles can be referenced by role:<name> in form-process owner resolvers, form assignee fields, and notification recipients.",
      requiredScope: "teams.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Role key (e.g. 'activity_owner', 'ecommerce_lead')" },
          description: { type: "string" },
        },
        required: ["name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const existing = await ctx.prisma.workspaceRole.findFirst({
          where: { workspaceId: ctx.connection.workspaceId, name: args.name as string },
        });
        if (existing) throw new Error(`Role '${args.name}' already exists`);
        const role = await ctx.prisma.workspaceRole.create({
          data: {
            workspaceId: ctx.connection.workspaceId,
            name: args.name as string,
            description: (args.description as string) ?? null,
            capabilities: {},
          },
        });
        return { id: role.id, name: role.name };
      },
    },

    {
      name: "add_user_to_role",
      description: "Add a user to a workspace role. A user can belong to multiple roles simultaneously.",
      requiredScope: "teams.write",
      inputSchema: {
        type: "object",
        properties: {
          role_name: { type: "string", description: "Role name (e.g. 'ecommerce')" },
          user_id: { type: "string", description: "User ID to add" },
        },
        required: ["role_name", "user_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertWorkspaceMemberUser(ctx, args.user_id as string);
        const role = await ctx.prisma.workspaceRole.findFirst({
          where: { workspaceId: ctx.connection.workspaceId, name: args.role_name as string },
        });
        if (!role) throw new Error(`Role '${args.role_name}' not found`);
        await ctx.prisma.workspaceRoleMember.upsert({
          where: { roleId_userId: { roleId: role.id, userId: args.user_id as string } },
          update: {},
          create: { workspaceId: ctx.connection.workspaceId, roleId: role.id, userId: args.user_id as string },
        });
        return { added: true, roleName: role.name, userId: args.user_id };
      },
    },

    {
      name: "remove_user_from_role",
      description: "Remove a user from a workspace role.",
      requiredScope: "teams.write",
      inputSchema: {
        type: "object",
        properties: {
          role_name: { type: "string" },
          user_id: { type: "string" },
        },
        required: ["role_name", "user_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertWorkspaceMemberUser(ctx, args.user_id as string);
        const role = await ctx.prisma.workspaceRole.findFirst({
          where: { workspaceId: ctx.connection.workspaceId, name: args.role_name as string },
        });
        if (!role) throw new Error(`Role '${args.role_name}' not found`);
        await ctx.prisma.workspaceRoleMember.deleteMany({
          where: { roleId: role.id, userId: args.user_id as string },
        });
        return { removed: true, roleName: role.name, userId: args.user_id };
      },
    },

    {
      name: "delete_workspace_role",
      description: "Delete a workspace role. Built-in roles cannot be deleted.",
      requiredScope: "teams.write",
      inputSchema: {
        type: "object",
        properties: { role_name: { type: "string" } },
        required: ["role_name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const role = await ctx.prisma.workspaceRole.findFirst({
          where: { workspaceId: ctx.connection.workspaceId, name: args.role_name as string },
        });
        if (!role) throw new Error(`Role '${args.role_name}' not found`);
        if (role.isBuiltIn) throw new Error("Cannot delete built-in role");
        await ctx.prisma.workspaceRoleMember.deleteMany({ where: { roleId: role.id } });
        await ctx.prisma.workspaceRole.delete({ where: { id: role.id } });
        return { deleted: true, roleName: role.name };
      },
    },
  ];
}
