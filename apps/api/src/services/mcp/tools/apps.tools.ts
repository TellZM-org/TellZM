/**
 * MCP tools for Composable Apps (feature 056).
 *
 * Read scope (`apps.read`): list / get apps + components + wires +
 * instances + templates.
 * Write scope (`apps.write`): app + component + wire CRUD, instance
 * lifecycle, template install.
 *
 * The underlying services apply the per-app permission model
 * (editScope / useScope / per-user overrides). MCP scope is the outer
 * gate.
 */
import * as appService from "../../apps/app.service.js";
import * as componentService from "../../apps/component.service.js";
import * as wireService from "../../apps/wire.service.js";
import * as instanceService from "../../apps/instance.service.js";
import * as templateService from "../../apps/template.service.js";
import { appReader } from "../../apps/parts.js";
import type {
  AppComponentKind,
  AppEditScope,
  AppInstanceStatus,
  AppUseScope,
  AttachAppInstancePointerInput,
  CreateAppComponentInput,
  CreateAppInput,
  CreateAppInstanceInput,
  CreateWireInput,
  UpdateAppComponentInput,
  UpdateAppInput,
  UpdateAppInstanceInput,
  UpdateWireInput,
} from "@axon/shared-types";
import { PLAN_LIMIT_EXCEEDED } from "@axon/shared-types";
import type { ToolDefinition } from "./types.js";
import { boolArg, numberArg, resolveCallerRole, stringArg, stringArrayArg } from "./types.js";
import { assertAppInWorkspace } from "./tenancy.js";
import { McpPlanError } from "../errors.js";

export function getAppsTools(): ToolDefinition[] {
  return [
    // ─── Apps (read) ─────────────────────────────────────────────

    {
      name: "list_apps",
      description:
        "List apps in the connected workspace the caller can view. Returns name, slug, icon, color, scopes, design version, plus computed `canEdit`, `componentCount`, `instanceCount`.",
      requiredScope: "apps.read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const caller = await resolveCallerRole(ctx);
        const data = await appService.listApps(ctx.prisma, ctx.connection.workspaceId, caller);
        return { apps: data, total: data.length };
      },
    },

    {
      name: "get_app",
      description: "Fetch one app by id. Returns the app + its components + wires.",
      requiredScope: "apps.read",
      inputSchema: {
        type: "object",
        properties: { appId: { type: "string" } },
        required: ["appId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        if (!appId) throw new Error("appId is required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const result = await appService.getApp(ctx.prisma, appId, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        const reader = await appReader(ctx.prisma, caller.userId, ctx.connection.workspaceId);
        const [components, wires] = await Promise.all([
          componentService.listComponents(ctx.prisma, appId, reader),
          wireService.listWires(ctx.prisma, appId, reader),
        ]);
        return { app: result.data, components, wires };
      },
    },

    // ─── Apps (write) ────────────────────────────────────────────

    {
      name: "create_app",
      description: "Create a new app. After creation, add components and wires. Color is hex #RRGGBB.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "1–80 chars" },
          description: { type: "string" },
          icon: { type: "string", description: "Lucide icon name" },
          color: { type: "string" },
          editScope: { type: "string", enum: ["CREATOR_ONLY", "CREATOR_AND_ADMINS", "ANYONE"] },
          useScope: { type: "string", enum: ["MEMBERS", "MEMBERS_AND_GUESTS"] },
        },
        required: ["name", "color"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const caller = await resolveCallerRole(ctx);
        const input: CreateAppInput = {
          name: String(args["name"]),
          color: String(args["color"]),
          description: stringArg(args, "description") ?? null,
          icon: stringArg(args, "icon") ?? null,
          editScope: stringArg(args, "editScope") as AppEditScope | undefined,
          useScope: stringArg(args, "useScope") as AppUseScope | undefined,
        };
        const result = await appService.createApp(ctx.prisma, null, ctx.connection.workspaceId, input, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "update_app",
      description: "Patch app metadata. Bumps designVersion on structural changes.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          name: { type: "string" },
          description: { type: ["string", "null"] },
          icon: { type: ["string", "null"] },
          color: { type: "string" },
          editScope: { type: "string", enum: ["CREATOR_ONLY", "CREATOR_AND_ADMINS", "ANYONE"] },
          useScope: { type: "string", enum: ["MEMBERS", "MEMBERS_AND_GUESTS"] },
          primaryActionComponentId: { type: ["string", "null"] },
          pinnedSortOrder: { type: "number" },
        },
        required: ["appId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        if (!appId) throw new Error("appId is required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const patch: UpdateAppInput = {};
        if (typeof args["name"] === "string") patch.name = args["name"] as string;
        if ("description" in args) patch.description = (args["description"] as string | null) ?? null;
        if ("icon" in args) patch.icon = (args["icon"] as string | null) ?? null;
        if (typeof args["color"] === "string") patch.color = args["color"] as string;
        if (typeof args["editScope"] === "string") patch.editScope = args["editScope"] as AppEditScope;
        if (typeof args["useScope"] === "string") patch.useScope = args["useScope"] as AppUseScope;
        if ("primaryActionComponentId" in args) patch.primaryActionComponentId = (args["primaryActionComponentId"] as string | null) ?? null;
        if (typeof args["pinnedSortOrder"] === "number") patch.pinnedSortOrder = args["pinnedSortOrder"] as number;
        const result = await appService.updateApp(ctx.prisma, null, appId, patch, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "delete_app",
      description:
        "Soft-delete an app. cascadePrimitives controls what happens to the app's underlying primitives: 'none' keeps everything, 'created-by-app' deletes only primitives created via this app, 'all' deletes every component's primitive. Only what the user may delete directly is deleted; the rest stays and is named in `keptPrimitives`. Use dryRun: true first: it deletes nothing and returns what would be deleted and what would be kept.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          cascadePrimitives: { type: "string", enum: ["none", "created-by-app", "all"] },
          dryRun: { type: "boolean", description: "Delete nothing; return { deleted, kept }." },
        },
        required: ["appId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        if (!appId) throw new Error("appId is required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const cascade = (stringArg(args, "cascadePrimitives") as "none" | "created-by-app" | "all" | undefined) ?? "none";
        if (boolArg(args, "dryRun")) {
          const preview = await appService.appDeletionPreview(ctx.prisma, appId, { cascadePrimitives: cascade }, caller);
          if (!preview.ok) throw new Error(`${preview.error.code}: ${preview.error.message}`);
          return preview.data;
        }
        const result = await appService.deleteApp(ctx.prisma, null, appId, { cascadePrimitives: cascade }, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "duplicate_app",
      description: "Clone an app's design (components + wires) into a new app. Underlying primitives are NOT cloned — the new app references the same primitive ids. What is closed to the user is left out and listed in `leftOut`.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          name: { type: "string", description: "Optional new name; defaults to '<original> (copy)'" },
        },
        required: ["appId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        if (!appId) throw new Error("appId is required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const result = await appService.duplicateApp(
          ctx.prisma,
          null,
          appId,
          stringArg(args, "name"),
          caller,
        );
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    // ─── App components (write) ──────────────────────────────────

    {
      name: "add_app_component",
      description:
        "Add a component referencing an existing primitive. kind ∈ FORM | PROJECT | PROCESS | SUB_CALENDAR | WORKFLOW | PAGE. primitiveId is the id of an existing entity in the workspace.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          kind: { type: "string", enum: ["FORM", "PROJECT", "PROCESS", "SUB_CALENDAR", "WORKFLOW", "PAGE"] },
          primitiveId: { type: "string" },
          label: { type: "string" },
          config: { type: "object" },
        },
        required: ["appId", "kind", "primitiveId", "label"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        if (!appId) throw new Error("appId is required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const input: CreateAppComponentInput = {
          kind: stringArg(args, "kind") as AppComponentKind,
          primitiveId: String(args["primitiveId"]),
          label: String(args["label"]),
          config: (args["config"] as Record<string, unknown> | undefined) ?? {},
        };
        const result = await componentService.addComponent(ctx.prisma, null, appId, input, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "update_app_component",
      description: "Patch a component's label, config, or sortOrder.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          componentId: { type: "string" },
          label: { type: "string" },
          config: { type: "object" },
          sortOrder: { type: "number" },
        },
        required: ["appId", "componentId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        const componentId = stringArg(args, "componentId");
        if (!appId || !componentId) throw new Error("appId and componentId are required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const patch: UpdateAppComponentInput = {};
        if (typeof args["label"] === "string") patch.label = args["label"] as string;
        if (args["config"] && typeof args["config"] === "object") patch.config = args["config"] as Record<string, unknown>;
        if (typeof args["sortOrder"] === "number") patch.sortOrder = args["sortOrder"] as number;
        const result = await componentService.updateComponent(ctx.prisma, null, appId, componentId, patch, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "delete_app_component",
      description: "Remove a component from an app. Wires referencing it are deleted in the same transaction.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          componentId: { type: "string" },
        },
        required: ["appId", "componentId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        const componentId = stringArg(args, "componentId");
        if (!appId || !componentId) throw new Error("appId and componentId are required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const result = await componentService.deleteComponent(ctx.prisma, null, appId, componentId, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "reorder_app_components",
      description: "Set the sortOrder for the supplied component ids in the order given.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          componentIds: { type: "array", items: { type: "string" } },
        },
        required: ["appId", "componentIds"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        const ids = stringArrayArg(args, "componentIds") ?? [];
        if (!appId) throw new Error("appId is required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const items = ids.map((id, index) => ({ id, sortOrder: index }));
        const result = await componentService.reorderComponents(ctx.prisma, null, appId, items, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    // ─── App wires (write) ───────────────────────────────────────

    {
      name: "create_app_wire",
      description:
        "Wire a source event on one component to a target action on another (or the same) component. sourceEvent is a TriggerType (e.g. form.submitted, project.task_status_changed); targetAction is an ActionType. Set populatesInstancePointer + instancePointerField to mark the wire as the one that fills an instance's pointer to the spawned primitive (e.g. projectId).",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          sourceComponentId: { type: ["string", "null"] },
          sourceEvent: { type: "string" },
          condition: {
            type: "object",
            description:
              'Optional. null or {} for no condition (the wire always runs). Otherwise { "match": "all" | "any", "items": [{ "id": "c1", "field": "task.title", "op": "equals", "value": "..." }] }. An item may also be a nested group of the same shape (nesting is capped). Each condition id is unique within the wire. A malformed condition is refused with a VALIDATION_ERROR naming the problem.',
          },
          targetComponentId: { type: ["string", "null"] },
          targetAction: { type: "string" },
          actionConfig: { type: "object" },
          isPrimaryActionWire: { type: "boolean" },
          populatesInstancePointer: { type: "boolean" },
          instancePointerField: {
            type: ["string", "null"],
            description: "formSubmissionId | projectId | processInstanceId | calendarEventIds | pageId",
          },
        },
        required: ["appId", "sourceEvent", "targetAction"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        if (!appId) throw new Error("appId is required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const input: CreateWireInput = {
          sourceComponentId: stringArg(args, "sourceComponentId") ?? null,
          sourceEvent: String(args["sourceEvent"]),
          condition: (args["condition"] as Record<string, unknown> | undefined) ?? null,
          targetComponentId: stringArg(args, "targetComponentId") ?? null,
          targetAction: String(args["targetAction"]),
          actionConfig: (args["actionConfig"] as Record<string, unknown> | undefined) ?? {},
          isPrimaryActionWire: boolArg(args, "isPrimaryActionWire") ?? false,
          populatesInstancePointer: boolArg(args, "populatesInstancePointer") ?? false,
          instancePointerField: stringArg(args, "instancePointerField") ?? null,
        };
        const result = await wireService.createWire(ctx.prisma, null, appId, input, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "update_app_wire",
      description: "Patch a wire — toggle enabled, change action config, change source/target. Triggers cycle detection on the wire graph.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          wireId: { type: "string" },
          enabled: { type: "boolean" },
          sourceComponentId: { type: ["string", "null"] },
          sourceEvent: { type: "string" },
          condition: {
            type: "object",
            description:
              'Optional. null or {} for no condition (the wire always runs). Otherwise { "match": "all" | "any", "items": [{ "id": "c1", "field": "task.title", "op": "equals", "value": "..." }] }. An item may also be a nested group of the same shape (nesting is capped). Each condition id is unique within the wire. A malformed condition is refused with a VALIDATION_ERROR naming the problem.',
          },
          targetComponentId: { type: ["string", "null"] },
          targetAction: { type: "string" },
          actionConfig: { type: "object" },
          isPrimaryActionWire: { type: "boolean" },
          populatesInstancePointer: { type: "boolean" },
          instancePointerField: { type: ["string", "null"] },
          sortOrder: { type: "number" },
        },
        required: ["appId", "wireId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        const wireId = stringArg(args, "wireId");
        if (!appId || !wireId) throw new Error("appId and wireId are required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const patch: UpdateWireInput = {};
        if (typeof args["enabled"] === "boolean") patch.enabled = args["enabled"] as boolean;
        if ("sourceComponentId" in args) patch.sourceComponentId = (args["sourceComponentId"] as string | null) ?? null;
        if (typeof args["sourceEvent"] === "string") patch.sourceEvent = args["sourceEvent"] as string;
        if (args["condition"] && typeof args["condition"] === "object") patch.condition = args["condition"] as Record<string, unknown>;
        if ("targetComponentId" in args) patch.targetComponentId = (args["targetComponentId"] as string | null) ?? null;
        if (typeof args["targetAction"] === "string") patch.targetAction = args["targetAction"] as string;
        if (args["actionConfig"] && typeof args["actionConfig"] === "object") patch.actionConfig = args["actionConfig"] as Record<string, unknown>;
        if (typeof args["isPrimaryActionWire"] === "boolean") patch.isPrimaryActionWire = args["isPrimaryActionWire"] as boolean;
        if (typeof args["populatesInstancePointer"] === "boolean") patch.populatesInstancePointer = args["populatesInstancePointer"] as boolean;
        if ("instancePointerField" in args) patch.instancePointerField = (args["instancePointerField"] as string | null) ?? null;
        if (typeof args["sortOrder"] === "number") patch.sortOrder = args["sortOrder"] as number;
        const result = await wireService.updateWire(ctx.prisma, null, appId, wireId, patch, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "delete_app_wire",
      description: "Remove a wire from an app.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          wireId: { type: "string" },
        },
        required: ["appId", "wireId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        const wireId = stringArg(args, "wireId");
        if (!appId || !wireId) throw new Error("appId and wireId are required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const result = await wireService.deleteWire(ctx.prisma, null, appId, wireId, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    // ─── App instances ───────────────────────────────────────────

    {
      name: "list_app_instances",
      description: "Paginated list of an app's run instances. status filter: 'active' | 'completed' | 'archived' | 'all'.",
      requiredScope: "apps.read",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          status: { type: "string", enum: ["active", "completed", "archived", "all"] },
          search: { type: "string" },
          limit: { type: "number", description: "Default 50, max 200" },
          cursor: { type: "string" },
        },
        required: ["appId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        if (!appId) throw new Error("appId is required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const result = await instanceService.listInstances(ctx.prisma, appId, caller, {
          status: (stringArg(args, "status") as AppInstanceStatus | "all" | undefined) ?? "active",
          search: stringArg(args, "search"),
          limit: numberArg(args, "limit") ?? 50,
          cursor: stringArg(args, "cursor"),
        });
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "get_app_instance",
      description: "Fetch one instance with all its linked primitives (form submission, project, process instance, calendar events, page) loaded in parallel.",
      requiredScope: "apps.read",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          instanceId: { type: "string" },
        },
        required: ["appId", "instanceId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        const instanceId = stringArg(args, "instanceId");
        if (!appId || !instanceId) throw new Error("appId and instanceId are required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const result = await instanceService.getInstanceWithPrimitives(ctx.prisma, appId, instanceId, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "create_app_instance",
      description: "Manually create an instance (without firing the primary-action wire). Pointer fields are filled in by the wire engine when wires fire; this tool just creates the bare record with a name.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          name: { type: "string" },
          metadata: { type: "object" },
        },
        required: ["appId", "name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        if (!appId) throw new Error("appId is required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const input: CreateAppInstanceInput = {
          name: String(args["name"]),
          metadata: (args["metadata"] as Record<string, unknown> | undefined) ?? {},
        };
        const result = await instanceService.createInstanceManually(ctx.prisma, null, appId, input, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "update_app_instance",
      description: "Patch an instance's name / status / metadata. Pointer fields (formSubmissionId, projectId, etc.) are engine-managed — use attach_app_instance_pointer for admin-grade pointer ops.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          instanceId: { type: "string" },
          name: { type: "string" },
          status: { type: "string", enum: ["active", "completed", "archived"] },
          metadata: { type: "object" },
        },
        required: ["appId", "instanceId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        const instanceId = stringArg(args, "instanceId");
        if (!appId || !instanceId) throw new Error("appId and instanceId are required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const patch: UpdateAppInstanceInput = {};
        if (typeof args["name"] === "string") patch.name = args["name"] as string;
        if (typeof args["status"] === "string") patch.status = args["status"] as AppInstanceStatus;
        if (args["metadata"] && typeof args["metadata"] === "object") patch.metadata = args["metadata"] as Record<string, unknown>;
        const result = await instanceService.updateInstance(ctx.prisma, null, appId, instanceId, patch, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "attach_app_instance_pointer",
      description:
        "Admin-grade tool: link an existing primitive to an instance via a single pointer field. `field` ∈ formSubmissionId | projectId | processInstanceId | calendarEventIds | pageId. `primitiveId` is the existing primitive's id (for calendarEventIds, the event's id is appended to the array).",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          instanceId: { type: "string" },
          field: {
            type: "string",
            enum: ["formSubmissionId", "projectId", "processInstanceId", "calendarEventIds", "pageId"],
          },
          primitiveId: { type: "string" },
        },
        required: ["appId", "instanceId", "field", "primitiveId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        const instanceId = stringArg(args, "instanceId");
        const field = stringArg(args, "field") as AttachAppInstancePointerInput["field"] | undefined;
        const primitiveId = stringArg(args, "primitiveId");
        if (!appId || !instanceId) throw new Error("appId and instanceId are required");
        if (!field || !primitiveId) throw new Error("field and primitiveId are required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const result = await instanceService.attachPointer(ctx.prisma, null, appId, instanceId, { field, primitiveId }, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    {
      name: "delete_app_instance",
      description:
        "Soft-delete an instance. cascadePrimitives='all' also deletes the linked project, page and form answer (an answer for good) when the user may delete them directly; the rest stays and is named in `keptPrimitives`. 'none' keeps them all. Use dryRun: true first: it deletes nothing and returns what would be deleted and what would be kept.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          appId: { type: "string" },
          instanceId: { type: "string" },
          cascadePrimitives: { type: "string", enum: ["none", "all"] },
          dryRun: { type: "boolean", description: "Delete nothing; return { deleted, kept }." },
        },
        required: ["appId", "instanceId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const appId = stringArg(args, "appId");
        const instanceId = stringArg(args, "instanceId");
        if (!appId || !instanceId) throw new Error("appId and instanceId are required");
        await assertAppInWorkspace(ctx, appId);
        const caller = await resolveCallerRole(ctx);
        const cascade = (stringArg(args, "cascadePrimitives") as "none" | "all" | undefined) ?? "none";
        if (boolArg(args, "dryRun")) {
          const preview = await instanceService.instanceDeletionPreview(ctx.prisma, appId, instanceId, cascade, caller);
          if (!preview.ok) throw new Error(`${preview.error.code}: ${preview.error.message}`);
          return preview.data;
        }
        const result = await instanceService.deleteInstance(ctx.prisma, null, appId, instanceId, cascade, caller);
        if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
        return result.data;
      },
    },

    // ─── App templates ───────────────────────────────────────────

    {
      name: "list_app_templates",
      description: "List the platform-managed app blueprints available to install (Marketing Campaign Manager, Promotions, Content Generation Engine, …).",
      requiredScope: "apps.read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const data = await templateService.listTemplates(ctx.prisma);
        return { templates: data, total: data.length };
      },
    },

    {
      name: "install_app_template",
      description:
        "Install a template into the connected workspace. Only OWNER/ADMIN can install. Creates the underlying primitives + the app + components + wires + sets the primary action, all in one call.",
      requiredScope: "apps.write",
      inputSchema: {
        type: "object",
        properties: {
          templateId: { type: "string" },
          name: { type: "string", description: "Override the template's default name" },
          color: { type: "string", description: "Override the template's default color" },
        },
        required: ["templateId"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const templateId = stringArg(args, "templateId");
        if (!templateId) throw new Error("templateId is required");
        const caller = await resolveCallerRole(ctx);
        const result = await templateService.installTemplate(
          ctx.prisma,
          null,
          ctx.connection.workspaceId,
          templateId,
          caller,
          {
            name: stringArg(args, "name"),
            color: stringArg(args, "color"),
          },
        );
        if (!result.ok) {
          if (result.error.code === PLAN_LIMIT_EXCEEDED) {
            throw new McpPlanError(result.error.code, result.error.message, result.error.details);
          }
          throw new Error(`${result.error.code}: ${result.error.message}`);
        }
        return result.data;
      },
    },
  ];
}
