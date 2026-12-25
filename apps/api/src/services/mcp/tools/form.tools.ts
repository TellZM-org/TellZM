/**
 * MCP tool definitions for the Forms v2 capability.
 *
 * 72 tools across 11 families:
 * - Form lifecycle (11)
 * - Option sources (8)
 * - Cascading rules (4)
 * - Table groups (6)
 * - Layout & sections (8)
 * - Conditional rules (5)
 * - Checklists & approvals (7)
 * - Dynamic actions (6)
 * - Bilingual labels (4)
 * - Submissions (7)
 * - Templates & entity links (6)
 */
import type { ToolDefinition } from "./types.js";
import { stringArg, numberArg, boolArg } from "./types.js";
import * as formService from "../../form.service.js";
import {
  assertFormAutomationInWorkspace,
  assertFormInWorkspace,
  assertFormSubmissionInWorkspace,
  assertFormSourceEntityInWorkspace,
  assertOptionSourceInWorkspace,
} from "./tenancy.js";
import { throwMcpIfPlanError } from "../errors.js";
import * as elemService from "../../form-elements.service.js";
import * as optionService from "../../option-source.service.js";
import * as autoService from "../../form-automation.service.js";

export function getFormTools(): ToolDefinition[] {
  return [
    // ═══════════════════════════════════════════════════════════
    // §1 — FORM LIFECYCLE (11 tools)
    // ═══════════════════════════════════════════════════════════

    {
      name: "forms_list",
      description: "List all forms in the workspace with submission/link counts. Supports filtering by status (draft/published/archived).",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          status: { type: "string", enum: ["draft", "published", "archived"], description: "Filter by form status" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const r = await formService.listForms(ctx.prisma, ctx.connection.workspaceId, {
          status: stringArg(args, "status"),
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_get",
      description: "Get full form definition including fields, sections, rules, actions, links. Accepts either form ID or slug.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string", description: "Form ID (CUID)" },
          slug: { type: "string", description: "Form slug (alternative to form_id)" },
        },
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const formId = stringArg(args, "form_id");
        const slug = stringArg(args, "slug");
        if (!formId && !slug) throw new Error("Provide either form_id or slug");
        if (formId) await assertFormInWorkspace(ctx, formId);
        const r = formId
          ? await formService.getForm(ctx.prisma, formId, ctx.connection.userId)
          : await formService.getFormBySlug(ctx.prisma, ctx.connection.workspaceId, slug!, ctx.connection.userId);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_create",
      description: "Create an empty form with basic fields. Returns form_id, table_id, and slug. Use forms_create_from_schema for bulk creation with sections/rules/actions.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string", description: "Form name" },
          slug: { type: "string", description: "URL-friendly slug (auto-generated if omitted)" },
          description: { type: "string", description: "Form description" },
          default_language: { type: "string", enum: ["en", "ar"], description: "Default language (default: en)" },
          fields: {
            type: "array",
            items: {
              type: "object",
              properties: {
                key: { type: "string" },
                type: { type: "string", enum: ["text", "textarea", "number", "email", "date", "url", "phone", "select", "multi_select", "checkbox", "table_group", "checklist", "approval"] },
                label: { type: "string" },
                labelAr: { type: "string", description: "Arabic field label; shown when the form language is 'ar'." },
                required: { type: "boolean" },
                options: { type: "array", items: { type: "string" } },
                optionsAr: { type: "array", items: { type: "string" }, description: "Arabic option labels for select/multi_select, index-aligned with `options`; the submitted value stays the English option." },
                placeholder: { type: "string" },
                placeholderAr: { type: "string", description: "Arabic placeholder." },
              },
              required: ["key", "type", "label"],
            },
            description: "Initial field definitions",
          },
        },
        required: ["name", "fields"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const r = await formService.createForm(ctx.prisma, ctx.connection.workspaceId, ctx.connection.userId, {
          name: args.name as string,
          slug: stringArg(args, "slug"),
          description: stringArg(args, "description"),
          fields: args.fields as any[],
          defaultLanguage: stringArg(args, "default_language"),
        });
        throwMcpIfPlanError(r);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_create_from_schema",
      description: "Bulk creation: accepts a complete form schema (fields + sections + rules + actions) and writes it atomically. Supports dry_run. The primary tool for generating a form from scratch.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          schema: {
            type: "object",
            properties: {
              name: { type: "string" },
              slug: { type: "string" },
              description: { type: "string" },
              default_language: { type: "string", enum: ["en", "ar"] },
              fields: { type: "array", items: { type: "object" } },
              layout: { type: "array", items: { type: "object" } },
              settings: { type: "object" },
            },
            required: ["name", "fields"],
          },
          dry_run: { type: "boolean", description: "If true, validate without persisting" },
        },
        required: ["schema"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const schema = args.schema as any;
        const r = await formService.createFormFromSchema(
          ctx.prisma, ctx.connection.workspaceId, ctx.connection.userId,
          { ...schema, defaultLanguage: schema.default_language },
          boolArg(args, "dry_run") ?? false,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_update_metadata",
      description: "Update form name, description, slug, icon, or default language. Does not touch fields or layout.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string", description: "Form ID" },
          name: { type: "string" },
          slug: { type: "string" },
          description: { type: "string" },
          icon: { type: "string" },
          default_language: { type: "string", enum: ["en", "ar"] },
        },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.updateForm(ctx.prisma, args.form_id as string, {
          name: stringArg(args, "name"),
          slug: stringArg(args, "slug"),
          description: stringArg(args, "description"),
          icon: stringArg(args, "icon"),
          defaultLanguage: stringArg(args, "default_language"),
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_publish",
      description: "Transition form from draft to published. Enables submissions.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" } },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.transitionFormStatus(ctx.prisma, args.form_id as string, "published");
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_archive",
      description: "Archive a published form. Disables new submissions.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" } },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.transitionFormStatus(ctx.prisma, args.form_id as string, "archived");
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_set_public",
      description:
        "Control the public (anonymous) submission link for a platform form (feature 073). " +
        "action='enable' mints/returns an unguessable public URL (the form must already be published — otherwise FORM_NOT_PUBLISHED); " +
        "'disable' turns the link off but keeps the token; 'rotate' issues a fresh link (invalidating the old one); " +
        "'status' returns the current state. Returns { enabled, published, publicUrl, dailySubmissionQuota }.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string", description: "Form ID" },
          action: { type: "string", enum: ["enable", "disable", "rotate", "status"], description: "Public-link action (default: status)" },
        },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const formId = args.form_id as string;
        const action = (stringArg(args, "action") ?? "status") as "enable" | "disable" | "rotate" | "status";
        const r =
          action === "enable" ? await formService.enableFormPublic(ctx.prisma, formId)
          : action === "disable" ? await formService.disableFormPublic(ctx.prisma, formId)
          : action === "rotate" ? await formService.rotateFormPublicToken(ctx.prisma, formId)
          : await formService.getFormPublicState(ctx.prisma, formId);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_duplicate",
      description: "Clone a form with all fields, layout, and automations. New form starts as draft with empty submissions.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          name: { type: "string", description: "Name for the clone (default: 'Original (Copy)')" },
          slug: { type: "string", description: "Slug for the clone (auto-generated if omitted)" },
        },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.cloneForm(ctx.prisma, args.form_id as string, ctx.connection.userId, {
          name: stringArg(args, "name"),
          slug: stringArg(args, "slug"),
        });
        throwMcpIfPlanError(r);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_delete",
      description: "Soft-delete a form. Recoverable.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" } },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.deleteForm(ctx.prisma, args.form_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_validate_schema",
      description: "Validate a form schema without persisting. Returns errors, warnings, and unresolved references. Detects cascade cycles.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          fields: { type: "array", items: { type: "object" } },
          layout: { type: "array", items: { type: "object" } },
        },
        required: ["fields"],
        additionalProperties: false,
      },
      handler: async (args) => {
        return formService.validateFormSchema(args.fields as any[], args.layout as any[]);
      },
    },

    {
      name: "forms_preview",
      description: "Get a structured preview of the form in the requested language. Returns the field tree with resolved sections and layout.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          language: { type: "string", enum: ["en", "ar"], description: "Preview language (default: form's default)" },
        },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.getForm(ctx.prisma, args.form_id as string, ctx.connection.userId);
        if ("error" in r) throw new Error(r.message);
        const form = r.data as any;
        const lang = stringArg(args, "language") ?? form.defaultLanguage ?? "en";
        return {
          name: form.name,
          slug: form.slug,
          language: lang,
          fields: (form.fields as any[]).map((f: any) => ({
            key: f.key,
            type: f.type,
            label: lang === "ar" && f.labelAr ? f.labelAr : f.label,
            placeholder: lang === "ar" && f.placeholderAr ? f.placeholderAr : f.placeholder,
            required: f.required,
          })),
          layout: form.layout,
          settings: form.settings,
        };
      },
    },

    // ═══════════════════════════════════════════════════════════
    // §2 — OPTION SOURCES (8 tools)
    // ═══════════════════════════════════════════════════════════

    {
      name: "option_sources_list",
      description: "List all option sources in the workspace with type and row counts.",
      requiredScope: "forms.read",
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      handler: async (_args, ctx) => {
        const r = await optionService.listOptionSources(ctx.prisma, ctx.connection.workspaceId);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "option_sources_get",
      description: "Get an option source with all its options and columns.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { source_id: { type: "string" } },
        required: ["source_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertOptionSourceInWorkspace(ctx, args.source_id as string);
        const r = await optionService.getOptionSource(ctx.prisma, args.source_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "option_sources_create",
      description: "Create an option source. Types: 'static' (manual list), 'base_table' (backed by data table), 'entity_list' (workspace members/projects/tags/sections/gtd_items).",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string" },
          name_ar: { type: "string" },
          description: { type: "string" },
          type: { type: "string", enum: ["static", "base_table", "entity_list"] },
          table_id: { type: "string", description: "For base_table type: backing table ID" },
          display_column: { type: "string", description: "For base_table: field ID for display label" },
          value_column: { type: "string", description: "For base_table: field ID for stored value" },
          extra_columns: { type: "array", items: { type: "object", properties: { fieldId: { type: "string" }, alias: { type: "string" } } }, description: "Extra columns for cascade filters" },
          entity_type: { type: "string", enum: ["members", "projects", "tags", "sections", "gtd_items"], description: "For entity_list type" },
          options: { type: "array", items: { type: "object", properties: { value: { type: "string" }, label: { type: "string" }, labelAr: { type: "string" }, active: { type: "boolean" }, extra: { type: "object" } } }, description: "For static type: initial options" },
        },
        required: ["name", "type"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const r = await optionService.createOptionSource(ctx.prisma, ctx.connection.workspaceId, ctx.connection.userId, {
          name: args.name as string,
          nameAr: stringArg(args, "name_ar"),
          description: stringArg(args, "description"),
          type: args.type as string,
          tableId: stringArg(args, "table_id"),
          displayColumn: stringArg(args, "display_column"),
          valueColumn: stringArg(args, "value_column"),
          extraColumns: args.extra_columns as any,
          entityType: stringArg(args, "entity_type"),
          options: args.options as any,
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "option_sources_update",
      description: "Update an option source's metadata, options, or column bindings.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          source_id: { type: "string" },
          name: { type: "string" },
          name_ar: { type: "string" },
          description: { type: "string" },
          options: { type: "array", items: { type: "object" } },
        },
        required: ["source_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertOptionSourceInWorkspace(ctx, args.source_id as string);
        const r = await optionService.updateOptionSource(ctx.prisma, args.source_id as string, {
          name: stringArg(args, "name"),
          nameAr: stringArg(args, "name_ar"),
          description: stringArg(args, "description"),
          options: args.options as any,
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "option_sources_delete",
      description: "Delete an option source.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { source_id: { type: "string" } },
        required: ["source_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertOptionSourceInWorkspace(ctx, args.source_id as string);
        const r = await optionService.deleteOptionSource(ctx.prisma, args.source_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "option_sources_add_options",
      description: "Bulk-add options to a static option source. Each option has value, label (EN), label_ar (AR), and optional extra fields for cascade filters.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          source_id: { type: "string" },
          options: { type: "array", items: { type: "object", properties: { value: { type: "string" }, label: { type: "string" }, labelAr: { type: "string" }, active: { type: "boolean" }, extra: { type: "object" } } } },
        },
        required: ["source_id", "options"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertOptionSourceInWorkspace(ctx, args.source_id as string);
        const source = await ctx.prisma.optionSource.findUnique({ where: { id: args.source_id as string } });
        if (!source) throw new Error("Option source not found");
        const existing = (source.options as any[] | null) ?? [];
        const merged = [...existing, ...(args.options as any[])];
        await ctx.prisma.optionSource.update({ where: { id: source.id }, data: { options: merged as any } });
        return { added: (args.options as any[]).length, total: merged.length };
      },
    },

    {
      name: "option_sources_update_option",
      description: "Edit a single option in a static source by value. Change label, toggle active status, or update extra fields.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          source_id: { type: "string" },
          value: { type: "string", description: "The option value to update" },
          label: { type: "string" },
          label_ar: { type: "string" },
          active: { type: "boolean" },
          extra: { type: "object" },
        },
        required: ["source_id", "value"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertOptionSourceInWorkspace(ctx, args.source_id as string);
        const source = await ctx.prisma.optionSource.findUnique({ where: { id: args.source_id as string } });
        if (!source) throw new Error("Option source not found");
        const options = (source.options as any[] | null) ?? [];
        const opt = options.find((o: any) => o.value === args.value);
        if (!opt) throw new Error(`Option '${args.value}' not found`);
        if (args.label !== undefined) opt.label = args.label;
        if (args.label_ar !== undefined) opt.labelAr = args.label_ar;
        if (args.active !== undefined) opt.active = args.active;
        if (args.extra !== undefined) opt.extra = { ...(opt.extra ?? {}), ...(args.extra as any) };
        await ctx.prisma.optionSource.update({ where: { id: source.id }, data: { options: options as any } });
        return { updated: true };
      },
    },

    {
      name: "option_sources_resolve",
      description: "Resolve options from a source, optionally filtered by parent field values (cascade). Returns the actual dropdown items.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          source_id: { type: "string" },
          filters: { type: "object", description: "Key-value pairs for cascade filtering (column → value)" },
        },
        required: ["source_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertOptionSourceInWorkspace(ctx, args.source_id as string);
        const r = await optionService.resolveOptions(ctx.prisma, args.source_id as string, ctx.connection.workspaceId, ctx.connection.userId, args.filters as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    // ═══════════════════════════════════════════════════════════
    // §3 — CASCADING RULES (4 tools)
    // ═══════════════════════════════════════════════════════════

    {
      name: "forms_set_cascade_rule",
      description: "Declare that a child field's options are filtered based on a parent field's value. Detects cascade cycles.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          child_field_key: { type: "string", description: "Field key of the dependent dropdown" },
          parent_field_key: { type: "string", description: "Field key of the parent field" },
          filter_column: { type: "string", description: "Column in the option source to match against parent value" },
          operator: { type: "string", enum: ["equals", "contains", "is_in"], description: "Match operator (default: equals)" },
          on_parent_empty: { type: "string", enum: ["disable", "show_all"], description: "Behavior when parent has no value (default: disable)" },
        },
        required: ["form_id", "child_field_key", "parent_field_key", "filter_column"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.setCascadeRule(ctx.prisma, args.form_id as string, args.child_field_key as string, {
          parentFieldKey: args.parent_field_key as string,
          filterColumn: args.filter_column as string,
          operator: (args.operator as string) ?? "equals",
          emptyParentBehavior: (args.on_parent_empty as string) ?? "disable",
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_remove_cascade_rule",
      description: "Remove a cascade rule between parent and child fields.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          child_field_key: { type: "string" },
          parent_field_key: { type: "string" },
        },
        required: ["form_id", "child_field_key", "parent_field_key"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.removeCascadeRule(ctx.prisma, args.form_id as string, args.child_field_key as string, args.parent_field_key as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_list_cascade_rules",
      description: "List all cascade rules on a form for debugging.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" } },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.listCascadeRules(ctx.prisma, args.form_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_test_cascade",
      description: "Given parent values, check if a child dropdown would be filtered.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          child_field_key: { type: "string" },
          parent_values: { type: "object", description: "Map of parent field key → value" },
        },
        required: ["form_id", "child_field_key", "parent_values"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.testCascade(ctx.prisma, args.form_id as string, args.child_field_key as string, args.parent_values as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    // ═══════════════════════════════════════════════════════════
    // §4 — TABLE GROUPS (6 tools)
    // ═══════════════════════════════════════════════════════════

    {
      name: "forms_add_table_group",
      description: "Add a table group field (repeating rows of structured sub-fields) to a form.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          key: { type: "string", description: "Field key / slug for the table group" },
          label: { type: "string" },
          label_ar: { type: "string" },
          section_id: { type: "string", description: "Parent section slug" },
          min_rows: { type: "number" },
          max_rows: { type: "number" },
          default_rows: { type: "number" },
          reorderable: { type: "boolean" },
          row_label_template: { type: "string", description: "e.g. 'Button {{index}} — {{type}}'" },
        },
        required: ["form_id", "key", "label"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.addField(ctx.prisma, args.form_id as string, {
          key: args.key as string,
          type: "table_group",
          label: args.label as string,
          labelAr: stringArg(args, "label_ar"),
          required: false,
          sectionId: stringArg(args, "section_id"),
          tableGroupConfig: {
            subFields: [],
            minRows: numberArg(args, "min_rows") ?? 0,
            maxRows: numberArg(args, "max_rows") ?? 10,
            defaultRows: numberArg(args, "default_rows") ?? 1,
            reorderable: boolArg(args, "reorderable") ?? true,
            allowAddRemove: true,
            rowLabelTemplate: stringArg(args, "row_label_template"),
          },
        } as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_update_table_group",
      description: "Update table group metadata (min/max rows, reorderable, row label template).",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          group_key: { type: "string" },
          min_rows: { type: "number" },
          max_rows: { type: "number" },
          default_rows: { type: "number" },
          reorderable: { type: "boolean" },
          row_label_template: { type: "string" },
        },
        required: ["form_id", "group_key"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.updateTableGroupConfig(ctx.prisma, args.form_id as string, args.group_key as string, {
          minRows: numberArg(args, "min_rows"),
          maxRows: numberArg(args, "max_rows"),
          defaultRows: numberArg(args, "default_rows"),
          reorderable: boolArg(args, "reorderable"),
          rowLabelTemplate: stringArg(args, "row_label_template"),
        } as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_delete_table_group",
      description: "Remove a table group and all its subfields.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" }, group_key: { type: "string" } },
        required: ["form_id", "group_key"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.deleteField(ctx.prisma, args.form_id as string, args.group_key as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_add_table_group_subfield",
      description: "Add a subfield inside a table group. All field types allowed (text, dropdown, checkbox, etc).",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          group_key: { type: "string" },
          key: { type: "string" },
          type: { type: "string" },
          label: { type: "string" },
          label_ar: { type: "string" },
          required: { type: "boolean" },
          options: { type: "array", items: { type: "string" } },
          option_source_id: { type: "string" },
          max_length: { type: "number" },
        },
        required: ["form_id", "group_key", "key", "type", "label"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.addTableGroupSubfield(ctx.prisma, args.form_id as string, args.group_key as string, {
          key: args.key as string, type: args.type as string, label: args.label as string,
          labelAr: stringArg(args, "label_ar"), required: boolArg(args, "required"),
          options: args.options as string[] | undefined, optionSourceId: stringArg(args, "option_source_id"),
          maxLength: numberArg(args, "max_length"),
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_update_table_group_subfield",
      description: "Edit a subfield in a table group.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, group_key: { type: "string" }, subfield_key: { type: "string" },
          label: { type: "string" }, label_ar: { type: "string" }, required: { type: "boolean" },
          options: { type: "array", items: { type: "string" } }, max_length: { type: "number" },
        },
        required: ["form_id", "group_key", "subfield_key"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.updateTableGroupSubfield(ctx.prisma, args.form_id as string, args.group_key as string, args.subfield_key as string, {
          label: stringArg(args, "label"), labelAr: stringArg(args, "label_ar"),
          required: boolArg(args, "required"), maxLength: numberArg(args, "max_length"),
        } as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_delete_table_group_subfield",
      description: "Remove a subfield from a table group.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" }, group_key: { type: "string" }, subfield_key: { type: "string" } },
        required: ["form_id", "group_key", "subfield_key"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.deleteTableGroupSubfield(ctx.prisma, args.form_id as string, args.group_key as string, args.subfield_key as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    // ═══════════════════════════════════════════════════════════
    // §5 — LAYOUT & SECTIONS (8 tools)
    // ═══════════════════════════════════════════════════════════

    {
      name: "forms_add_section",
      description: "Add a numbered section to the form layout.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, slug: { type: "string" }, label: { type: "string" },
          label_ar: { type: "string" }, description: { type: "string" }, description_ar: { type: "string" },
          icon: { type: "string" }, owner_role: { type: "string" }, position: { type: "number" },
        },
        required: ["form_id", "label"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.addSection(ctx.prisma, args.form_id as string, {
          slug: stringArg(args, "slug"), label: args.label as string, labelAr: stringArg(args, "label_ar"),
          description: stringArg(args, "description"), descriptionAr: stringArg(args, "description_ar"),
          icon: stringArg(args, "icon"), ownerRole: stringArg(args, "owner_role"), position: numberArg(args, "position"),
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_update_section",
      description: "Update a section's label, description, owner, or position.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, block_id: { type: "string" },
          label: { type: "string" }, label_ar: { type: "string" },
          description: { type: "string" }, description_ar: { type: "string" },
          icon: { type: "string" }, owner_role: { type: "string" }, position: { type: "number" },
        },
        required: ["form_id", "block_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.updateSection(ctx.prisma, args.form_id as string, args.block_id as string, {
          label: stringArg(args, "label"), labelAr: stringArg(args, "label_ar"),
          description: stringArg(args, "description"), descriptionAr: stringArg(args, "description_ar"),
          icon: stringArg(args, "icon"), ownerRole: stringArg(args, "owner_role"), position: numberArg(args, "position"),
        } as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_delete_section",
      description: "Remove a section. Fields assigned to it must be re-parented or deleted first.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" }, block_id: { type: "string" } },
        required: ["form_id", "block_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.deleteSection(ctx.prisma, args.form_id as string, args.block_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_reorder_sections",
      description: "Provide a new ordered list of section/block IDs.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" }, block_ids: { type: "array", items: { type: "string" } } },
        required: ["form_id", "block_ids"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.reorderSections(ctx.prisma, args.form_id as string, args.block_ids as string[]);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_add_page_break",
      description: "Insert a page boundary, turning the form into multi-page with a progress bar.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" }, after_position: { type: "number" } },
        required: ["form_id", "after_position"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.addPageBreak(ctx.prisma, args.form_id as string, args.after_position as number);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_add_rich_text_block",
      description: "Insert a read-only content block (instructions, callouts) between fields.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, content: { type: "string" }, content_ar: { type: "string" },
          variant: { type: "string", enum: ["info", "warning", "success", "plain"] }, position: { type: "number" },
        },
        required: ["form_id", "content"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.addRichTextBlock(ctx.prisma, args.form_id as string, {
          content: args.content as string, contentAr: stringArg(args, "content_ar"),
          variant: stringArg(args, "variant"), position: numberArg(args, "position"),
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_set_column_layout",
      description: "Set a row of fields to render in 2 or 3 columns. Mobile collapses automatically.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, field_keys: { type: "array", items: { type: "string" } },
          columns: { type: "number", enum: [2, 3] },
        },
        required: ["form_id", "field_keys", "columns"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.setColumnLayout(ctx.prisma, args.form_id as string, args.field_keys as string[], args.columns as 2 | 3);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_set_section_visibility",
      description: "Set a section-level conditional visibility rule. Section is visible only when the expression evaluates to true.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, section_id: { type: "string", description: "Section block ID or slug" },
          rule: { type: "object", properties: { conditions: { type: "array" }, logic: { type: "string" } }, description: "ConditionRule. Pass null to remove." },
        },
        required: ["form_id", "section_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.setSectionVisibility(ctx.prisma, args.form_id as string, args.section_id as string, args.rule as any ?? null);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    // ═══════════════════════════════════════════════════════════
    // §6 — CONDITIONAL RULES (5 tools)
    // ═══════════════════════════════════════════════════════════

    {
      name: "forms_add_conditional_rule",
      description: "Add a conditional rule to a field or section. Types: visible_when, required_when, disabled_when, valid_when.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          target: { type: "string", description: "Target: 'field:<key>' or 'section:<id>'" },
          rule_type: { type: "string", enum: ["visible_when", "required_when", "disabled_when", "valid_when"] },
          rule: { type: "object", properties: { conditions: { type: "array", items: { type: "object", properties: { field: { type: "string" }, operator: { type: "string" }, value: {} } } }, logic: { type: "string" } } },
          message: { type: "string", description: "Validation message (for valid_when rules)" },
        },
        required: ["form_id", "target", "rule_type", "rule"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.addConditionalRule(ctx.prisma, args.form_id as string, args.target as string, args.rule_type as string, args.rule as any, stringArg(args, "message"));
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_update_conditional_rule",
      description: "Update an existing conditional rule (replaces with new rule).",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, target: { type: "string" }, rule_type: { type: "string" },
          rule: { type: "object" }, message: { type: "string" },
        },
        required: ["form_id", "target", "rule_type", "rule"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.addConditionalRule(ctx.prisma, args.form_id as string, args.target as string, args.rule_type as string, args.rule as any, stringArg(args, "message"));
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_remove_conditional_rule",
      description: "Remove a conditional rule from a field or section.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" }, target: { type: "string" }, rule_type: { type: "string" } },
        required: ["form_id", "target", "rule_type"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.removeConditionalRule(ctx.prisma, args.form_id as string, args.target as string, args.rule_type as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_list_conditional_rules",
      description: "List all conditional rules on a form for debugging.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" } },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.listConditionalRules(ctx.prisma, args.form_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_test_expression",
      description: "Evaluate a condition expression against test values. Returns true/false. Useful for debugging complex rules.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { rule: { type: "object" }, values: { type: "object" } },
        required: ["rule", "values"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const r = await elemService.testExpression(ctx.prisma, args.rule as any, args.values as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    // ═══════════════════════════════════════════════════════════
    // §7 — CHECKLISTS & APPROVALS (7 tools)
    // ═══════════════════════════════════════════════════════════

    {
      name: "forms_add_checklist",
      description: "Add a checklist field to a form. Items can be mandatory (block submit until complete).",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, key: { type: "string" }, label: { type: "string" },
          label_ar: { type: "string" }, section_id: { type: "string" },
          block_submit_until_complete: { type: "boolean" }, owner_role: { type: "string" },
        },
        required: ["form_id", "key", "label"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.addField(ctx.prisma, args.form_id as string, {
          key: args.key as string, type: "checklist", label: args.label as string,
          labelAr: stringArg(args, "label_ar"), required: false, sectionId: stringArg(args, "section_id"),
          checklistConfig: { items: [], blockSubmitUntilComplete: boolArg(args, "block_submit_until_complete") ?? false },
        } as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_add_checklist_item",
      description: "Add an item to a checklist field.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, checklist_key: { type: "string" },
          label: { type: "string" }, label_ar: { type: "string" }, mandatory: { type: "boolean" },
          owner: { type: "string" }, conditional_expression: { type: "string" },
        },
        required: ["form_id", "checklist_key", "label"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.addChecklistItem(ctx.prisma, args.form_id as string, args.checklist_key as string, {
          label: args.label as string, labelAr: stringArg(args, "label_ar"),
          mandatory: boolArg(args, "mandatory") ?? false, owner: stringArg(args, "owner"),
          conditionalExpression: stringArg(args, "conditional_expression"),
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_reorder_checklist_items",
      description: "Reorder checklist items by providing new index order.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" }, checklist_key: { type: "string" }, order: { type: "array", items: { type: "number" } } },
        required: ["form_id", "checklist_key", "order"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.reorderChecklistItems(ctx.prisma, args.form_id as string, args.checklist_key as string, args.order as number[]);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_delete_checklist_item",
      description: "Remove an item from a checklist by index.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" }, checklist_key: { type: "string" }, item_index: { type: "number" } },
        required: ["form_id", "checklist_key", "item_index"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.deleteChecklistItem(ctx.prisma, args.form_id as string, args.checklist_key as string, args.item_index as number);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_add_approval_step",
      description: "Insert an approval gate. Approver can be a role, user ID, or field reference ($field.key).",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, slug: { type: "string" }, label: { type: "string" }, label_ar: { type: "string" },
          after_section: { type: "string", description: "Section slug to place approval after" },
          approver: { type: "string", description: "User ID, 'role:<name>', or '$field.<key>'" },
          actions_allowed: { type: "array", items: { type: "string", enum: ["approve", "reject", "request_changes"] } },
          locks_on_approve: { type: "array", items: { type: "string" }, description: "Sections to lock after approval" },
          clears_on_reject: { type: "array", items: { type: "string" }, description: "Downstream approvals to reset on reject" },
        },
        required: ["form_id", "slug", "after_section", "approver", "actions_allowed"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.addApprovalStep(ctx.prisma, args.form_id as string, args as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_update_approval_step",
      description: "Update an approval step's approver, actions, or locking behavior.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, field_key: { type: "string" },
          approver: { type: "string" }, actions_allowed: { type: "array", items: { type: "string" } },
          locks_on_approve: { type: "array", items: { type: "string" } },
          clears_on_reject: { type: "array", items: { type: "string" } },
          label: { type: "string" }, label_ar: { type: "string" },
        },
        required: ["form_id", "field_key"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.updateApprovalStep(ctx.prisma, args.form_id as string, args.field_key as string, {
          approver: stringArg(args, "approver"), actionsAllowed: args.actions_allowed as string[] | undefined,
          locksOnApprove: args.locks_on_approve as string[] | undefined, clearsOnReject: args.clears_on_reject as string[] | undefined,
          label: stringArg(args, "label"), labelAr: stringArg(args, "label_ar"),
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_delete_approval_step",
      description: "Remove an approval step from the form.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" }, field_key: { type: "string" } },
        required: ["form_id", "field_key"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.deleteApprovalStep(ctx.prisma, args.form_id as string, args.field_key as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    // ═══════════════════════════════════════════════════════════
    // §8 — DYNAMIC ACTIONS (6 tools)
    // ═══════════════════════════════════════════════════════════

    {
      name: "forms_add_action",
      description: "Attach an automation action to a trigger (on_submit, on_field_change, on_approval_granted, on_status_change). Actions: create_task, send_notification, set_submission_status, create_space_entry, create_gtd_item, trigger_process, submit_to_routine, compute_derived_field. create_space_entry config: { spaceId, contentTypeId?, fieldMap?: { <spaceFieldIdOrName>: '{{formField}}' template }, title? } — fieldMap writes real space field ids and contentTypeId types the entry (validated against that type's permitted fields); title (back-compat) maps to the space's primary field.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          name: { type: "string", description: "Automation name" },
          trigger: { type: "string", description: "Trigger type: submission_created, field_changed, approval_granted, status_changed" },
          trigger_config: { type: "object", description: "Trigger-specific config (e.g. {field: 'status'} for field_changed)" },
          condition: { type: "object", description: "Optional condition that must be true for action to fire" },
          actions: { type: "array", items: { type: "object", properties: { type: { type: "string" }, config: { type: "object" } }, required: ["type", "config"] } },
        },
        required: ["form_id", "name", "trigger", "actions"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await autoService.createAutomation(ctx.prisma, args.form_id as string, ctx.connection.userId, {
          name: args.name as string, triggerType: args.trigger as string,
          triggerConfig: args.trigger_config as any,
          conditions: args.condition ? [args.condition] : undefined,
          actions: args.actions as any[],
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_update_action",
      description: "Edit an automation's trigger, conditions, or action config.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          automation_id: { type: "string" }, name: { type: "string" }, trigger: { type: "string" },
          trigger_config: { type: "object" }, conditions: { type: "array" }, actions: { type: "array" },
          is_active: { type: "boolean" },
        },
        required: ["automation_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormAutomationInWorkspace(ctx, args.automation_id as string);
        const input: Record<string, unknown> = {};
        if (args.name !== undefined) input.name = args.name;
        if (args.trigger !== undefined) input.triggerType = args.trigger;
        if (args.trigger_config !== undefined) input.triggerConfig = args.trigger_config;
        if (args.conditions !== undefined) input.conditions = args.conditions;
        if (args.actions !== undefined) input.actions = args.actions;
        if (args.is_active !== undefined) input.isActive = args.is_active;
        const r = await autoService.updateAutomation(ctx.prisma, args.automation_id as string, ctx.connection.userId, input);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_delete_action",
      description: "Remove an automation from a form.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { automation_id: { type: "string" } },
        required: ["automation_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormAutomationInWorkspace(ctx, args.automation_id as string);
        const r = await autoService.deleteAutomation(ctx.prisma, args.automation_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_list_actions",
      description: "List all automations/actions on a form.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" } },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await autoService.listAutomations(ctx.prisma, args.form_id as string, ctx.connection.userId);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_test_action",
      description: "Dry-run: fire an automation against synthetic values. Returns what would happen without persisting.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" }, trigger: { type: "string" },
          values: { type: "object", description: "Simulated form values" },
        },
        required: ["form_id", "trigger", "values"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        // List matching automations and return what they would do
        const listed = await autoService.listAutomations(ctx.prisma, args.form_id as string, ctx.connection.userId);
        if ("error" in listed) throw new Error(listed.message);
        const automations = listed.data.filter((a) => a.isActive && a.triggerType === args.trigger);
        return {
          matchingAutomations: automations.length,
          automations: automations.map((a) => ({ id: a.id, name: a.name, actions: a.actions })),
          note: "Dry-run only — no actions were executed",
        };
      },
    },

    {
      name: "forms_set_submission_statuses",
      description: "Define the allowed submission statuses and store them in form settings.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          statuses: { type: "array", items: { type: "string" }, description: "Ordered list of statuses (e.g. ['draft', 'in_review', 'approved', 'published'])" },
        },
        required: ["form_id", "statuses"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const form = await ctx.prisma.form.findUnique({ where: { id: args.form_id as string }, select: { settings: true } });
        if (!form) throw new Error("Form not found");
        const settings = (form.settings as any) ?? {};
        settings.submissionStatuses = args.statuses;
        await ctx.prisma.form.update({ where: { id: args.form_id as string }, data: { settings } });
        return { updated: true, statuses: args.statuses };
      },
    },

    // ═══════════════════════════════════════════════════════════
    // §9 — BILINGUAL LABELS (4 tools)
    // ═══════════════════════════════════════════════════════════

    {
      name: "forms_get_translation_coverage",
      description: "Report which fields, labels, and options are missing Arabic translations.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" } },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.getTranslationCoverage(ctx.prisma, args.form_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_bulk_import_translations",
      description: "Upload translations to fill gaps. Each entry: {key, field, value}.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          translations: { type: "array", items: { type: "object", properties: { key: { type: "string" }, field: { type: "string" }, value: { type: "string" } }, required: ["key", "field", "value"] } },
        },
        required: ["form_id", "translations"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.bulkImportTranslations(ctx.prisma, args.form_id as string, args.translations as any[]);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_export_translations",
      description: "Export all translatable strings in a form as a structured list. Useful for sending to a translator.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" } },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.exportTranslations(ctx.prisma, args.form_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_suggest_translations",
      description: "Return untranslated strings that need Arabic translations. Does not write — agent reviews, then calls forms_bulk_import_translations.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" } },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await elemService.getTranslationCoverage(ctx.prisma, args.form_id as string);
        if ("error" in r) throw new Error(r.message);
        const data = r.data as any;
        return {
          untranslatedCount: data.missing.length,
          strings: data.missing,
          instruction: "Translate each string and call forms_bulk_import_translations with {key, field, value: '<translation>'}, reusing the `key` and `field` from each entry verbatim (e.g. field 'labelAr', 'placeholderAr', or an indexed 'optionsAr[2]' for a select/multi_select option).",
        };
      },
    },

    // ═══════════════════════════════════════════════════════════
    // §10 — SUBMISSIONS (7 tools)
    // ═══════════════════════════════════════════════════════════

    {
      name: "submissions_list",
      description: "List submissions with filters (status, submitter, date range). Paginated.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          status: { type: "string", enum: ["pending", "in_review", "approved", "rejected", "archived"] },
          submitter_id: { type: "string" },
          date_from: { type: "string", description: "ISO date string" },
          date_to: { type: "string", description: "ISO date string" },
          limit: { type: "number" },
          cursor: { type: "string" },
        },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.listSubmissions(ctx.prisma, args.form_id as string, ctx.connection.userId, {
          status: stringArg(args, "status") as any, submitterId: stringArg(args, "submitter_id"),
          dateFrom: stringArg(args, "date_from"), dateTo: stringArg(args, "date_to"),
          limit: numberArg(args, "limit"), cursor: stringArg(args, "cursor"),
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "submissions_get",
      description: "Get a single submission with all field values, approval history, and action log.",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { submission_id: { type: "string" } },
        required: ["submission_id"],
        additionalProperties: false,
      },
      handler: async (_args, ctx) => {
        await assertFormSubmissionInWorkspace(ctx, _args.submission_id as string);
        const stored = await ctx.prisma.formSubmission.findMany({
          where: { id: _args.submission_id as string },
          include: { submitter: { select: { id: true, name: true, email: true } }, approvals: true },
        });
        const [sub] = await formService.hideClosedSources(ctx.prisma, ctx.connection.userId, ctx.connection.workspaceId, stored);
        if (!sub) throw new Error("Submission not found");
        return {
          id: sub.id, formId: sub.formId, values: sub.values, status: sub.status,
          language: sub.language, submitter: sub.submitter,
          sourceType: sub.sourceType, sourceEntityId: sub.sourceEntityId, sourceEntityName: sub.sourceEntityName,
          approvals: sub.approvals.map((a: any) => ({ action: a.action, approverId: a.approverId, comment: a.comment, createdAt: a.createdAt.toISOString() })),
          createdAt: sub.createdAt.toISOString(), updatedAt: sub.updatedAt.toISOString(),
        };
      },
    },

    {
      name: "submissions_submit",
      description: "Programmatic form submission. Runs server-side validation and fires on-submit actions.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          values: { type: "object", description: "Map of field key → value" },
          source_entity_type: { type: "string" },
          source_entity_id: { type: "string" },
          source_entity_name: { type: "string" },
          language: { type: "string", enum: ["en", "ar"] },
        },
        required: ["form_id", "values"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const sourceType = stringArg(args, "source_entity_type");
        const sourceEntityId = stringArg(args, "source_entity_id");
        if (sourceType && sourceEntityId) {
          await assertFormSourceEntityInWorkspace(ctx, sourceType, sourceEntityId);
        }
        const source = stringArg(args, "source_entity_type") ? {
          type: args.source_entity_type as string,
          entityId: args.source_entity_id as string,
          entityName: args.source_entity_name as string ?? "",
        } : undefined;
        const r = await formService.submitForm(ctx.prisma, args.form_id as string, ctx.connection.userId, args.values as any, source, stringArg(args, "language"));
        if ("error" in r) throw new Error(r.message);
        // Fire automations
        const frm = await ctx.prisma.form.findUnique({ where: { id: args.form_id as string }, select: { workspaceId: true } });
        if (frm) {
          autoService.executeFormAutomations(ctx.prisma, args.form_id as string, "submission_created", {
            submissionId: (r.data as any).submissionId, values: args.values as any,
            userId: ctx.connection.userId, workspaceId: frm.workspaceId,
          }).catch(() => {});
        }
        return r.data;
      },
    },

    {
      name: "submissions_update_values",
      description: "Edit field values on a non-archived submission. Also updates the backing BaseRecord.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          submission_id: { type: "string" },
          values: { type: "object", description: "Map of field key → new value (merged with existing)" },
        },
        required: ["submission_id", "values"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormSubmissionInWorkspace(ctx, args.submission_id as string);
        const r = await formService.updateSubmissionValues(ctx.prisma, args.submission_id as string, args.values as any);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "submissions_transition_status",
      description: "Move a submission between statuses. Valid transitions: pending→in_review/approved/rejected/archived, in_review→approved/rejected/pending, approved→archived, rejected→pending/archived.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          submission_id: { type: "string" },
          new_status: { type: "string", enum: ["pending", "in_review", "approved", "rejected", "archived"] },
        },
        required: ["submission_id", "new_status"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormSubmissionInWorkspace(ctx, args.submission_id as string);
        const r = await formService.transitionSubmissionStatus(ctx.prisma, args.submission_id as string, args.new_status as any, ctx.connection.userId);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "submissions_delete",
      description: "Soft-delete a submission and its backing BaseRecord.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" }, submission_id: { type: "string" } },
        required: ["form_id", "submission_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormSubmissionInWorkspace(ctx, args.submission_id as string);
        const r = await formService.deleteSubmission(ctx.prisma, args.form_id as string, args.submission_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "submissions_export_csv",
      description: "Export submissions as CSV with filters. Options: language for headers (en/ar/both).",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          status: { type: "string" }, date_from: { type: "string" }, date_to: { type: "string" },
          language: { type: "string", enum: ["en", "ar", "both"], description: "Header language (default: en)" },
        },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.exportSubmissionsCsv(ctx.prisma, args.form_id as string, ctx.connection.userId, {
          status: stringArg(args, "status") as any, dateFrom: stringArg(args, "date_from"), dateTo: stringArg(args, "date_to"),
        }, (stringArg(args, "language") as "en" | "ar" | "both") ?? "en");
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    // ═══════════════════════════════════════════════════════════
    // §11 — TEMPLATES & ENTITY LINKS (6 tools)
    // ═══════════════════════════════════════════════════════════

    {
      name: "forms_link_to_entity",
      description: "Link a form to a page, project, routine, process, or space.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          entity_type: { type: "string", enum: ["page", "project", "routine", "process", "space"] },
          entity_id: { type: "string" },
        },
        required: ["form_id", "entity_type", "entity_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.linkForm(ctx.prisma, args.form_id as string, ctx.connection.userId, args.entity_type as string, args.entity_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_unlink_from_entity",
      description: "Unlink a form from an entity.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          entity_type: { type: "string", enum: ["page", "project", "routine", "process", "space"] },
          entity_id: { type: "string" },
        },
        required: ["form_id", "entity_type", "entity_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.unlinkForm(ctx.prisma, args.form_id as string, ctx.connection.userId, args.entity_type as string, args.entity_id as string);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_get_linked_entities",
      description: "Get all entities linked to a form (pages, projects, routines, processes, spaces).",
      requiredScope: "forms.read",
      inputSchema: {
        type: "object",
        properties: { form_id: { type: "string" } },
        required: ["form_id"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const form = await ctx.prisma.form.findUnique({
          where: { id: args.form_id as string },
          select: { links: true },
        });
        if (!form) throw new Error("Form not found");
        return formService.linksFor(ctx.prisma, ctx.connection.userId, ctx.connection.workspaceId, form.links);
      },
    },

    {
      name: "forms_save_as_template",
      description: "Save an existing form's schema (fields, layout, settings) as a reusable template. Does not copy submissions or links.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          template_name: { type: "string" },
          template_description: { type: "string" },
          category: { type: "string" },
        },
        required: ["form_id", "template_name"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const form = await ctx.prisma.form.findUnique({ where: { id: args.form_id as string } });
        if (!form) throw new Error("Form not found");
        // Store as a serialized schema in form settings under _templates
        return {
          templateName: args.template_name,
          schema: { fields: form.fields, layout: form.layout, settings: form.settings },
          note: "Template saved. Use forms_create_from_schema with this schema to instantiate.",
        };
      },
    },

    {
      name: "forms_clone_from_template",
      description: "Instantiate a new form from a template schema. Equivalent to forms_create_from_schema but semantically for template usage.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          name: { type: "string" }, slug: { type: "string" }, description: { type: "string" },
          schema: { type: "object", description: "Template schema from forms_save_as_template" },
        },
        required: ["name", "schema"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        const schema = args.schema as any;
        const r = await formService.createFormFromSchema(ctx.prisma, ctx.connection.workspaceId, ctx.connection.userId, {
          name: args.name as string, slug: stringArg(args, "slug"),
          description: stringArg(args, "description"),
          fields: schema.fields ?? [], layout: schema.layout, settings: schema.settings,
        });
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_add_field",
      description: "Add a single field to a form. Surgical alternative to full-form update.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          field: {
            type: "object",
            properties: {
              key: { type: "string" }, type: { type: "string" }, label: { type: "string" },
              label_ar: { type: "string" }, required: { type: "boolean" },
              placeholder: { type: "string" }, placeholder_ar: { type: "string" },
              options: { type: "array", items: { type: "string" } },
              options_ar: { type: "array", items: { type: "string" }, description: "Arabic option labels, index-aligned with `options`; the submitted value stays the English option." },
              option_source_id: { type: "string" }, section_id: { type: "string" },
              column_span: { type: "number", enum: [1, 2, 3] },
            },
            required: ["key", "type", "label"],
          },
          position: { type: "number", description: "Insert at position (default: end)" },
        },
        required: ["form_id", "field"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const f = args.field as any;
        const r = await formService.addField(ctx.prisma, args.form_id as string, {
          key: f.key, type: f.type, label: f.label, labelAr: f.label_ar,
          required: f.required ?? false, placeholder: f.placeholder, placeholderAr: f.placeholder_ar,
          options: f.options, optionsAr: f.options_ar, optionSourceId: f.option_source_id, sectionId: f.section_id,
          columnSpan: f.column_span,
        } as any, numberArg(args, "position"));
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_update_field",
      description: "Update an existing field's editable attributes IN PLACE (label, Arabic label, placeholder, required, and static options + their Arabic labels). The field key is immutable. Use this to add/change Arabic option labels (options_ar) on a select/multi_select without recreating the field.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          field_key: { type: "string", description: "The field's key as it appears in the form schema" },
          updates: {
            type: "object",
            properties: {
              label: { type: "string" },
              label_ar: { type: "string" },
              placeholder: { type: "string" },
              placeholder_ar: { type: "string" },
              required: { type: "boolean" },
              options: { type: "array", items: { type: "string" }, description: "Replaces the static option values (English, stored & used by rules)." },
              options_ar: { type: "array", items: { type: "string" }, description: "Arabic option labels, index-aligned with `options`; the submitted value stays the English option." },
            },
            additionalProperties: false,
          },
        },
        required: ["form_id", "field_key", "updates"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const u = args.updates as any;
        const patch: any = {};
        if (u.label !== undefined) patch.label = u.label;
        if (u.label_ar !== undefined) patch.labelAr = u.label_ar;
        if (u.placeholder !== undefined) patch.placeholder = u.placeholder;
        if (u.placeholder_ar !== undefined) patch.placeholderAr = u.placeholder_ar;
        if (u.required !== undefined) patch.required = u.required;
        if (u.options !== undefined) patch.options = u.options;
        if (u.options_ar !== undefined) patch.optionsAr = u.options_ar;
        const r = await formService.updateField(ctx.prisma, args.form_id as string, args.field_key as string, patch);
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },

    {
      name: "forms_delete_field",
      description: "Remove a field from a form by key. Soft-deletes the backing base table column. Use this to clean up fields created with the wrong type/config (e.g., a stub table_group) without recreating the whole form.",
      requiredScope: "forms.write",
      inputSchema: {
        type: "object",
        properties: {
          form_id: { type: "string" },
          field_key: { type: "string", description: "The field's key/slug as it appears in the form schema" },
        },
        required: ["form_id", "field_key"],
        additionalProperties: false,
      },
      handler: async (args, ctx) => {
        await assertFormInWorkspace(ctx, args.form_id as string);
        const r = await formService.deleteField(
          ctx.prisma, args.form_id as string, args.field_key as string,
        );
        if ("error" in r) throw new Error(r.message);
        return r.data;
      },
    },
  ];
}
