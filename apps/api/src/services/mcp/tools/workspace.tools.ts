import type { ToolDefinition } from "./types.js";
import { stringArg } from "./types.js";
import { answerOrOverview, CONFIRM_ACCESS_LOSS, confirmationArg } from "./access-loss.js";
import * as notificationService from "../../notification.service.js";
import * as roleService from "../../role.service.js";
import * as sectionService from "../../section.service.js";
import * as tagService from "../../tag.service.js";
import { isPendingInvite } from "../../invite.service.js";
import { shownRole } from "../../workspace.service.js";
import { getVisiblePeople, seesPerson, withoutAddress } from "../../visible-people.service.js";
import {
  assertBaseRecordInWorkspace,
  assertBucketEntityInWorkspace,
  assertBucketOwned,
  assertCrossEntityTargetInWorkspace,
  assertNotificationOwned,
  assertProjectInWorkspace,
  assertTagInWorkspace,
  assertTaskInWorkspace,
  assertWorkspaceMemberUser,
} from "./tenancy.js";
import { toolError } from "../errors.js";

export function getWorkspaceTools(): ToolDefinition[] {
  return [
    {
      name: "list_workspace_members",
      description: "List all members of the connected workspace with their names, emails, and roles. Without the right to view members only names are given, and who the owners and admins are.",
      requiredScope: null,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const members = await ctx.prisma.workspaceMember.findMany({
          where: { workspaceId: ctx.connection.workspaceId, isActive: true },
          include: { user: { select: { id: true, name: true, email: true, clerkId: true } } },
        });
        const visible = await getVisiblePeople(ctx.prisma, ctx.connection.userId, ctx.connection.workspaceId);
        const shown = members
          .filter(m => seesPerson(visible, m.userId) && (visible.all || !isPendingInvite(m)))
          .map(m => ({ ...m, user: withoutAddress(visible, m.user), complete: visible.all || m.userId === visible.viewerId || shownRole(m.role) !== null }));
        return {
          members: shown.map(m => ({
            userId: m.userId,
            name: m.user.name,
            email: m.user.email,
            role: m.complete ? m.role : null,
            joinedAt: m.complete ? m.joinedAt.toISOString() : null,
          })),
          total: shown.length,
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
        const sections = await sectionService.listSections(ctx.prisma, projectId, ctx.connection.userId);
        if ("error" in sections) throw toolError(sections);
        return {
          sections: sections.data.map(s => ({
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
        if ("error" in result) throw toolError(result);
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
        if ("error" in result) throw toolError(result);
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
      description: "List the current user's recent notifications of the connected workspace (last 50).",
      requiredScope: null,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const list = await notificationService.getNotifications(ctx.prisma, ctx.connection.userId, { limit: 50, workspaceId: ctx.connection.workspaceId });
        const notifications = list.data.map(({ id, type, title, body, isRead, data, createdAt, closed }) => ({
          id, type, title, body, isRead, data, createdAt: createdAt.toISOString(), ...(closed ? { closed } : {}),
        }));
        return { notifications, total: notifications.length };
      },
    },

    {
      name: "mark_notification_read",
      description: "Mark a notification of the connected workspace as read, or pass 'all' to mark all of them as read.",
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
          await notificationService.markAllRead(ctx.prisma, ctx.connection.userId, ctx.connection.workspaceId);
        } else {
          await assertNotificationOwned(ctx, id);
          await notificationService.markRead(ctx.prisma, id, ctx.connection.userId);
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
        const result = await createCrossEntityLink(ctx.prisma, ctx.connection.userId, {
          recordId,
          fieldId,
          entityType,
          entityId,
        });
        if ("error" in result) throw toolError(result);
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
          const result = await listLinksByRecord(ctx.prisma, ctx.connection.userId, recordId, fieldId);
          if ("error" in result) throw toolError(result);
          return result.data;
        }
        const entityType = args["entityType"] as string | undefined;
        const entityId = args["entityId"] as string | undefined;
        if (entityType && entityId) {
          const result = await listLinksByEntity(ctx.prisma, ctx.connection.userId, entityType, entityId, ctx.connection.workspaceId);
          if ("error" in result) throw toolError(result);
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
        const visible = await getVisiblePeople(ctx.prisma, ctx.connection.userId, ctx.connection.workspaceId);
        return {
          roles: roles.map(r => ({
            id: r.id,
            name: r.name,
            description: r.description,
            isBuiltIn: r.isBuiltIn,
            memberCount: r._count.roleMembers,
            members: r.roleMembers
              .filter(rm => seesPerson(visible, rm.userId))
              .map(rm => withoutAddress(visible, rm.user))
              .map(({ id, name, email }) => ({ userId: id, name, email })),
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
        const { workspaceId, userId } = ctx.connection;
        const role = await roleService.createRole(
          ctx.prisma,
          workspaceId,
          { name: args.name as string, description: (args.description as string | undefined) ?? "", capabilities: {} },
          userId,
        );
        if ("error" in role) throw toolError(role);
        return { id: role.data.id, name: role.data.name };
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
        const { workspaceId, userId } = ctx.connection;
        const added = await roleService.addPersonToRole(ctx.prisma, workspaceId, args.role_name as string, args.user_id as string, userId);
        if ("error" in added) throw toolError(added);
        return { added: true, roleName: added.data.roleName, userId: args.user_id };
      },
    },

    {
      name: "remove_user_from_role",
      description: "Remove a user from a workspace role. Asks for a confirmation first when projects would close to them.",
      requiredScope: "teams.write",
      inputSchema: {
        type: "object",
        properties: {
          role_name: { type: "string" },
          user_id: { type: "string" },
          confirm_access_loss: CONFIRM_ACCESS_LOSS,
        },
        required: ["role_name", "user_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertWorkspaceMemberUser(ctx, args.user_id as string);
        const { workspaceId, userId } = ctx.connection;
        const [roleName, personId] = [args.role_name as string, args.user_id as string];
        const removed = await roleService.removePersonFromRole(ctx.prisma, workspaceId, roleName, personId, userId, confirmationArg(args));
        return answerOrOverview(removed, (data) => ({ removed: true, roleName: data.roleName, userId: personId }));
      },
    },

    {
      name: "delete_workspace_role",
      description: "Delete a workspace role. Its people and teams get the built-in role Member. Built-in roles cannot be deleted. Asks for a confirmation first when projects would close to somebody.",
      requiredScope: "teams.write",
      inputSchema: {
        type: "object",
        properties: { role_name: { type: "string" }, confirm_access_loss: CONFIRM_ACCESS_LOSS },
        required: ["role_name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const role = await ctx.prisma.workspaceRole.findFirst({
          where: { workspaceId: ctx.connection.workspaceId, name: args.role_name as string },
        });
        if (!role) throw new Error(`Role '${args.role_name}' not found`);
        const { workspaceId, userId } = ctx.connection;
        const deleted = await roleService.deleteRole(ctx.prisma, role.id, workspaceId, userId, confirmationArg(args));
        return answerOrOverview(deleted, () => ({ deleted: true, roleName: role.name }));
      },
    },
  ];
}
