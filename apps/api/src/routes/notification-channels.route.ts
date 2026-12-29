import type { FastifyInstance } from "fastify";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import {
  UpdateChannelSchema,
  UpdateWorkspaceNotificationRuleSchema,
  UpdateNotificationMessageTemplateSchema,
  NOTIFICATION_TYPES,
  CHANNEL_KEYS,
  type ChannelKey,
} from "@axon/shared-types";
import {
  listChannels,
  updateChannel,
  listWorkspaceRules,
  upsertWorkspaceRule,
  deleteWorkspaceRule,
  dispatchNotification,
  listMessageTemplates,
  getMessageTemplate,
  upsertMessageTemplate,
  deleteMessageTemplate,
  listSystemRules,
  upsertSystemRule,
  deleteSystemRule,
  listSystemMessageTemplates,
  getSystemMessageTemplate,
  upsertSystemMessageTemplate,
  deleteSystemMessageTemplate,
} from "../services/notification-dispatcher.service.js";
import { refuseWithoutRight } from "../services/administrators.js";

export default async function notificationChannelsRoute(fastify: FastifyInstance) {
  // ─── Super-admin: communication channels ──────────────────

  fastify.get(
    "/admin/communication-channels",
    { preHandler: fastify.requireAdmin },
    async (_request, reply) => {
      const rows = await listChannels(fastify.prisma);
      return reply.send(success(rows));
    },
  );

  fastify.patch<{ Params: { channelKey: string } }>(
    "/admin/communication-channels/:channelKey",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      if (!(CHANNEL_KEYS as readonly string[]).includes(request.params.channelKey)) {
        return reply.status(404).send(error("NOT_FOUND", "Channel not found"));
      }
      const data = validate(UpdateChannelSchema, request.body);
      const updated = await updateChannel(fastify.prisma, request.params.channelKey, data);
      return reply.send(success(updated));
    },
  );

  // Public read for the workspace settings UI (it needs to know which channels
  // are enabled to render the right checkboxes); workspace-scoped, no PII.
  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/communication-channels",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const member = await fastify.prisma.workspaceMember.findUnique({
        where: {
          workspaceId_userId: { workspaceId: request.params.workspaceId, userId: request.user.id },
          isActive: true,
          workspace: { deletedAt: null },
        },
      });
      if (!member) return reply.status(403).send(error("FORBIDDEN", "Not a workspace member"));
      const rows = await listChannels(fastify.prisma);
      // Strip the config blob — it can hold creds; only return the toggle.
      return reply.send(
        success(
          rows.map((r) => ({
            id: r.id,
            key: r.key,
            name: r.name,
            description: r.description,
            isEnabled: r.isEnabled,
          })),
        ),
      );
    },
  );

  // ─── Workspace admin: per-type notification rules ─────────

  fastify.get<{ Params: { workspaceId: string } }>(
    "/workspaces/:workspaceId/notification-rules",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const refused = await refuseWithoutRight(fastify.prisma, { workspaceId: request.params.workspaceId, userId: request.user.id }, "access_settings");
      if (refused) return reply.status(403).send(error(refused.error, refused.message));
      const rows = await listWorkspaceRules(fastify.prisma, request.params.workspaceId);
      // Merge with the type catalogue so the UI gets one row per type, even if
      // the workspace hasn't customized it yet (in which case `channels` reflects
      // the catalogue defaults and the row is treated as `isCustom: false`).
      const byKey = new Map(rows.map((r) => [r.notificationTypeKey, r]));
      const merged = NOTIFICATION_TYPES.map((t) => {
        const rule = byKey.get(t.key);
        return {
          notificationTypeKey: t.key,
          name: t.name,
          description: t.description,
          category: t.category,
          defaultChannels: t.defaultChannels,
          channels: rule?.channels ?? t.defaultChannels,
          isEnabled: rule?.isEnabled ?? true,
          isCustom: !!rule,
        };
      });
      return reply.send(success(merged));
    },
  );

  fastify.patch<{
    Params: { workspaceId: string; typeKey: string };
  }>(
    "/workspaces/:workspaceId/notification-rules/:typeKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const refused = await refuseWithoutRight(fastify.prisma, { workspaceId: request.params.workspaceId, userId: request.user.id }, "access_settings");
      if (refused) return reply.status(403).send(error(refused.error, refused.message));
      const data = validate(UpdateWorkspaceNotificationRuleSchema, request.body);
      const updated = await upsertWorkspaceRule(fastify.prisma, {
        workspaceId: request.params.workspaceId,
        notificationTypeKey: request.params.typeKey,
        channels: data.channels as ChannelKey[] | undefined,
        isEnabled: data.isEnabled,
      });
      return reply.send(success(updated));
    },
  );

  // Reset a workspace rule back to the system default — drops the per-workspace
  // override so channel routing + isEnabled fall through to the system rule.
  fastify.delete<{ Params: { workspaceId: string; typeKey: string } }>(
    "/workspaces/:workspaceId/notification-rules/:typeKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const refused = await refuseWithoutRight(fastify.prisma, { workspaceId: request.params.workspaceId, userId: request.user.id }, "access_settings");
      if (refused) return reply.status(403).send(error(refused.error, refused.message));
      await deleteWorkspaceRule(
        fastify.prisma,
        request.params.workspaceId,
        request.params.typeKey,
      );
      return reply.send(success({ reset: true }));
    },
  );

  // ─── Workspace admin: per-(type × channel) message templates ─

  // List all templates a workspace has authored, optionally scoped to one type.
  fastify.get<{ Params: { workspaceId: string }; Querystring: { typeKey?: string } }>(
    "/workspaces/:workspaceId/notification-rules/messages",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const refused = await refuseWithoutRight(fastify.prisma, { workspaceId: request.params.workspaceId, userId: request.user.id }, "access_settings");
      if (refused) return reply.status(403).send(error(refused.error, refused.message));
      const rows = await listMessageTemplates(
        fastify.prisma,
        request.params.workspaceId,
        request.query.typeKey,
      );
      return reply.send(success(rows));
    },
  );

  // Get one specific template (one row per channel under a type).
  fastify.get<{
    Params: { workspaceId: string; typeKey: string; channelKey: string };
  }>(
    "/workspaces/:workspaceId/notification-rules/:typeKey/messages/:channelKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const refused = await refuseWithoutRight(fastify.prisma, { workspaceId: request.params.workspaceId, userId: request.user.id }, "access_settings");
      if (refused) return reply.status(403).send(error(refused.error, refused.message));
      if (!(CHANNEL_KEYS as readonly string[]).includes(request.params.channelKey)) {
        return reply.status(400).send(error("BAD_REQUEST", "Unknown channel"));
      }
      const row = await getMessageTemplate(
        fastify.prisma,
        request.params.workspaceId,
        request.params.typeKey,
        request.params.channelKey,
      );
      return reply.send(success(row));
    },
  );

  // Upsert a template (subject/body for text channels, templateId/variables
  // for WhatsApp). Empty PATCH body = "ensure row exists, no changes".
  fastify.patch<{
    Params: { workspaceId: string; typeKey: string; channelKey: string };
  }>(
    "/workspaces/:workspaceId/notification-rules/:typeKey/messages/:channelKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const refused = await refuseWithoutRight(fastify.prisma, { workspaceId: request.params.workspaceId, userId: request.user.id }, "access_settings");
      if (refused) return reply.status(403).send(error(refused.error, refused.message));
      if (!(CHANNEL_KEYS as readonly string[]).includes(request.params.channelKey)) {
        return reply.status(400).send(error("BAD_REQUEST", "Unknown channel"));
      }
      const data = validate(UpdateNotificationMessageTemplateSchema, request.body);
      const updated = await upsertMessageTemplate(fastify.prisma, {
        workspaceId: request.params.workspaceId,
        typeKey: request.params.typeKey,
        channelKey: request.params.channelKey,
        subject: data.subject ?? undefined,
        body: data.body ?? undefined,
        templateId: data.templateId ?? undefined,
        variables: data.variables,
        isEnabled: data.isEnabled,
      });
      return reply.send(success(updated));
    },
  );

  // Reset a workspace message template back to system default — drop the
  // per-(workspace, type, channel) row so the dispatcher falls through to
  // the system template (or caller's title/body).
  fastify.delete<{
    Params: { workspaceId: string; typeKey: string; channelKey: string };
  }>(
    "/workspaces/:workspaceId/notification-rules/:typeKey/messages/:channelKey",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const refused = await refuseWithoutRight(fastify.prisma, { workspaceId: request.params.workspaceId, userId: request.user.id }, "access_settings");
      if (refused) return reply.status(403).send(error(refused.error, refused.message));
      if (!(CHANNEL_KEYS as readonly string[]).includes(request.params.channelKey)) {
        return reply.status(400).send(error("BAD_REQUEST", "Unknown channel"));
      }
      await deleteMessageTemplate(
        fastify.prisma,
        request.params.workspaceId,
        request.params.typeKey,
        request.params.channelKey,
      );
      return reply.send(success({ reset: true }));
    },
  );

  // ─── Super-admin: system-wide notification defaults ─────────
  // Authoring rules + templates here sets the org-wide defaults that every
  // workspace inherits unless it creates its own override row.

  // Merged view: every NOTIFICATION_TYPES entry with its system override (if any).
  fastify.get(
    "/admin/notification-rules",
    { preHandler: fastify.requireAdmin },
    async (_request, reply) => {
      const rows = await listSystemRules(fastify.prisma);
      const byKey = new Map(rows.map((r) => [r.notificationTypeKey, r]));
      const merged = NOTIFICATION_TYPES.map((t) => {
        const sys = byKey.get(t.key);
        return {
          notificationTypeKey: t.key,
          name: t.name,
          description: t.description,
          category: t.category,
          codeDefaultChannels: t.defaultChannels,
          channels: sys?.channels ?? t.defaultChannels,
          isEnabled: sys?.isEnabled ?? true,
          isCustom: !!sys,
        };
      });
      return reply.send(success(merged));
    },
  );

  fastify.patch<{ Params: { typeKey: string } }>(
    "/admin/notification-rules/:typeKey",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      const data = validate(UpdateWorkspaceNotificationRuleSchema, request.body);
      const updated = await upsertSystemRule(fastify.prisma, {
        notificationTypeKey: request.params.typeKey,
        channels: data.channels as ChannelKey[] | undefined,
        isEnabled: data.isEnabled,
      });
      return reply.send(success(updated));
    },
  );

  // Reset a system rule to the code-level catalogue default.
  fastify.delete<{ Params: { typeKey: string } }>(
    "/admin/notification-rules/:typeKey",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      await deleteSystemRule(fastify.prisma, request.params.typeKey);
      return reply.send(success({ reset: true }));
    },
  );

  fastify.get<{ Querystring: { typeKey?: string } }>(
    "/admin/notification-rules/messages",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      const rows = await listSystemMessageTemplates(fastify.prisma, request.query.typeKey);
      return reply.send(success(rows));
    },
  );

  fastify.get<{ Params: { typeKey: string; channelKey: string } }>(
    "/admin/notification-rules/:typeKey/messages/:channelKey",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      if (!(CHANNEL_KEYS as readonly string[]).includes(request.params.channelKey)) {
        return reply.status(400).send(error("BAD_REQUEST", "Unknown channel"));
      }
      const row = await getSystemMessageTemplate(
        fastify.prisma,
        request.params.typeKey,
        request.params.channelKey,
      );
      return reply.send(success(row));
    },
  );

  fastify.patch<{ Params: { typeKey: string; channelKey: string } }>(
    "/admin/notification-rules/:typeKey/messages/:channelKey",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      if (!(CHANNEL_KEYS as readonly string[]).includes(request.params.channelKey)) {
        return reply.status(400).send(error("BAD_REQUEST", "Unknown channel"));
      }
      const data = validate(UpdateNotificationMessageTemplateSchema, request.body);
      const updated = await upsertSystemMessageTemplate(fastify.prisma, {
        typeKey: request.params.typeKey,
        channelKey: request.params.channelKey,
        subject: data.subject ?? undefined,
        body: data.body ?? undefined,
        templateId: data.templateId ?? undefined,
        variables: data.variables,
        isEnabled: data.isEnabled,
      });
      return reply.send(success(updated));
    },
  );

  fastify.delete<{ Params: { typeKey: string; channelKey: string } }>(
    "/admin/notification-rules/:typeKey/messages/:channelKey",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      if (!(CHANNEL_KEYS as readonly string[]).includes(request.params.channelKey)) {
        return reply.status(400).send(error("BAD_REQUEST", "Unknown channel"));
      }
      await deleteSystemMessageTemplate(
        fastify.prisma,
        request.params.typeKey,
        request.params.channelKey,
      );
      return reply.send(success({ reset: true }));
    },
  );

  // Super-admin test-send: fires the picked type to themselves to verify the
  // system-level routing + templates work end to end (no workspace context).
  fastify.post<{ Params: { typeKey: string } }>(
    "/admin/notification-rules/:typeKey/test",
    { preHandler: fastify.requireAdmin },
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const result = await dispatchNotification(fastify.prisma, {
        typeKey: request.params.typeKey,
        userId: request.user.id,
        workspaceId: null,
        about: null,
        title: `Test (system) notification: ${request.params.typeKey}`,
        body: "If you received this, the system-level channel routing is working.",
        data: { test: true, system: true },
      });
      return reply.send(success(result));
    },
  );

  // Test-send: lets a workspace admin verify their channel routing works
  // by firing the picked notification type to themselves.
  fastify.post<{ Params: { workspaceId: string; typeKey: string } }>(
    "/workspaces/:workspaceId/notification-rules/:typeKey/test",
    async (request, reply) => {
      if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
      const refused = await refuseWithoutRight(fastify.prisma, { workspaceId: request.params.workspaceId, userId: request.user.id }, "access_settings");
      if (refused) return reply.status(403).send(error(refused.error, refused.message));
      const result = await dispatchNotification(fastify.prisma, {
        typeKey: request.params.typeKey,
        userId: request.user.id,
        workspaceId: request.params.workspaceId,
        about: null,
        title: `Test notification: ${request.params.typeKey}`,
        body: "If you received this, the channel routing is working.",
        data: { test: true },
      });
      return reply.send(success(result));
    },
  );
}
