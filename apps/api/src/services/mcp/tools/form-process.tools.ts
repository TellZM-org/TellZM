/**
 * MCP tools for Form-based Process DAG.
 * 17 tools covering template CRUD, instance lifecycle, and simulation.
 */
import type { ToolDefinition } from "./types.js";
import { stringArg, numberArg, boolArg } from "./types.js";
import {
  assertProcessDraftInWorkspace,
  assertProcessInstanceInWorkspace,
  assertProcessTemplateInWorkspace,
} from "./tenancy.js";
import * as templateService from "../../form-process/template.service.js";
import * as engineService from "../../form-process/engine.service.js";
import * as draftService from "../../form-process/draft.service.js";
import { suggestDefaultNameTemplate, renderNameTemplate, extractFieldRefs } from "../../../lib/name-template.js";
import type { DraftFieldUpdate } from "@axon/shared-types";

export function getFormProcessTools(): ToolDefinition[] {
  return [
    // ─── Template CRUD ────────────────────────────────────────

    {
      name: "list_form_process_templates",
      description: "List all form-based process templates in the workspace.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { status: { type: "string", enum: ["DRAFT", "PUBLISHED", "ARCHIVED"] } },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const r = await templateService.listTemplates(ctx.prisma, ctx.connection.workspaceId, { status: stringArg(args, "status") });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "get_form_process_template",
      description: "Get full process template spec including nodes, edges, and joins.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { template_id: { type: "string" } },
        required: ["template_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await templateService.getTemplate(ctx.prisma, args.template_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "create_form_process_template_from_spec",
      description: "Create a form-based process template from a declarative DAG spec. Validates all referenced forms exist, checks for cycles, orphan nodes, and invalid references. Supports dry_run for validation only. Use spec.nameTemplate (e.g. \"{{title}} — {{requesting_team}}\") to write meaningful master record names from trigger field values. Each node may also carry slaHours (per-stage SLA) — independent of the template's slaHours and validated to be ≤ template ceiling.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          spec: {
            type: "object",
            properties: {
              name: { type: "string" }, nameAr: { type: "string" },
              description: { type: "string" }, descriptionAr: { type: "string" },
              triggerFormRef: { type: "string" }, masterTableId: { type: "string" },
              slaHours: { type: "number" },
              nameTemplate: {
                type: "string",
                description: "Mustache-style template rendered against trigger submission values and written to the master record's primary (Name) field. Each {{key}} reference must exist on the trigger form (validated at publish time). Example: '{{activity_name}} — {{department}}'. Omit to fall back to the auto-generated name.",
              },
              slaPolicy: {
                type: "object",
                description: "Per-template override of the SLA escalation policy. Defaults to 80% remind assignee, 100% escalate to responsible user, 150% flag SLA_BREACHED. Pass null to disable escalation entirely.",
                properties: {
                  thresholds: { type: "array", items: { type: "number" }, description: "Percent-of-SLA thresholds where actions fire (e.g. [80, 100, 150])." },
                  actions: {
                    type: "array",
                    items: {
                      type: "object",
                      properties: {
                        threshold: { type: "number" },
                        kinds: {
                          type: "array",
                          items: { type: "string", enum: ["remind_assignee", "escalate_responsible", "flag_instance"] },
                        },
                      },
                      required: ["threshold", "kinds"],
                    },
                  },
                },
                required: ["thresholds", "actions"],
              },
              nodes: { type: "array", items: { type: "object" } },
              edges: { type: "array", items: { type: "object" } },
            },
            required: ["name", "triggerFormRef", "masterTableId", "nodes", "edges"],
          },
          dry_run: { type: "boolean" },
        },
        required: ["spec"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const r = await templateService.createFromSpec(
          ctx.prisma, ctx.connection.workspaceId, ctx.connection.userId,
          args.spec as any, boolArg(args, "dry_run") ?? false,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "update_form_process_template_from_spec",
      description: "Diff-and-apply updates to an existing template. Supports dry_run.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          template_id: { type: "string" },
          spec: { type: "object" },
          dry_run: { type: "boolean" },
        },
        required: ["template_id", "spec"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await templateService.updateFromSpec(
          ctx.prisma, args.template_id as string, ctx.connection.userId, args.spec as any, boolArg(args, "dry_run") ?? false,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "suggest_form_process_name_template",
      description: "Given a trigger form ID, return a suggested nameTemplate that joins up to 3 text-like fields with em-dash separators. Authors can use this directly or as a starting point. Optionally pass sample_values to preview what the template renders to.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          trigger_form_id: { type: "string" },
          sample_values: { type: "object", description: "Optional sample trigger submission to preview the rendered name." },
        },
        required: ["trigger_form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const form = await ctx.prisma.form.findFirst({
          where: { id: args.trigger_form_id as string, workspaceId: ctx.connection.workspaceId, deletedAt: null },
          select: { id: true, slug: true, name: true, fields: true },
        });
        if (!form) throw new Error(`Form '${args.trigger_form_id}' not found`);
        const fields = ((form.fields as { key?: unknown; type?: unknown }[] | null) ?? [])
          .map(f => ({ key: String(f.key ?? ""), type: String(f.type ?? "") }))
          .filter(f => f.key.length > 0);
        const suggested = suggestDefaultNameTemplate(fields);
        const refs = extractFieldRefs(suggested);
        const sample = (args.sample_values ?? null) as Record<string, unknown> | null;
        const preview = sample && suggested ? renderNameTemplate(suggested, sample) : null;
        return {
          formId: form.id,
          formSlug: form.slug,
          suggested,
          referencedFields: refs,
          preview,
          note: suggested
            ? "Use this verbatim or replace with your own. Each {{key}} must reference a trigger-form field."
            : "No text-like fields found on the trigger form — supply your own template (e.g. '{{select_field}} #{{number_field}}').",
        };
      },
    },

    {
      name: "validate_form_process_template_spec",
      description: "Validate a template spec without persisting. Returns errors and warnings.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { spec: { type: "object" } },
        required: ["spec"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const issues = await templateService.validateSpec(ctx.prisma, ctx.connection.workspaceId, args.spec as any, {
          userId: ctx.connection.userId, storedNodes: [],
        });
        const errors = issues.filter(i => i.severity === "error");
        return { valid: errors.length === 0, issues };
      },
    },

    {
      name: "publish_form_process_template",
      description: "Transition template from DRAFT to PUBLISHED. Validates before publishing.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { template_id: { type: "string" } },
        required: ["template_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await templateService.publishTemplate(ctx.prisma, args.template_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "archive_form_process_template",
      description: "Archive a template. Running instances continue but no new instances can be triggered.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { template_id: { type: "string" } },
        required: ["template_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await templateService.archiveTemplate(ctx.prisma, args.template_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    // ─── Granular Node/Edge CRUD ──────────────────────────────

    {
      name: "add_form_process_node",
      description: "Add a node to a process template. Each node represents a form step assigned to an owner.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          template_id: { type: "string" },
          ref: { type: "string", description: "Stable slug (e.g. stage_5_message)" },
          form_id: { type: "string" }, label: { type: "string" }, label_ar: { type: "string" },
          owner_resolver: { type: "object", properties: { type: { type: "string", enum: ["user", "role", "field"] }, userId: { type: "string" }, roleKey: { type: "string" }, nodeRef: { type: "string" }, fieldKey: { type: "string" } }, required: ["type"] },
          join_behaviour: { type: "string", enum: ["wait_all", "wait_any", "fire_on_first"] },
          is_terminal: { type: "boolean" },
        },
        required: ["template_id", "ref", "form_id", "label", "owner_resolver"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await templateService.addNode(ctx.prisma, args.template_id as string, ctx.connection.userId, {
          ref: args.ref as string, formId: args.form_id as string,
          label: args.label as string, labelAr: stringArg(args, "label_ar"),
          ownerResolver: args.owner_resolver as any,
          joinBehaviour: stringArg(args, "join_behaviour") as any,
          isTerminal: boolArg(args, "is_terminal"),
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "update_form_process_node",
      description: "Update a node's owner, form, or label.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          template_id: { type: "string" }, node_ref: { type: "string" },
          form_id: { type: "string" }, label: { type: "string" }, label_ar: { type: "string" },
          owner_resolver: { type: "object" }, join_behaviour: { type: "string" }, is_terminal: { type: "boolean" },
        },
        required: ["template_id", "node_ref"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const updates: Record<string, unknown> = {};
        if (args.form_id !== undefined) updates.formId = args.form_id;
        if (args.label !== undefined) updates.label = args.label;
        if (args.label_ar !== undefined) updates.labelAr = args.label_ar;
        if (args.owner_resolver !== undefined) updates.ownerResolver = args.owner_resolver;
        if (args.join_behaviour !== undefined) updates.joinBehaviour = args.join_behaviour;
        if (args.is_terminal !== undefined) updates.isTerminal = args.is_terminal;
        const r = await templateService.updateNode(
          ctx.prisma, args.template_id as string, args.node_ref as string, ctx.connection.userId, updates as any,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "delete_form_process_node",
      description: "Remove a node. Fails if edges reference it.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { template_id: { type: "string" }, node_ref: { type: "string" } },
        required: ["template_id", "node_ref"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await templateService.deleteNode(ctx.prisma, args.template_id as string, args.node_ref as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "add_form_process_edge",
      description: "Add a transition between nodes. Kinds: forward (normal), back (rollback), skip (conditional bypass).",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          template_id: { type: "string" },
          from_ref: { type: "string" }, to_ref: { type: "string" },
          trigger: { type: "string", enum: ["on_submit", "on_approve", "on_reject", "on_field_value"] },
          kind: { type: "string", enum: ["forward", "back", "skip"] },
          condition: { type: "object", description: "ConditionRule — same DSL as Forms v2. Use $field.X for source node, $node.Y.Z for other nodes." },
          invalidates_downstream: { type: "array", items: { type: "string" }, description: "Node refs whose submissions become stale when this edge fires" },
        },
        required: ["template_id", "from_ref", "to_ref", "trigger", "kind"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await templateService.addEdge(ctx.prisma, args.template_id as string, {
          fromRef: args.from_ref as string, toRef: args.to_ref as string,
          trigger: args.trigger as any, kind: args.kind as any,
          condition: args.condition as any,
          invalidatesDownstream: args.invalidates_downstream as string[],
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "update_form_process_edge",
      description: "Update an edge's condition, kind, or invalidation list.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          template_id: { type: "string" }, from_ref: { type: "string" }, to_ref: { type: "string" },
          trigger: { type: "string" }, kind: { type: "string" },
          condition: { type: "object" }, invalidates_downstream: { type: "array", items: { type: "string" } },
        },
        required: ["template_id", "from_ref", "to_ref"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await templateService.updateEdge(ctx.prisma, args.template_id as string, args.from_ref as string, args.to_ref as string, {
          trigger: stringArg(args, "trigger") as any, kind: stringArg(args, "kind") as any,
          condition: args.condition as any, invalidatesDownstream: args.invalidates_downstream as string[],
        } as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "delete_form_process_edge",
      description: "Remove a transition between nodes.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { template_id: { type: "string" }, from_ref: { type: "string" }, to_ref: { type: "string" } },
        required: ["template_id", "from_ref", "to_ref"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await templateService.deleteEdge(ctx.prisma, args.template_id as string, args.from_ref as string, args.to_ref as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    // ─── Instance Lifecycle ───────────────────────────────────

    {
      name: "list_form_process_instances",
      description: "List running and completed instances of a template.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          template_id: { type: "string" }, status: { type: "string", enum: ["ACTIVE", "COMPLETED", "CANCELLED"] },
          limit: { type: "number" }, cursor: { type: "string" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const r = await engineService.listInstances(ctx.prisma, ctx.connection.workspaceId, ctx.connection.userId, {
          templateId: stringArg(args, "template_id"), status: stringArg(args, "status"),
          limit: numberArg(args, "limit"), cursor: stringArg(args, "cursor"),
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "get_form_process_instance",
      description: "Get full instance state including active nodes, transition log, and comments.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { instance_id: { type: "string" } },
        required: ["instance_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessInstanceInWorkspace(ctx, args.instance_id as string);
        const r = await engineService.getInstance(ctx.prisma, args.instance_id as string, ctx.connection.userId);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "trigger_form_process",
      description: "Programmatically start a new process instance. Creates master record and activates first nodes.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          template_id: { type: "string" },
          values: { type: "object", description: "Trigger form field values" },
        },
        required: ["template_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await engineService.triggerInstance(
          ctx.prisma, args.template_id as string, ctx.connection.userId, (args.values ?? {}) as Record<string, unknown>,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "transition_form_process_instance",
      description: "Force a transition on an instance (admin override). Audit-logged.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          instance_id: { type: "string" }, node_ref: { type: "string" },
          action: { type: "string", enum: ["submit", "reject", "cancel"] },
          submission_id: { type: "string" }, values: { type: "object" },
          to_node_ref: { type: "string", description: "Required for reject — back-edge target" },
          comment: { type: "string" },
        },
        required: ["instance_id", "node_ref", "action"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessInstanceInWorkspace(ctx, args.instance_id as string);
        const action = args.action as string;
        if (action === "submit") {
          // The engine stores the submission id on the instance and later
          // resolves its values by id alone — the submission must belong to
          // this instance's template (a node form), or a foreign workspace's
          // submission could be read into this instance. The synthetic
          // "admin-override" default is not an id and skips the check.
          const submissionId = args.submission_id as string | undefined;
          if (submissionId) {
            const inst = await ctx.prisma.formProcessInstance.findFirst({
              where: { id: args.instance_id as string, workspaceId: ctx.connection.workspaceId },
              select: { template: { select: { triggerFormId: true, nodes: true } } },
            });
            const nodeFormIds = ((inst?.template.nodes as Array<{ formId?: string }> | null) ?? [])
              .map((n) => n.formId)
              .filter((id): id is string => typeof id === "string" && id.length > 0);
            const sub = await ctx.prisma.formSubmission.findFirst({
              where: { id: submissionId, formId: { in: [inst?.template.triggerFormId ?? "", ...nodeFormIds] } },
              select: { id: true },
            });
            if (!sub) throw new Error("Submission not found");
          }
          const r = await engineService.submitStep(
            ctx.prisma, args.instance_id as string, args.node_ref as string, ctx.connection.userId,
            (args.submission_id as string) ?? "admin-override", (args.values ?? {}) as Record<string, unknown>,
            stringArg(args, "comment"),
          );
          if ("error" in r) throw new Error(r.message);
          return r.data;
        }
        if (action === "reject") {
          const r = await engineService.rejectStep(
            ctx.prisma, args.instance_id as string, args.node_ref as string,
            args.to_node_ref as string, ctx.connection.userId, stringArg(args, "comment"),
          );
          if ("error" in r) throw new Error(r.message);
          return r.data;
        }
        if (action === "cancel") {
          const r = await engineService.cancelInstance(ctx.prisma, args.instance_id as string);
          if ("error" in r) throw new Error(r.message);
          return r.data;
        }
        throw new Error(`Unknown action: ${action}`);
      },
    },

    {
      name: "cancel_form_process_instance",
      description: "Abort an active instance.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { instance_id: { type: "string" } },
        required: ["instance_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessInstanceInWorkspace(ctx, args.instance_id as string);
        const r = await engineService.cancelInstance(ctx.prisma, args.instance_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    // ─── Draft trigger flow (US7, feature 053) ────────────────

    {
      name: "get_form_process_draft",
      description: "Get a draft by id. Each Trigger-instance click mints a new draft row; multiple drafts per (workspace, template) are now allowed.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { draft_id: { type: "string" } },
        required: ["draft_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessDraftInWorkspace(ctx, args.draft_id as string);
        const r = await draftService.getDraftById(ctx.prisma, args.draft_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "create_form_process_draft",
      description: "Create a fresh empty draft for (workspaceId, templateId). The previous draft (if any) keeps its row.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { template_id: { type: "string" } },
        required: ["template_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await draftService.createDraft(
          ctx.prisma,
          ctx.connection.workspaceId,
          args.template_id as string,
          ctx.connection.userId,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "update_form_process_draft_fields",
      description: "Patch one or more fields in the specified draft. Last-write-wins per field. Each entry: { stage_ref, field_key, value }. Stage refs unknown to the template are silently dropped.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          draft_id: { type: "string" },
          fields: {
            type: "array",
            items: {
              type: "object",
              properties: {
                stage_ref: { type: "string" },
                field_key: { type: "string" },
                value: {},
              },
              required: ["stage_ref", "field_key"],
            },
          },
        },
        required: ["draft_id", "fields"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessDraftInWorkspace(ctx, args.draft_id as string);
        const rawFields = Array.isArray(args.fields) ? (args.fields as Array<Record<string, unknown>>) : [];
        const fields: DraftFieldUpdate[] = rawFields.map((f) => ({
          stageRef: String(f["stage_ref"] ?? ""),
          fieldKey: String(f["field_key"] ?? ""),
          value: f["value"] ?? null,
        })).filter((f) => f.stageRef && f.fieldKey);
        const r = await draftService.patchDraftFields(
          ctx.prisma,
          args.draft_id as string,
          ctx.connection.userId,
          fields,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "discard_form_process_draft",
      description: "Delete a draft by id. Cascades to its revisions. Co-editors notified via socket.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { draft_id: { type: "string" } },
        required: ["draft_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessDraftInWorkspace(ctx, args.draft_id as string);
        const r = await draftService.discardDraft(
          ctx.prisma,
          args.draft_id as string,
          ctx.connection.userId,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "submit_form_process_draft",
      description: "Submit a draft by id. Triggers a process instance via the engine, packaging non-trigger-stage values as prefills. Deletes the draft on success.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { draft_id: { type: "string" } },
        required: ["draft_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessDraftInWorkspace(ctx, args.draft_id as string);
        const r = await draftService.submitDraft(
          ctx.prisma,
          args.draft_id as string,
          ctx.connection.userId,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "accept_form_process_prefills",
      description: "Accept the pre-filled values that were carried into a node from a draft submission. The owner of the node must accept before the node can be submitted. Audit-logged in the instance's transition log as a 'prefill_accepted' event.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          instance_id: { type: "string" },
          node_ref: { type: "string" },
        },
        required: ["instance_id", "node_ref"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessInstanceInWorkspace(ctx, args.instance_id as string);
        const r = await engineService.acceptPrefills(
          ctx.prisma,
          args.instance_id as string,
          args.node_ref as string,
          ctx.connection.userId,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    // ─── Feature 054: Stage Action Buttons ────────────────────

    {
      name: "fire_form_process_action",
      description: "Fire one of the five stage-button actions (request, review, cancel, reject, complete) on an active form-process instance. The instance status is set per the action's lifecycle (request/review keep ACTIVE, cancel→CANCELLED, complete→COMPLETED, reject→REJECTED). Cancel and Reject require a non-empty reason (1–500 chars). The active node is resolved from the instance unless `node_ref` is provided (required when multiple nodes are active).",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          instance_id: { type: "string" },
          action_type: { type: "string", enum: ["request", "review", "cancel", "reject", "complete"] },
          node_ref: { type: "string" },
          reason: { type: "string" },
          comment: { type: "string" },
          values: { type: "object" },
          submission_id: { type: "string" },
        },
        required: ["instance_id", "action_type"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessInstanceInWorkspace(ctx, args.instance_id as string);
        const instanceId = args.instance_id as string;
        let nodeRef = stringArg(args, "node_ref");
        if (!nodeRef) {
          const inst = await ctx.prisma.formProcessInstance.findUnique({
            where: { id: instanceId },
            select: { activeNodeRefs: true },
          });
          const active = (inst?.activeNodeRefs as string[] | null) ?? [];
          if (active.length !== 1) {
            throw new Error(active.length === 0
              ? "Instance has no active nodes."
              : `Instance has ${active.length} active nodes; specify node_ref.`);
          }
          nodeRef = active[0]!;
        }
        const r = await engineService.applyAction(
          ctx.prisma,
          instanceId,
          nodeRef,
          args.action_type as "request" | "review" | "cancel" | "reject" | "complete",
          ctx.connection.userId,
          {
            submissionId: stringArg(args, "submission_id"),
            values: args.values as Record<string, unknown> | undefined,
            reason: stringArg(args, "reason"),
            comment: stringArg(args, "comment"),
          },
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "resume_form_process_instance",
      description: "Resume a REJECTED form-process instance back to ACTIVE. Caller must equal the instance's triggeredById (the process owner). Re-resolves the active node's owner via the standard owner-resolver.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { instance_id: { type: "string" } },
        required: ["instance_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessInstanceInWorkspace(ctx, args.instance_id as string);
        const r = await engineService.resumeRejected(
          ctx.prisma,
          args.instance_id as string,
          ctx.connection.userId,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "simulate_form_process_run",
      description: "Given a template + scripted step submissions, return what the engine would do at each step. Critical for verification. Does not persist anything.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          template_id: { type: "string" },
          steps: {
            type: "array",
            items: {
              type: "object",
              properties: {
                stepNumber: { type: "number" }, action: { type: "string", enum: ["submit", "reject", "skip"] },
                nodeRef: { type: "string" }, values: { type: "object" },
              },
              required: ["stepNumber", "action", "nodeRef"],
            },
          },
        },
        required: ["template_id", "steps"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertProcessTemplateInWorkspace(ctx, args.template_id as string);
        const r = await engineService.simulateRun(ctx.prisma, args.template_id as string, args.steps as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },
  ];
}
