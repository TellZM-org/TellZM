import { randomBytes, randomUUID } from "node:crypto";
import type { PrismaClient, Prisma } from "@prisma/client";
import type { DetailedResult, ServiceResult } from "../lib/service-result.js";
import { evaluateRule, validateSubmission } from "../lib/form-conditions.js";
import type { BelongsFn } from "../lib/workspace-guard.js";
import { isActiveWorkspaceMember } from "../lib/workspace-guard.js";
import { mayReadForm } from "./form-process/step-holder-access.js";
import { hasCapability } from "./permission-resolver.service.js";
import type {
  FormStatus,
  SubmissionStatus,
  FormFieldType,
  FormPublicStateDTO,
  PublicPlatformFormSchema,
  PublicPlatformFormSubmitResult,
  FieldValue,
} from "@axon/shared-types";
import {
  PUBLIC_FORM_HONEYPOT_FIELD_KEY,
  answerTextForField,
  csvCell,
  isAnswerFile,
  type FormFieldDef as SharedFormFieldDef,
} from "@axon/shared-types";
import { reportError } from "../lib/instrument.js";
import { columnShape } from "./base/field-types.js";
import { refuseActions } from "./form-automation.service.js";
import { publishRecordWrite } from "./base/base-record.service.js";
import { publishWorkflowEvents } from "./workflow/events.js";
import { cancelWaitingRuns } from "./workflow/waiting-runs.js";
import { ITEM_DELETED } from "./workflow/run-reasons.js";
import { namedSources, refuseForeignSources, resolveOptions } from "./option-source.service.js";
import { PROJECT_KINDS, followsProject, namesOfOpen } from "./linked-entity.service.js";
import type { QuotaLogger, QuotaRedis } from "./data-table-api/daily-write-quota.js";
import {
  consumeFormDailySubmissionQuota,
  releaseFormDailySubmissionQuota,
} from "./base/form-daily-submission-quota.js";
import { assertCanCreate } from "../edition/entitlements.js";
import {
  findPriorSubmission,
  hasLockRedis,
  identifierLockKey,
  isBlank,
  isPublicPlatformFormFieldAllowed,
  releaseIdentifierLock,
  stripHoneypot,
  tryAcquireIdentifierLock,
  type FormLockRedis,
} from "./base/public-form-hardening.js";
import { createNotification } from "./notification.service.js";
import { getVisiblePeople, withoutAddress } from "./visible-people.service.js";

// ─── Types ──────────────────────────────────────────────────

type FormFieldDef = {
  key: string;
  type: string;
  label: string;
  required: boolean;
  options?: string[];
  optionsAr?: string[];
  placeholder?: string;
  optionSourceId?: string;
  cascadeRules?: unknown[];
  visibilityRule?: unknown;
  requiredRule?: unknown;
  validationRule?: unknown;
  disableRule?: unknown;
  columnSpan?: number;
  sectionId?: string;
  labelAr?: string;
  placeholderAr?: string;
  helperText?: string;
  helperTextAr?: string;
  tableGroupConfig?: unknown;
  checklistConfig?: unknown;
  approvalConfig?: unknown;
  display?: "dropdown" | "radio";
  optionsLayout?: "vertical" | "horizontal";
  maxSelect?: number;
};

type FieldMapping = { formFieldKey: string; targetFieldId: string };

type FormSettings = {
  submitLabel?: string;
  successMessage?: string;
  notifyOwner?: boolean;
  notifyRecipients?: string[]; // additional user IDs to notify on submission
  submissionStatuses?: string[];
};

const FORM_TO_BASE: Record<string, string> = {
  text: "text", textarea: "text", number: "number", email: "text",
  date: "date", url: "url", phone: "text", select: "select",
  multi_select: "multi_select", checkbox: "checkbox", attachment: "attachment",
  table_group: "rich_text", checklist: "rich_text", approval: "rich_text",
};

async function createColumn(
  db: Prisma.TransactionClient,
  tableId: string,
  field: FormFieldDef,
  position: number,
): Promise<FieldMapping> {
  const { type, config } = columnShape(FORM_TO_BASE[field.type] ?? "text", { options: field.options ?? undefined });
  const column = await db.baseField.create({
    data: { tableId, name: field.label, type, config: config as unknown as Prisma.InputJsonValue, position },
  });
  return { formFieldKey: field.key, targetFieldId: column.id };
}

/**
 * Saves a form's fields so that each has its column in the form's table: a new field adds one,
 * a renamed field renames its own. No column is ever removed or given another type here.
 */
async function saveFields(
  prisma: PrismaClient,
  formId: string,
  data: Record<string, unknown>,
  input: { fields?: FormFieldDef[]; fieldMappings?: FieldMapping[] } = {},
): Promise<void> {
  await prisma.$transaction(async (tx) => {
    // Two saves at the same time must not add the same column twice.
    await tx.$queryRaw`SELECT "id" FROM "Form" WHERE "id" = ${formId} FOR UPDATE`;
    const form = await tx.form.findUniqueOrThrow({ where: { id: formId } });
    const before = form.fields as FormFieldDef[];
    const fields = (input.fields ?? before).map((f) => normalizeFieldOptions(f));
    const wanted = input.fieldMappings ?? (form.fieldMappings as FieldMapping[] | null) ?? [];
    // Only columns of the form's own table: one that a request names could be of any table.
    const own = await tx.baseField.findMany({ where: { tableId: form.tableId, id: { in: wanted.map((m) => m.targetFieldId) } }, select: { id: true } });
    const mappings = wanted.filter((m) => own.some(({ id }) => id === m.targetFieldId));
    const last = await tx.baseField.aggregate({ where: { tableId: form.tableId }, _max: { position: true } });
    let position = last._max.position ?? -1;
    for (const field of fields) {
      const mapping = mappings.find((m) => m.formFieldKey === field.key);
      if (!mapping) {
        position += 1;
        mappings.push(await createColumn(tx, form.tableId, field, position));
      } else if (field.label && before.some((f) => f.key === field.key && f.label !== field.label)) {
        await tx.baseField.updateMany({ where: { id: mapping.targetFieldId, tableId: form.tableId }, data: { name: field.label } });
      }
    }
    await tx.form.update({
      where: { id: formId },
      data: { ...data, fields: fields as unknown as Prisma.InputJsonValue, fieldMappings: mappings as unknown as Prisma.InputJsonValue },
    });
  });
}

/** An answer as the form's table holds it: an uploaded file in the shape of a file cell, all else as sent. */
function cellValue(answer: unknown): unknown {
  if (!Array.isArray(answer) || answer.length === 0 || !answer.every(isAnswerFile)) return answer;
  return answer.map((file) => ({
    attachmentId: file.fileId ?? file.fileName,
    url: file.storageUrl ?? file.dataUrl ?? "",
    filename: file.fileName,
    sizeBytes: file.size ?? 0,
    ...(file.mimeType ? { mimeType: file.mimeType } : {}),
  }));
}

const FORM_STATUS_TRANSITIONS: Record<string, string[]> = {
  draft: ["published"],
  published: ["archived", "draft"],
  archived: ["draft"],
};

const SUBMISSION_STATUS_TRANSITIONS: Record<string, string[]> = {
  pending: ["in_review", "approved", "rejected", "archived"],
  in_review: ["approved", "rejected", "pending"],
  approved: ["archived"],
  rejected: ["pending", "archived"],
  archived: [],
};

// ─── Slug helpers ───────────────────────────────────────────

function generateSlug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    || "form";
}

async function ensureUniqueSlug(prisma: PrismaClient, workspaceId: string, baseSlug: string, excludeFormId?: string): Promise<string> {
  let slug = baseSlug;
  let attempt = 0;
  while (true) {
    const existing = await prisma.form.findFirst({
      where: { workspaceId, slug, deletedAt: null, ...(excludeFormId && { NOT: { id: excludeFormId } }) },
      select: { id: true },
    });
    if (!existing) return slug;
    attempt++;
    slug = `${baseSlug}-${attempt}`;
  }
}

// ─── List Forms ──────────────────────────────────────────────

export async function listForms(
  prisma: PrismaClient,
  workspaceId: string,
  filters?: { status?: string },
): Promise<ServiceResult<unknown[]>> {
  const where: Prisma.FormWhereInput = { workspaceId, deletedAt: null };
  if (filters?.status) where.status = filters.status;

  const forms = await prisma.form.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    include: {
      table: { select: { id: true, name: true } },
      _count: { select: { submissions: true, links: true } },
    },
  });

  const data = forms.map((f: any) => ({
    id: f.id,
    slug: f.slug,
    name: f.name,
    description: f.description,
    icon: f.icon,
    status: f.status,
    defaultLanguage: f.defaultLanguage,
    tableId: f.tableId,
    tableName: f.table.name,
    fields: f.fields,
    submissionCount: f._count.submissions,
    linkCount: f._count.links,
    createdById: f.createdById,
    publishedAt: f.publishedAt?.toISOString() ?? null,
    createdAt: f.createdAt.toISOString(),
    updatedAt: f.updatedAt.toISOString(),
  }));

  return { data };
}

// ─── Get Form ────────────────────────────────────────────────

export async function getForm(
  prisma: PrismaClient,
  formId: string,
  viewerId: string,
): Promise<ServiceResult<unknown>> {
  const form = await prisma.form.findUnique({
    where: { id: formId },
    include: {
      table: { select: { id: true, name: true } },
      links: true,
      _count: { select: { submissions: true } },
    },
  });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };

  return { data: serializeForm(form, await linksFor(prisma, viewerId, form.workspaceId, form.links)) };
}

// ─── Get Form by Slug ────────────────────────────────────────

export async function getFormBySlug(
  prisma: PrismaClient,
  workspaceId: string,
  slug: string,
  viewerId: string,
): Promise<ServiceResult<unknown>> {
  const form = await prisma.form.findFirst({
    where: { workspaceId, slug, deletedAt: null },
    include: {
      table: { select: { id: true, name: true } },
      links: true,
      _count: { select: { submissions: true } },
    },
  });
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  return { data: serializeForm(form, await linksFor(prisma, viewerId, form.workspaceId, form.links)) };
}

type FormLinkDTO = { id: string; entityType: string; entityId: string | null; closed?: true; createdAt: string };

/** What a form is linked to. A closed project or page stays in the list without its id (spec 086). */
export async function linksFor(
  prisma: PrismaClient,
  viewerId: string,
  workspaceId: string,
  links: { id: string; entityType: string; entityId: string; createdAt: Date }[],
): Promise<FormLinkDTO[]> {
  const nameOf = await namesOfOpen(prisma, viewerId, workspaceId, links.map((l) => ({ type: l.entityType, id: l.entityId })));
  return links.map((l) => {
    const closed = followsProject(l.entityType) && nameOf({ type: l.entityType, id: l.entityId }) === null;
    const createdAt = l.createdAt.toISOString();
    return closed
      ? { id: l.id, entityType: l.entityType, entityId: null, closed: true, createdAt }
      : { id: l.id, entityType: l.entityType, entityId: l.entityId, createdAt };
  });
}

function serializeForm(form: any, links: FormLinkDTO[]) {
  return {
    id: form.id,
    workspaceId: form.workspaceId,
    slug: form.slug,
    name: form.name,
    description: form.description,
    icon: form.icon,
    status: form.status,
    defaultLanguage: form.defaultLanguage,
    tableId: form.tableId,
    tableName: form.table.name,
    fields: form.fields,
    fieldMappings: form.fieldMappings,
    layout: form.layout,
    settings: form.settings,
    links,
    submissionCount: form._count?.submissions ?? 0,
    publishedAt: form.publishedAt?.toISOString() ?? null,
    // The maker: screens hide changes a role with "own" scope may not make.
    createdById: form.createdById ?? null,
    createdAt: form.createdAt.toISOString(),
    updatedAt: form.updatedAt.toISOString(),
  };
}

// ─── Create Form ─────────────────────────────────────────────

/**
 * Canonicalize a field's static options at the WRITE boundary.
 *
 * forms_create_from_schema (and other callers) may pass options as an array of
 * objects `{value,label,labelAr}` instead of the canonical `string[]` +
 * index-aligned `optionsAr`. The stored object shape broke the public renderer
 * twice (it rendered an option object as a React child). Normalize here so every
 * form is stored in the one shape the renderer + builder UI expect. Idempotent:
 * a field already in `string[]` shape is returned unchanged.
 */
export function normalizeFieldOptions<T extends { options?: unknown; optionsAr?: unknown }>(field: T): T {
  const opts = field.options;
  if (!Array.isArray(opts) || !opts.some((o) => o !== null && typeof o === "object")) {
    return field;
  }
  const values: string[] = [];
  const ar: string[] = [];
  let anyAr = false;
  for (let i = 0; i < opts.length; i++) {
    const o = opts[i] as unknown;
    if (o !== null && typeof o === "object") {
      const obj = o as { value?: unknown; label?: unknown; labelAr?: unknown };
      values.push(String(obj.value ?? obj.label ?? ""));
      const a = obj.labelAr != null ? String(obj.labelAr) : "";
      ar.push(a);
      if (a) anyAr = true;
    } else {
      values.push(String(o));
      const existing = Array.isArray(field.optionsAr) ? (field.optionsAr as unknown[])[i] : undefined;
      const a = existing != null ? String(existing) : "";
      ar.push(a);
      if (a) anyAr = true;
    }
  }
  return { ...field, options: values, ...(anyAr ? { optionsAr: ar } : {}) };
}

export async function createForm(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  input: {
    name: string;
    slug?: string;
    description?: string;
    icon?: string;
    fields: FormFieldDef[];
    settings?: FormSettings;
    defaultLanguage?: string;
  },
): Promise<DetailedResult<{ formId: string; tableId: string; slug: string }>> {
  // Canonicalize option shape before any persistence (see normalizeFieldOptions).
  input = { ...input, fields: input.fields.map((f) => normalizeFieldOptions(f)) };
  const foreign = await refuseForeignSources(prisma, workspaceId, input.fields);
  if (foreign) return foreign;
  const baseSlug = input.slug || generateSlug(input.name);
  const slug = await ensureUniqueSlug(prisma, workspaceId, baseSlug);

  const gate = await assertCanCreate(prisma, { workspaceId }, "form", { actorUserId: userId });
  if (!gate.ok) return gate.error;

  // Create backing table
  const table = await prisma.baseTable.create({
    data: { workspaceId, name: `Form: ${input.name}`, createdById: userId },
  });

  // Create fields in table
  const fieldMappings: FieldMapping[] = [];
  for (let i = 0; i < input.fields.length; i++) {
    fieldMappings.push(await createColumn(prisma, table.id, input.fields[i]!, i));
  }

  const form = await prisma.form.create({
    data: {
      workspaceId,
      slug,
      name: input.name,
      description: input.description,
      icon: input.icon,
      defaultLanguage: input.defaultLanguage ?? "en",
      tableId: table.id,
      fields: input.fields as unknown as Prisma.InputJsonValue,
      fieldMappings: fieldMappings as unknown as Prisma.InputJsonValue,
      settings: (input.settings ?? {}) as Prisma.InputJsonValue,
      createdById: userId,
    },
  });

  return { data: { formId: form.id, tableId: table.id, slug } };
}

// ─── Create Form from Full Schema (bulk) ─────────────────────

export async function createFormFromSchema(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  schema: {
    name: string;
    slug?: string;
    description?: string;
    icon?: string;
    defaultLanguage?: string;
    fields: FormFieldDef[];
    layout?: unknown[];
    settings?: FormSettings;
  },
  dryRun = false,
): Promise<ServiceResult<{ formId: string; tableId: string; slug: string; warnings: string[] } | { valid: boolean; warnings: string[] }>> {
  const warnings: string[] = [];
  const errors: { path: string; code: string; message: string }[] = [];

  // Validate fields
  const keys = new Set<string>();
  schema.fields.forEach((f, i) => {
    const path = `fields[${i}]${f.key ? `(${f.key})` : ""}`;
    if (!f.key || !f.type || !f.label) {
      errors.push({ path, code: "MISSING_REQUIRED_FIELD_PROPERTY", message: `Field missing key/type/label: ${JSON.stringify(f)}` });
    }
    if (f.key && keys.has(f.key)) {
      errors.push({ path, code: "DUPLICATE_FIELD_KEY", message: `Duplicate field key: ${f.key}` });
    }
    if (f.key) keys.add(f.key);
    if (f.type && !(f.type in FORM_TO_BASE)) {
      warnings.push(`Unknown field type '${f.type}' on field '${f.key}', will default to text`);
    }

    // Composite-config types must carry their config — otherwise the form would store
    // an inert stub field that can't be added to with forms_add_table_group_subfield
    // (etc.) and blocks the key for forms_add_table_group. Reject loud so the author
    // sees the real problem before any DB write happens.
    if (f.type === "table_group") {
      const cfg = f.tableGroupConfig as { subFields?: unknown[] } | undefined;
      if (!cfg || typeof cfg !== "object") {
        errors.push({
          path: `${path}.tableGroupConfig`,
          code: "MISSING_TABLE_GROUP_CONFIG",
          message: `Field '${f.key}' is type 'table_group' but missing tableGroupConfig. ` +
            `Either inline tableGroupConfig: { subFields: [...], minRows, maxRows, defaultRows, reorderable } here, ` +
            `or omit the field from the schema and add it after creation via forms_add_table_group + forms_add_table_group_subfield.`,
        });
      } else if (!Array.isArray(cfg.subFields)) {
        errors.push({
          path: `${path}.tableGroupConfig.subFields`,
          code: "MISSING_TABLE_GROUP_SUBFIELDS",
          message: `Field '${f.key}' tableGroupConfig.subFields must be an array (may be empty if you'll add subfields later via forms_add_table_group_subfield).`,
        });
      }
    }
    if (f.type === "checklist") {
      const cfg = f.checklistConfig as { items?: unknown } | undefined;
      if (!cfg || typeof cfg !== "object" || !Array.isArray((cfg as any).items)) {
        errors.push({
          path: `${path}.checklistConfig`,
          code: "MISSING_CHECKLIST_CONFIG",
          message: `Field '${f.key}' is type 'checklist' but missing checklistConfig.items. ` +
            `Inline { items: [{label, mandatory}, ...], blockSubmitUntilComplete } here.`,
        });
      }
    }
    if (f.type === "approval") {
      const cfg = f.approvalConfig as Record<string, unknown> | undefined;
      if (!cfg || typeof cfg !== "object") {
        errors.push({
          path: `${path}.approvalConfig`,
          code: "MISSING_APPROVAL_CONFIG",
          message: `Field '${f.key}' is type 'approval' but missing approvalConfig. ` +
            `Inline { actions: ['approve'], ownerRole | ownerUserId | ownerFieldKey } here.`,
        });
      }
    }
  });

  // Validate cascade references
  for (const f of schema.fields) {
    if (f.cascadeRules && Array.isArray(f.cascadeRules)) {
      for (const cr of f.cascadeRules as { parentFieldKey: string }[]) {
        if (!keys.has(cr.parentFieldKey)) warnings.push(`Cascade rule on '${f.key}' references unknown parent '${cr.parentFieldKey}'`);
      }
    }
  }

  if (errors.length > 0) {
    // Fail loud at the boundary — no partial write. Caller gets every error at once
    // so they can fix the schema in one round trip rather than discovering issues serially.
    return {
      error: "BAD_REQUEST",
      message: `Form schema rejected: ${errors.length} error(s). ${errors.map(e => `[${e.path}] ${e.message}`).join(" | ")}`,
    };
  }

  if (dryRun) {
    return { data: { valid: true, warnings } };
  }

  const result = await createForm(prisma, workspaceId, userId, {
    name: schema.name,
    slug: schema.slug,
    description: schema.description,
    icon: schema.icon,
    fields: schema.fields,
    settings: schema.settings,
    defaultLanguage: schema.defaultLanguage,
  });

  if ("error" in result) return result;

  // Apply layout if provided
  if (schema.layout && schema.layout.length > 0) {
    await prisma.form.update({
      where: { id: result.data.formId },
      data: { layout: schema.layout as Prisma.InputJsonValue },
    });
  }

  return { data: { ...result.data, warnings } };
}

// ─── Update Form ─────────────────────────────────────────────

export async function updateForm(
  prisma: PrismaClient,
  formId: string,
  input: {
    name?: string;
    slug?: string;
    description?: string;
    icon?: string;
    fields?: FormFieldDef[];
    fieldMappings?: FieldMapping[];
    layout?: unknown[];
    settings?: FormSettings;
    defaultLanguage?: string;
    assignedToCompanyId?: string | null;
  },
): Promise<ServiceResult<{ updated: boolean }>> {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };

  if ("assignedToCompanyId" in input && input.assignedToCompanyId !== undefined) {
    const { assertCanAssignTo, AssignmentNotAuthorizedError } = await import(
      "./asset-assignment.service.js"
    );
    try {
      await assertCanAssignTo(prisma, form.workspaceId, input.assignedToCompanyId);
    } catch (err) {
      if (err instanceof AssignmentNotAuthorizedError) {
        return { error: "FORBIDDEN", message: err.message };
      }
      throw err;
    }
  }

  const foreign = await refuseForeignSources(prisma, form.workspaceId, input.fields, form.fields);
  if (foreign) return foreign;

  const data: Record<string, unknown> = {};
  if (input.name !== undefined) data.name = input.name;
  if (input.description !== undefined) data.description = input.description;
  if (input.icon !== undefined) data.icon = input.icon;
  if (input.fieldMappings !== undefined) data.fieldMappings = input.fieldMappings;
  if (input.layout !== undefined) data.layout = input.layout;
  if (input.settings !== undefined) data.settings = input.settings;
  if (input.defaultLanguage !== undefined) data.defaultLanguage = input.defaultLanguage;
  if ("assignedToCompanyId" in input && input.assignedToCompanyId !== undefined) {
    data.assignedToCompanyId = input.assignedToCompanyId;
  }

  if (input.slug !== undefined) {
    const unique = await ensureUniqueSlug(prisma, form.workspaceId, input.slug, formId);
    data.slug = unique;
  }

  if (input.fields !== undefined) await saveFields(prisma, formId, data, input);
  else await prisma.form.update({ where: { id: formId }, data });
  return { data: { updated: true } };
}

// ─── Publish / Archive ──────────────────────────────────────

export async function transitionFormStatus(
  prisma: PrismaClient,
  formId: string,
  newStatus: FormStatus,
): Promise<ServiceResult<{ status: string }>> {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };

  const allowed = FORM_STATUS_TRANSITIONS[form.status] ?? [];
  if (!allowed.includes(newStatus)) {
    return { error: "BAD_REQUEST", message: `Cannot transition from '${form.status}' to '${newStatus}'` };
  }

  // Publishing also gives a column to each field that has none yet (forms of earlier versions).
  if (newStatus === "published") await saveFields(prisma, formId, { status: newStatus, publishedAt: new Date() });
  else await prisma.form.update({ where: { id: formId }, data: { status: newStatus } });
  return { data: { status: newStatus } };
}

// ─── Clone Form ──────────────────────────────────────────────

export async function cloneForm(
  prisma: PrismaClient,
  formId: string,
  userId: string,
  overrides?: { name?: string; slug?: string },
): Promise<DetailedResult<{ formId: string; tableId: string; slug: string }>> {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };

  const newName = overrides?.name ?? `${form.name} (Copy)`;
  const baseSlug = overrides?.slug ?? generateSlug(newName);
  const slug = await ensureUniqueSlug(prisma, form.workspaceId, baseSlug);

  const gate = await assertCanCreate(prisma, { workspaceId: form.workspaceId }, "form", {
    actorUserId: userId,
  });
  if (!gate.ok) return gate.error;

  // Clone backing table
  const table = await prisma.baseTable.create({
    data: { workspaceId: form.workspaceId, name: `Form: ${newName}`, createdById: userId },
  });

  // Clone fields from original table
  const origFields = await prisma.baseField.findMany({
    where: { tableId: form.tableId, deletedAt: null },
    orderBy: { position: "asc" },
  });

  const fieldIdMap = new Map<string, string>(); // old field id → new field id
  for (const of_ of origFields) {
    const nf = await prisma.baseField.create({
      data: { tableId: table.id, name: of_.name, type: of_.type, config: of_.config as Prisma.InputJsonValue, position: of_.position },
    });
    fieldIdMap.set(of_.id, nf.id);
  }

  // Remap field mappings
  const origMappings = form.fieldMappings as FieldMapping[];
  const newMappings = origMappings.map(m => ({
    formFieldKey: m.formFieldKey,
    targetFieldId: fieldIdMap.get(m.targetFieldId) ?? m.targetFieldId,
  }));

  const clone = await prisma.form.create({
    data: {
      workspaceId: form.workspaceId,
      slug,
      name: newName,
      description: form.description,
      icon: form.icon,
      status: "draft",
      defaultLanguage: (form as any).defaultLanguage ?? "en",
      tableId: table.id,
      fields: form.fields as Prisma.InputJsonValue,
      fieldMappings: newMappings as unknown as Prisma.InputJsonValue,
      layout: form.layout as Prisma.InputJsonValue,
      settings: form.settings as Prisma.InputJsonValue,
      createdById: userId,
    },
  });

  // Clone automations
  const automations = await prisma.formAutomation.findMany({ where: { formId } });
  for (const auto of automations) {
    // The copy acts for whoever made it: what they may not set up themselves is left out.
    if (await refuseActions(prisma, form.workspaceId, userId, auto.actions)) continue;
    await prisma.formAutomation.create({
      data: {
        formId: clone.id,
        name: auto.name,
        triggerType: auto.triggerType,
        triggerConfig: auto.triggerConfig as Prisma.InputJsonValue,
        conditions: auto.conditions as Prisma.InputJsonValue,
        actions: auto.actions as Prisma.InputJsonValue,
        isActive: auto.isActive,
        createdById: userId,
      },
    });
  }

  return { data: { formId: clone.id, tableId: table.id, slug } };
}

// ─── Delete Form ─────────────────────────────────────────────

export async function deleteForm(
  prisma: PrismaClient,
  formId: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };
  await prisma.form.update({ where: { id: formId }, data: { deletedAt: new Date() } });
  return { data: { deleted: true } };
}

// ─── Field-level CRUD ────────────────────────────────────────

export async function addField(
  prisma: PrismaClient,
  formId: string,
  field: FormFieldDef,
  position?: number,
): Promise<ServiceResult<{ fieldKey: string; targetFieldId: string }>> {
  field = normalizeFieldOptions(field); // canonicalize object-shaped options at write
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormFieldDef[];
  const mappings = form.fieldMappings as FieldMapping[];

  // Check duplicate key
  if (fields.some(f => f.key === field.key)) {
    return { error: "BAD_REQUEST", message: `Field key '${field.key}' already exists` };
  }
  const foreign = await refuseForeignSources(prisma, form.workspaceId, field, fields);
  if (foreign) return foreign;

  const pos = position ?? fields.length;
  const { targetFieldId } = await createColumn(prisma, form.tableId, field, pos);

  // Insert field at position
  if (position !== undefined && position < fields.length) {
    fields.splice(position, 0, field);
  } else {
    fields.push(field);
  }
  mappings.push({ formFieldKey: field.key, targetFieldId });

  await prisma.form.update({
    where: { id: formId },
    data: {
      fields: fields as unknown as Prisma.InputJsonValue,
      fieldMappings: mappings as unknown as Prisma.InputJsonValue,
    },
  });

  return { data: { fieldKey: field.key, targetFieldId } };
}

export async function updateField(
  prisma: PrismaClient,
  formId: string,
  fieldKey: string,
  updates: Partial<FormFieldDef>,
): Promise<ServiceResult<{ updated: boolean }>> {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormFieldDef[];
  const idx = fields.findIndex(f => f.key === fieldKey);
  if (idx === -1) return { error: "NOT_FOUND", message: `Field '${fieldKey}' not found` };

  const foreign = await refuseForeignSources(prisma, form.workspaceId, updates, fields);
  if (foreign) return foreign;

  // Merge updates, then canonicalize option shape (an update may set object-shaped options).
  fields[idx] = normalizeFieldOptions({ ...fields[idx]!, ...updates, key: fieldKey }); // key is immutable

  // Update base field name if label changed
  if (updates.label) {
    const mappings = form.fieldMappings as FieldMapping[];
    const mapping = mappings.find(m => m.formFieldKey === fieldKey);
    if (mapping) {
      await prisma.baseField.update({
        where: { id: mapping.targetFieldId },
        data: { name: updates.label },
      }).catch(() => {});
    }
  }

  await prisma.form.update({
    where: { id: formId },
    data: { fields: fields as unknown as Prisma.InputJsonValue },
  });

  return { data: { updated: true } };
}

export async function deleteField(
  prisma: PrismaClient,
  formId: string,
  fieldKey: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormFieldDef[];
  const mappings = form.fieldMappings as FieldMapping[];
  const idx = fields.findIndex(f => f.key === fieldKey);
  if (idx === -1) return { error: "NOT_FOUND", message: `Field '${fieldKey}' not found` };

  fields.splice(idx, 1);
  const mapIdx = mappings.findIndex(m => m.formFieldKey === fieldKey);
  if (mapIdx !== -1) {
    const mapping = mappings[mapIdx]!;
    // Soft-delete the backing base field
    await prisma.baseField.update({
      where: { id: mapping.targetFieldId },
      data: { deletedAt: new Date() },
    }).catch(() => {});
    mappings.splice(mapIdx, 1);
  }

  await prisma.form.update({
    where: { id: formId },
    data: {
      fields: fields as unknown as Prisma.InputJsonValue,
      fieldMappings: mappings as unknown as Prisma.InputJsonValue,
    },
  });

  return { data: { deleted: true } };
}

export async function reorderFields(
  prisma: PrismaClient,
  formId: string,
  fieldKeys: string[],
): Promise<ServiceResult<{ reordered: boolean }>> {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormFieldDef[];
  const fieldMap = new Map(fields.map(f => [f.key, f]));

  const reordered: FormFieldDef[] = [];
  for (const key of fieldKeys) {
    const f = fieldMap.get(key);
    if (f) reordered.push(f);
  }
  // Append any fields not in the reorder list
  for (const f of fields) {
    if (!fieldKeys.includes(f.key)) reordered.push(f);
  }

  await prisma.form.update({
    where: { id: formId },
    data: { fields: reordered as unknown as Prisma.InputJsonValue },
  });

  return { data: { reordered: true } };
}

// ─── Guard helpers (spec 078) ────────────────────────────────
//
// workspace-guard.ts must not be edited to add per-family resolvers, so the
// forms-family belongs-check lives here (the brief's allowance: "write the
// lookup as a small function in the relevant service").

/**
 * Belongs-check for the forms guard: a :submissionId in the URL must name a
 * submission of the :formId in the same URL (contract §2 item 4). Routes
 * without both params pass trivially.
 */
export const submissionBelongsToForm: BelongsFn = async (
  prisma: PrismaClient,
  _scope: { workspaceId: string; parentId?: string },
  params: Record<string, string | undefined>,
): Promise<boolean> => {
  if (!params.submissionId || !params.formId) return true;
  const submission = await prisma.formSubmission.findUnique({
    where: { id: params.submissionId },
    select: { formId: true },
  });
  return submission?.formId === params.formId;
};

// ─── Link / Unlink Form ──────────────────────────────────────

/** Whether the person can open what a form is linked to or was opened from. Other kinds than those of projects are not asked. */
async function entityOpens(prisma: PrismaClient, userId: string, workspaceId: string, type: string, id: string): Promise<boolean> {
  if (!followsProject(type)) return true;
  return (await namesOfOpen(prisma, userId, workspaceId, [{ type, id }]))({ type, id }) !== null;
}

export async function linkForm(
  prisma: PrismaClient,
  formId: string,
  userId: string,
  entityType: string,
  entityId: string,
): Promise<ServiceResult<{ linkId: string }>> {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };

  // The entity id arrives in the BODY, so the URL guard cannot see it (§2
  // item 5). An entity id already linked to a form of ANOTHER workspace is
  // refused with the same 404 as a missing id: allowing it would plant a
  // cross-workspace bridge that GET /entity-forms would then leak through.
  // Linking within the same workspace stays allowed (many forms may share
  // one entity there).
  const crossWorkspace = await prisma.formLink.findFirst({
    where: { entityType, entityId, form: { workspaceId: { not: form.workspaceId } } },
    select: { id: true },
  });
  if (crossWorkspace) return { error: "NOT_FOUND", message: "Entity not found" };
  if (!(await entityOpens(prisma, userId, form.workspaceId, entityType, entityId))) {
    return { error: "NOT_FOUND", message: "Entity not found" };
  }

  const link = await prisma.formLink.upsert({
    where: { formId_entityType_entityId: { formId, entityType, entityId } },
    update: {},
    create: { formId, entityType, entityId },
  });
  return { data: { linkId: link.id } };
}

export async function unlinkForm(
  prisma: PrismaClient,
  formId: string,
  userId: string,
  entityType: string,
  entityId: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const form = await prisma.form.findUnique({ where: { id: formId }, select: { workspaceId: true } });
  if (!form || !(await entityOpens(prisma, userId, form.workspaceId, entityType, entityId))) {
    return { error: "NOT_FOUND", message: "Link not found" };
  }
  // The entity id arrives in the BODY, so the URL guard cannot see it (§2
  // item 5): a member of the form's workspace unlinking an id that is not
  // linked to THIS form gets the same 404 as a missing id, so the body cannot
  // be used to probe another workspace's links.
  const deleted = await prisma.formLink.deleteMany({ where: { formId, entityType, entityId } });
  if (deleted.count === 0) return { error: "NOT_FOUND", message: "Link not found" };
  return { data: { deleted: true } };
}

// ─── Submit Form ─────────────────────────────────────────────

export async function submitForm(
  prisma: PrismaClient,
  formId: string,
  userId: string,
  values: Record<string, unknown>,
  openedFrom?: { type: string; entityId: string; entityName: string },
  language?: string,
): Promise<ServiceResult<{ submissionId: string; recordId: string }>> {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  // The right to fill in forms opens none: "View Forms" does, or a step of a process that holds this form.
  if (!form || form.deletedAt || !(await mayReadForm(prisma, userId, form.workspaceId, formId))) {
    return { error: "NOT_FOUND", message: "Form not found" };
  }
  if (form.status !== "published") return { error: "FORM_NOT_PUBLISHED", message: "This form is not published" };
  // A project or page the person cannot open is not noted as the place they came from.
  const source =
    openedFrom && (await entityOpens(prisma, userId, form.workspaceId, openedFrom.type, openedFrom.entityId)) ? openedFrom : undefined;

  const fields = form.fields as FormFieldDef[];
  const mappings = form.fieldMappings as FieldMapping[];

  // Server-side validation with condition-aware required checks
  const validationErrors = validateSubmission(fields as any, values);
  if (validationErrors.length > 0) {
    return { error: "VALIDATION", message: validationErrors[0]!.message };
  }

  // Map form values to table column IDs
  const mappedValues: Record<string, unknown> = {};
  for (const m of mappings) {
    if (values[m.formFieldKey] !== undefined) {
      mappedValues[m.targetFieldId] = cellValue(values[m.formFieldKey]);
    }
  }

  // Create record in backing table
  const record = await prisma.baseRecord.create({
    data: {
      tableId: form.tableId,
      values: mappedValues as Prisma.InputJsonValue,
      createdById: userId,
      sourceType: source?.type ?? "direct",
      sourceEntityId: source?.entityId,
      sourceEntityName: source?.entityName,
    },
  });
  // The record's workflow events (space_entry.created, record.field_changed), published after the write.
  await publishRecordWrite(prisma, {
    tableId: form.tableId,
    recordId: record.id,
    before: null,
    after: mappedValues,
    actorId: userId,
  });

  // Create submission record
  const submission = await prisma.formSubmission.create({
    data: {
      formId,
      submitterId: userId,
      values: values as Prisma.InputJsonValue,
      targetType: "base_table",
      targetId: form.tableId,
      resultRecordId: record.id,
      status: "pending",
      language: language ?? (form as any).defaultLanguage ?? "en",
      sourceType: source?.type ?? "direct",
      sourceEntityId: source?.entityId,
      sourceEntityName: source?.entityName,
    },
  });

  // Notify owner + configured recipients
  const settings = form.settings as FormSettings;
  const recipientIds = new Set<string>();
  if (settings.notifyOwner) recipientIds.add(form.createdById);
  if (settings.notifyRecipients) {
    for (const rid of settings.notifyRecipients) recipientIds.add(rid);
  }
  await createNotification(prisma, {
    userIds: [...recipientIds],
    type: "form_submission",
    title: `New submission on "${form.name}"`,
    // The name of a project, a task or a page can be closed to whoever gets this.
    body: source && !followsProject(source.type) ? `Submitted from ${source.type}: ${source.entityName}` : "A new form response was submitted",
    data: { formId, submissionId: submission.id },
    about: { workspaceId: form.workspaceId },
  }).catch(() => {});

  publishFormSubmitted(prisma, {
    workspaceId: form.workspaceId,
    formId,
    formName: form.name,
    submissionId: submission.id,
    recordId: record.id,
    actorId: userId,
    values,
  });

  return { data: { submissionId: submission.id, recordId: record.id } };
}

/**
 * `form.submitted` for one stored submission (FR-021: every submit path publishes it). The form has no
 * project, so the event carries none. Published after the submission row is stored, never awaited.
 */
function publishFormSubmitted(
  prisma: PrismaClient,
  args: {
    workspaceId: string;
    formId: string;
    formName: string;
    submissionId: string;
    recordId: string;
    actorId: string | null;
    values: Record<string, unknown>;
  },
): void {
  void publishWorkflowEvents(prisma, [
    {
      eventId: randomUUID(),
      type: "form.submitted",
      workspaceId: args.workspaceId,
      projectId: null,
      actorId: args.actorId,
      item: { kind: "submission", id: args.submissionId },
      data: {
        formId: args.formId,
        formName: args.formName,
        submissionId: args.submissionId,
        resultRecordId: args.recordId,
        values: args.values,
      },
    },
  ]).catch((err: unknown) => {
    reportError(err, { tags: { area: "form-publish", kind: "submitted" } });
  });
}

// ─── List Submissions (with filters) ────────────────────────

type Source = { sourceType: string | null; sourceEntityId: string | null; sourceEntityName: string | null };

const OTHER_SOURCES: ReadonlySet<string> = new Set(["direct", "public_form", "routine", "process", "space"]);

/**
 * Submissions as the viewer may see them: where the form was opened from is hidden when that is a closed project or
 * page (spec 086). The action "set submission status" writes the status over the kind, so an unknown kind is asked as
 * each of the kinds that belong to projects.
 */
export async function hideClosedSources<T extends Source>(
  prisma: PrismaClient,
  viewerId: string,
  workspaceId: string,
  rows: readonly T[],
): Promise<(T & { sourceClosed?: true })[]> {
  const refsOf = ({ sourceType, sourceEntityId: id }: Source): { type: string; id: string }[] => {
    if (id === null || sourceType === null || OTHER_SOURCES.has(sourceType)) return [];
    return (followsProject(sourceType) ? [sourceType] : [...PROJECT_KINDS]).map((type) => ({ type, id }));
  };
  const nameOf = await namesOfOpen(prisma, viewerId, workspaceId, rows.flatMap(refsOf));
  return rows.map((row) => {
    const refs = refsOf(row);
    if (refs.length === 0 || refs.some((ref) => nameOf(ref) !== null)) return row;
    return { ...row, sourceEntityId: null, sourceEntityName: null, sourceClosed: true };
  });
}

export async function listSubmissions(
  prisma: PrismaClient,
  formId: string,
  viewerId: string,
  filters?: {
    limit?: number;
    cursor?: string;
    status?: SubmissionStatus;
    submitterId?: string;
    dateFrom?: string;
    dateTo?: string;
  },
): Promise<ServiceResult<{ items: unknown[]; nextCursor: string | null; total: number }>> {
  const form = await prisma.form.findUnique({ where: { id: formId }, select: { workspaceId: true } });
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };
  const limit = filters?.limit ?? 50;
  const where: Prisma.FormSubmissionWhereInput = { formId };
  if (filters?.status) where.status = filters.status;
  if (filters?.submitterId) where.submitterId = filters.submitterId;
  if (filters?.dateFrom || filters?.dateTo) {
    where.createdAt = {};
    if (filters.dateFrom) where.createdAt.gte = new Date(filters.dateFrom);
    if (filters.dateTo) where.createdAt.lte = new Date(filters.dateTo);
  }

  const [submissions, total] = await Promise.all([
    prisma.formSubmission.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take: limit + 1,
      ...(filters?.cursor && { cursor: { id: filters.cursor }, skip: 1 }),
      include: { submitter: { select: { id: true, name: true, email: true } } },
    }),
    prisma.formSubmission.count({ where }),
  ]);

  const hasMore = submissions.length > limit;
  const items = await hideClosedSources(prisma, viewerId, form.workspaceId, hasMore ? submissions.slice(0, limit) : submissions);
  const visible = await getVisiblePeople(prisma, viewerId, form.workspaceId);
  return {
    data: {
      items: items.map(s => ({ ...s, submitter: s.submitter && withoutAddress(visible, s.submitter) })).map(s => ({
        id: s.id,
        formId: s.formId,
        values: s.values,
        status: s.status,
        submitterId: s.submitterId,
        submitterName: s.submitter?.name ?? null,
        submitterEmail: s.submitter?.email || null,
        isAnonymous: s.submitterId === null,
        language: s.language,
        sourceType: s.sourceType,
        sourceEntityId: s.sourceEntityId,
        sourceEntityName: s.sourceEntityName,
        ...(s.sourceClosed ? { sourceClosed: true } : {}),
        resultRecordId: s.resultRecordId,
        createdAt: s.createdAt.toISOString(),
        updatedAt: s.updatedAt.toISOString(),
      })),
      nextCursor: hasMore ? items[items.length - 1]!.id : null,
      total,
    },
  };
}

// ─── Update Submission Values ────────────────────────────────

export async function updateSubmissionValues(
  prisma: PrismaClient,
  submissionId: string,
  values: Record<string, unknown>,
): Promise<ServiceResult<{ updated: boolean }>> {
  const submission = await prisma.formSubmission.findUnique({ where: { id: submissionId } });
  if (!submission) return { error: "NOT_FOUND", message: "Submission not found" };
  if (submission.status === "archived") return { error: "BAD_REQUEST", message: "Cannot update archived submission" };

  // Merge with existing values
  const existing = submission.values as Record<string, unknown>;
  const merged = { ...existing, ...values };

  await prisma.formSubmission.update({
    where: { id: submissionId },
    data: { values: merged as Prisma.InputJsonValue },
  });

  // Update backing record
  if (submission.resultRecordId && submission.formId) {
    const form = await prisma.form.findUnique({ where: { id: submission.formId }, select: { fieldMappings: true } });
    if (form) {
      const mappings = form.fieldMappings as FieldMapping[];
      const record = await prisma.baseRecord.findUnique({ where: { id: submission.resultRecordId }, select: { values: true } });
      if (record) {
        const recordValues = record.values as Record<string, unknown>;
        for (const [key, val] of Object.entries(values)) {
          const mapping = mappings.find(m => m.formFieldKey === key);
          if (mapping) recordValues[mapping.targetFieldId] = cellValue(val);
        }
        await prisma.baseRecord.update({
          where: { id: submission.resultRecordId },
          data: { values: recordValues as Prisma.InputJsonValue },
        });
      }
    }
  }

  return { data: { updated: true } };
}

/** `form.submission_status_changed`, with the status before and after (contracts/events.md). */
function publishSubmissionStatusChanged(
  prisma: PrismaClient,
  args: { workspaceId: string; formId: string; submissionId: string; from: string; to: string; actorId: string },
): void {
  // Never throws: a failure to publish is reported, the committed status change stands.
  try {
    void publishWorkflowEvents(prisma, [
      {
        eventId: randomUUID(),
        type: "form.submission_status_changed",
        workspaceId: args.workspaceId,
        projectId: null,
        actorId: args.actorId,
        item: { kind: "submission", id: args.submissionId },
        changed: ["status"],
        before: { status: args.from },
        after: { status: args.to },
        data: { formId: args.formId, submissionId: args.submissionId, from: args.from, to: args.to },
      },
    ]).catch((err: unknown) => {
      reportError(err, { tags: { area: "form-publish", kind: "status_changed" } });
    });
  } catch (err) {
    reportError(err, { tags: { area: "form-publish", kind: "status_changed" } });
  }
}

// ─── Transition Submission Status ────────────────────────────

export async function transitionSubmissionStatus(
  prisma: PrismaClient,
  submissionId: string,
  newStatus: SubmissionStatus,
  userId: string,
): Promise<ServiceResult<{ status: string }>> {
  // One read: the submission and its form's workspace (a page's submission has no form, so no event).
  const submission = await prisma.formSubmission.findUnique({
    where: { id: submissionId },
    include: { form: { select: { workspaceId: true } } },
  });
  if (!submission) return { error: "NOT_FOUND", message: "Submission not found" };

  const allowed = SUBMISSION_STATUS_TRANSITIONS[submission.status] ?? [];
  if (!allowed.includes(newStatus)) {
    return { error: "BAD_REQUEST", message: `Cannot transition from '${submission.status}' to '${newStatus}'` };
  }

  await prisma.formSubmission.update({
    where: { id: submissionId },
    data: { status: newStatus },
  });

  // Log approval if relevant
  if (newStatus === "approved" || newStatus === "rejected") {
    await prisma.formApproval.create({
      data: {
        submissionId,
        fieldKey: "_status",
        action: newStatus,
        approverId: userId,
      },
    }).catch(() => {});
  }

  // Published last and never throwing: a publish problem must not fail the committed write (FR-021).
  if (submission.formId && submission.form) {
    publishSubmissionStatusChanged(prisma, {
      workspaceId: submission.form.workspaceId,
      formId: submission.formId,
      submissionId,
      from: submission.status,
      to: newStatus,
      actorId: userId,
    });
  }

  return { data: { status: newStatus } };
}

// ─── Delete Submission ───────────────────────────────────────

export async function deleteSubmission(
  prisma: PrismaClient,
  formId: string,
  submissionId: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const submission = await prisma.formSubmission.findFirst({
    where: { id: submissionId, formId },
  });
  if (!submission) return { error: "NOT_FOUND", message: "Submission not found" };

  if (submission.resultRecordId) {
    await prisma.baseRecord.delete({ where: { id: submission.resultRecordId } }).catch(() => {});
  }
  await prisma.formSubmission.delete({ where: { id: submissionId } });
  // Spec 080 (M9): a run waiting on this submission is cancelled at once. Runs after the delete has committed; a
  // failure is reported and never fails the delete.
  try {
    await cancelWaitingRuns(prisma, { itemKind: "submission", itemId: submissionId }, ITEM_DELETED);
  } catch (err) {
    reportError(err, { tags: { area: "workflow", op: "cancel-waiting-on-submission-delete" } });
  }
  return { data: { deleted: true } };
}

// ─── Export Submissions as CSV ───────────────────────────────

export async function exportSubmissionsCsv(
  prisma: PrismaClient,
  formId: string,
  viewerId: string,
  filters?: { status?: SubmissionStatus; dateFrom?: string; dateTo?: string },
  language: "en" | "ar" | "both" = "en",
): Promise<ServiceResult<{ csv: string; count: number }>> {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormFieldDef[];
  const where: Prisma.FormSubmissionWhereInput = { formId };
  if (filters?.status) where.status = filters.status;
  if (filters?.dateFrom || filters?.dateTo) {
    where.createdAt = {};
    if (filters.dateFrom) where.createdAt.gte = new Date(filters.dateFrom);
    if (filters.dateTo) where.createdAt.lte = new Date(filters.dateTo);
  }

  const stored = await prisma.formSubmission.findMany({
    where,
    orderBy: { createdAt: "desc" },
    include: { submitter: { select: { id: true, name: true, email: true } } },
  });
  const submissions = await hideClosedSources(prisma, viewerId, form.workspaceId, stored);
  const visible = await getVisiblePeople(prisma, viewerId, form.workspaceId);

  // Build CSV header
  const headers: string[] = ["Submission ID", "Submitter", "Email", "Status", "Source", "Source Entity", "Submitted At"];
  for (const f of fields) {
    if (language === "both") {
      headers.push(f.label);
      if (f.labelAr) headers.push(f.labelAr);
    } else if (language === "ar" && f.labelAr) {
      headers.push(f.labelAr);
    } else {
      headers.push(f.label);
    }
  }

  const rows: string[] = [headers.map(csvCell).join(",")];
  for (const sub of submissions) {
    const vals = sub.values as Record<string, unknown>;
    const submitter = sub.submitter && withoutAddress(visible, sub.submitter);
    const row: string[] = [
      sub.id,
      submitter?.name ?? (sub.submitterId === null ? "Anonymous" : ""),
      submitter?.email ?? "",
      sub.status,
      sub.sourceType ?? "direct",
      sub.sourceEntityName ?? "",
      sub.createdAt.toISOString(),
    ];
    for (const f of fields) {
      const cell = csvCell(answerTextForField(f as SharedFormFieldDef, vals[f.key]));
      row.push(cell);
      if (language === "both" && f.labelAr) row.push(cell);
    }
    rows.push(row.join(","));
  }

  return { data: { csv: rows.join("\n"), count: submissions.length } };
}

// ─── Validate Form Schema ───────────────────────────────────

export async function validateFormSchema(
  fields: FormFieldDef[],
  layout?: unknown[],
): Promise<{ valid: boolean; errors: string[]; warnings: string[] }> {
  const errors: string[] = [];
  const warnings: string[] = [];
  const keys = new Set<string>();

  for (const f of fields) {
    if (!f.key) errors.push("Field missing key");
    if (!f.type) errors.push(`Field '${f.key}' missing type`);
    if (!f.label) errors.push(`Field '${f.key}' missing label`);
    if (keys.has(f.key)) errors.push(`Duplicate field key: ${f.key}`);
    keys.add(f.key);
    if (f.type && !(f.type in FORM_TO_BASE)) warnings.push(`Unknown field type '${f.type}' on '${f.key}'`);
  }

  // Check cascade references
  for (const f of fields) {
    if (f.cascadeRules && Array.isArray(f.cascadeRules)) {
      for (const cr of f.cascadeRules as { parentFieldKey: string }[]) {
        if (!keys.has(cr.parentFieldKey)) errors.push(`Cascade on '${f.key}' references missing parent '${cr.parentFieldKey}'`);
      }
    }
    // Check condition field references
    for (const ruleKey of ["visibilityRule", "requiredRule", "disableRule"] as const) {
      const rule = f[ruleKey] as { conditions?: { field: string }[] } | undefined;
      if (rule?.conditions) {
        for (const cond of rule.conditions) {
          if (!keys.has(cond.field)) warnings.push(`Condition on '${f.key}' (${ruleKey}) references unknown field '${cond.field}'`);
        }
      }
    }
  }

  // Check cascade cycles
  const cascadeGraph = new Map<string, string[]>();
  for (const f of fields) {
    if (f.cascadeRules && Array.isArray(f.cascadeRules)) {
      for (const cr of f.cascadeRules as { parentFieldKey: string }[]) {
        if (!cascadeGraph.has(f.key)) cascadeGraph.set(f.key, []);
        cascadeGraph.get(f.key)!.push(cr.parentFieldKey);
      }
    }
  }
  // Simple cycle detection via DFS
  const visited = new Set<string>();
  const stack = new Set<string>();
  function hasCycle(node: string): boolean {
    if (stack.has(node)) return true;
    if (visited.has(node)) return false;
    visited.add(node);
    stack.add(node);
    for (const dep of cascadeGraph.get(node) ?? []) {
      if (hasCycle(dep)) return true;
    }
    stack.delete(node);
    return false;
  }
  for (const key of cascadeGraph.keys()) {
    if (hasCycle(key)) { errors.push(`Cascade cycle detected involving field '${key}'`); break; }
  }

  return { valid: errors.length === 0, errors, warnings };
}

// ─── Get Forms Linked to Entity ──────────────────────────────

export async function getLinkedForms(
  prisma: PrismaClient,
  entityType: string,
  entityId: string,
  userId: string,
): Promise<ServiceResult<unknown[]>> {
  const links = await prisma.formLink.findMany({
    where: { entityType, entityId },
    include: {
      form: {
        select: {
          id: true, slug: true, name: true, description: true, icon: true,
          status: true, fields: true, settings: true, deletedAt: true,
          workspaceId: true,
        },
      },
    },
  });

  // GET /entity-forms has no workspace id in its URL, so the route plugin's
  // workspace guard cannot reach it (`except`); membership is enforced here
  // instead (contract §2 item 5 — the same rule, just not a URL guard). An
  // entity no form link references is the normal state for most projects and
  // tasks and leaks nothing, so it stays a 200 with an empty list for any
  // signed-in caller. When links exist, the caller only sees links whose form
  // belongs to a workspace they are an ACTIVE member of holding view_forms;
  // a stranger to every linking workspace gets the same 404 as a missing id,
  // and a member lacking the right gets 403.
  if (links.length === 0) return { data: [] };

  // A closed project or page answers like one without forms (spec 086).
  const readable = new Set<string>();
  let forbidden = false;
  for (const workspaceId of new Set(links.map((l) => l.form.workspaceId))) {
    if (await isActiveWorkspaceMember(prisma, workspaceId, userId)) {
      if (!(await entityOpens(prisma, userId, workspaceId, entityType, entityId))) return { data: [] };
      if (await hasCapability(prisma, userId, workspaceId, "view_forms")) {
        readable.add(workspaceId);
      } else {
        forbidden = true;
      }
    }
  }
  if (readable.size === 0) {
    return forbidden
      ? { error: "FORBIDDEN", message: "You do not have permission to do this" }
      : { error: "NOT_FOUND", message: "Not found" };
  }

  const data = links
    .filter((l) => readable.has(l.form.workspaceId) && !l.form.deletedAt)
    .map((l) => ({
      linkId: l.id,
      formId: l.form.id,
      slug: l.form.slug,
      name: l.form.name,
      description: l.form.description,
      icon: l.form.icon,
      status: l.form.status,
      fields: l.form.fields,
      settings: l.form.settings,
    }));

  return { data };
}

// ─── Public (anonymous) platform-form submission (feature 073) ──────────────

type RawFormField = {
  key: string;
  type: string;
  hidden?: boolean;
  required?: boolean;
  options?: string[];
  optionSourceId?: string;
  [k: string]: unknown;
};

type FormPublicSettings = {
  submitLabel?: string;
  successMessage?: string;
  notifyOwner?: boolean;
  notifyRecipients?: string[];
  publicDailySubmissionQuota?: number;
  publicIdentifierFieldKey?: string;
  publicRepeatPolicy?: "allow" | "reject" | "update";
};

type SubmitPublicFormOptions = {
  redis?: QuotaRedis & Partial<FormLockRedis>;
  log?: QuotaLogger;
  captchaToken?: string;
  ip?: string;
  language?: string;
};

function newPublicToken(): string {
  return randomBytes(32).toString("base64url");
}

function buildPublicUrl(token: string): string {
  const base = (process.env.APP_URL ?? "").replace(/\/+$/, "");
  return `${base}/forms/public/${token}`;
}

function publicStateOf(form: {
  publicToken: string | null;
  publicEnabled: boolean;
  status: string;
  settings: unknown;
}): FormPublicStateDTO {
  const settings = (form.settings ?? {}) as FormPublicSettings;
  const quota =
    typeof settings.publicDailySubmissionQuota === "number"
      ? settings.publicDailySubmissionQuota
      : null;
  const live = form.publicEnabled && !!form.publicToken && form.status === "published";
  return {
    enabled: form.publicEnabled,
    published: form.status === "published",
    publicUrl: live && form.publicToken ? buildPublicUrl(form.publicToken) : null,
    dailySubmissionQuota: quota,
  };
}

const PUBLIC_STATE_SELECT = {
  publicToken: true,
  publicEnabled: true,
  status: true,
  settings: true,
  deletedAt: true,
} as const;

export async function getFormPublicState(
  prisma: PrismaClient,
  formId: string,
): Promise<ServiceResult<FormPublicStateDTO>> {
  const form = await prisma.form.findUnique({ where: { id: formId }, select: PUBLIC_STATE_SELECT });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };
  return { data: publicStateOf(form) };
}

export async function enableFormPublic(
  prisma: PrismaClient,
  formId: string,
): Promise<ServiceResult<FormPublicStateDTO>> {
  const form = await prisma.form.findUnique({ where: { id: formId }, select: PUBLIC_STATE_SELECT });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };
  if (form.status !== "published") {
    return { error: "FORM_NOT_PUBLISHED", message: "Publish the form before enabling public submissions" };
  }
  const { fields } = await prisma.form.findUniqueOrThrow({ where: { id: formId }, select: { fields: true } });
  const members = await prisma.optionSource.count({
    where: { id: { in: namedSources(fields) }, deletedAt: null, type: "entity_list", entityType: "members" },
  });
  const token = form.publicToken ?? newPublicToken();
  const updated = await prisma.form.update({
    where: { id: formId },
    data: { publicEnabled: true, publicToken: token },
    select: PUBLIC_STATE_SELECT,
  });
  const warnings = members > 0 ? { warnings: ["The list of members is not shown to visitors. Use a list of your own."] } : {};
  return { data: { ...publicStateOf(updated), ...warnings } };
}

export async function disableFormPublic(
  prisma: PrismaClient,
  formId: string,
): Promise<ServiceResult<FormPublicStateDTO>> {
  const form = await prisma.form.findUnique({ where: { id: formId }, select: PUBLIC_STATE_SELECT });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };
  // Keep the token so re-enabling restores the same link.
  const updated = await prisma.form.update({
    where: { id: formId },
    data: { publicEnabled: false },
    select: PUBLIC_STATE_SELECT,
  });
  return { data: publicStateOf(updated) };
}

export async function rotateFormPublicToken(
  prisma: PrismaClient,
  formId: string,
): Promise<ServiceResult<FormPublicStateDTO>> {
  const form = await prisma.form.findUnique({ where: { id: formId }, select: PUBLIC_STATE_SELECT });
  if (!form || form.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };
  const updated = await prisma.form.update({
    where: { id: formId },
    data: { publicToken: newPublicToken() },
    select: PUBLIC_STATE_SELECT,
  });
  return { data: publicStateOf(updated) };
}

/** Resolve a live public form by token and project the anonymous render schema. */
export async function loadPublicFormByToken(
  prisma: PrismaClient,
  token: string,
): Promise<ServiceResult<PublicPlatformFormSchema>> {
  if (!token) return { error: "FORM_NOT_AVAILABLE", message: "Form not available" };
  const form = await prisma.form.findFirst({
    where: { publicToken: token, publicEnabled: true, status: "published", deletedAt: null },
  });
  if (!form) return { error: "FORM_NOT_AVAILABLE", message: "Form not available" };

  const allFields = (form.fields ?? []) as RawFormField[];
  const publicFields = allFields.filter((f) =>
    isPublicPlatformFormFieldAllowed({ type: f.type as FormFieldType, hidden: f.hidden }),
  );

  // Project each field: strip optionSourceId (internal), inline resolved options
  // so the anonymous renderer needs no authenticated option lookup.
  const projected = [];
  for (const f of publicFields) {
    const { optionSourceId, ...rest } = f;
    let options = rest.options;
    if (optionSourceId) {
      const resolved = await resolveOptions(prisma, optionSourceId, form.workspaceId, null);
      if (!("error" in resolved)) options = resolved.data.map((i) => i.value);
    }
    projected.push({ ...rest, ...(options ? { options } : {}) });
  }

  const { resolvePublicCaptcha } = await import("./base/workspace-captcha.service.js");
  const captcha = await resolvePublicCaptcha(prisma, form.workspaceId);
  const settings = (form.settings ?? {}) as FormPublicSettings;

  return {
    data: {
      formId: form.id,
      name: form.name,
      description: form.description,
      icon: form.icon,
      defaultLanguage: form.defaultLanguage,
      fields: projected as PublicPlatformFormSchema["fields"],
      layout: (form.layout ?? []) as PublicPlatformFormSchema["layout"],
      settings: { submitLabel: settings.submitLabel, successMessage: settings.successMessage },
      captcha,
    },
  };
}

/**
 * Anonymous submission to a public platform Form.
 *
 * Mirrors the authenticated `submitForm` write shape (validateSubmission →
 * fieldMappings → raw baseRecord.create + formSubmission) for a consistent
 * experience, but with NO authenticated user (submission is anonymous:
 * `submitterId: null`, record `createdById` = form owner) and the full public
 * hardening stack: honeypot, workspace CAPTCHA, field-scope allowlist, optional
 * per-form daily quota, and an optional identifier dedup lock. Controls that
 * touch Redis fail open.
 */
export async function submitPublicForm(
  prisma: PrismaClient,
  token: string,
  values: Record<string, unknown>,
  options?: SubmitPublicFormOptions,
): Promise<DetailedResult<PublicPlatformFormSubmitResult>> {
  if (!token) return { error: "FORM_NOT_AVAILABLE", message: "Form not available" };
  const form = await prisma.form.findFirst({
    where: { publicToken: token, publicEnabled: true, status: "published", deletedAt: null },
  });
  if (!form) return { error: "FORM_NOT_AVAILABLE", message: "Form not available" };

  // Honeypot — before anything else. A non-blank trap value is spam: fake
  // success, no record. The key is stripped either way.
  const { cleaned: submitted, isSpam } = stripHoneypot(
    values as Record<string, FieldValue>,
    PUBLIC_FORM_HONEYPOT_FIELD_KEY,
  );
  if (isSpam) return { data: { outcome: "discarded" } };

  const { verifyCaptcha } = await import("./base/workspace-captcha.service.js");
  const captcha = await verifyCaptcha(prisma, form.workspaceId, options?.captchaToken, options?.ip);
  if (captcha.required && !captcha.ok) {
    return { error: "CAPTCHA_FAILED", message: "CAPTCHA verification failed" };
  }

  // Field-scope: the accepted set is the allowlisted public fields, keyed by
  // formFieldKey. Anything else is rejected (defence-in-depth — the rendered
  // form is not the boundary; what is accepted is).
  const allFields = (form.fields ?? []) as RawFormField[];
  const publicFields = allFields.filter((f) =>
    isPublicPlatformFormFieldAllowed({ type: f.type as FormFieldType, hidden: f.hidden }),
  );
  const allowedKeys = new Set(publicFields.map((f) => f.key));
  for (const k of Object.keys(submitted)) {
    if (!allowedKeys.has(k)) {
      return { error: "UNKNOWN_FIELD", message: `Field "${k}" is not on this form`, details: { fieldId: k } };
    }
  }

  // Validate against the PUBLIC field set only (a required field that was
  // allowlisted-out must not make every public submission fail).
  const validationErrors = validateSubmission(publicFields as never, submitted as Record<string, unknown>);
  if (validationErrors.length > 0) {
    return { error: "VALIDATION", message: validationErrors[0]!.message };
  }

  // Map form values → table column ids (allowed keys only).
  const mappings = (form.fieldMappings ?? []) as FieldMapping[];
  const mappedValues: Record<string, unknown> = {};
  const keyToTarget: Record<string, string> = {};
  for (const m of mappings) {
    keyToTarget[m.formFieldKey] = m.targetFieldId;
    if (allowedKeys.has(m.formFieldKey) && submitted[m.formFieldKey] !== undefined) {
      mappedValues[m.targetFieldId] = cellValue(submitted[m.formFieldKey]);
    }
  }

  const settings = (form.settings ?? {}) as FormPublicSettings;
  const dailyQuota =
    typeof settings.publicDailySubmissionQuota === "number" ? settings.publicDailySubmissionQuota : null;

  // Optional identifier dedup (config-gated via settings; parity with base-view
  // repeat policy). Engages only with an identifier field + a non-"allow" policy.
  const repeatPolicy = settings.publicRepeatPolicy ?? "allow";
  const identifierKey = settings.publicIdentifierFieldKey;
  const identifierTarget = identifierKey ? keyToTarget[identifierKey] : undefined;
  const useDedup = !!(identifierKey && identifierTarget && allowedKeys.has(identifierKey) && repeatPolicy !== "allow");

  let lockToken: string | null = null;
  let lockKey = "";
  const lockRedis =
    useDedup && hasLockRedis(options?.redis) ? (options!.redis as QuotaRedis & FormLockRedis) : null;

  if (useDedup) {
    const idValue = submitted[identifierKey!] as FieldValue;
    if (isBlank(idValue)) {
      return { error: "IDENTIFIER_REQUIRED", message: "Identifier is required", details: { fieldId: identifierKey } };
    }
    lockKey = identifierLockKey(form.id, idValue);
    if (lockRedis) {
      lockToken = await tryAcquireIdentifierLock(lockRedis, lockKey);
      if (!lockToken) {
        return { error: "SUBMISSION_BUSY", message: "Please wait a moment and try again." };
      }
    }
  }

  try {
    if (useDedup) {
      const idValue = submitted[identifierKey!] as FieldValue;
      const prior = await findPriorSubmission(prisma, {
        tableId: form.tableId,
        sourceType: "public_form",
        sourceEntityId: form.id,
        identifierFieldId: identifierTarget!,
        value: idValue,
      });
      if (prior) {
        if (repeatPolicy === "reject") {
          return {
            error: "DUPLICATE_SUBMISSION",
            message: "This has already been submitted",
            details: { fieldId: identifierKey },
          };
        }
        // update: revise the earlier record + its submission rather than adding a second.
        const merged = { ...(prior.values as Record<string, unknown>), ...mappedValues };
        await prisma.baseRecord.update({
          where: { id: prior.id },
          data: { values: merged as Prisma.InputJsonValue },
        });
        await prisma.formSubmission.updateMany({
          where: { formId: form.id, resultRecordId: prior.id },
          data: { values: submitted as Prisma.InputJsonValue },
        });
        return { data: { outcome: "updated", recordId: prior.id } };
      }
    }

    if (options?.redis && dailyQuota != null) {
      const quota = await consumeFormDailySubmissionQuota(options.redis, form.id, dailyQuota, options.log);
      if ("error" in quota) return { error: quota.error, message: quota.message };
    }

    let record;
    try {
      // No authenticated submitter — attribute the record to the form owner
      // with a public-form marker (the anonymous submission is the
      // FormSubmission below, with submitterId: null).
      record = await prisma.baseRecord.create({
        data: {
          tableId: form.tableId,
          values: mappedValues as Prisma.InputJsonValue,
          createdById: form.createdById,
          sourceType: "public_form",
          sourceEntityId: form.id,
          sourceEntityName: form.name,
        },
      });
    } catch (e) {
      if (options?.redis && dailyQuota != null) {
        await releaseFormDailySubmissionQuota(options.redis, form.id, dailyQuota);
      }
      throw e;
    }
    // Anonymous: the actor is null (contracts/events.md, FR-020).
    await publishRecordWrite(prisma, {
      tableId: form.tableId,
      recordId: record.id,
      before: null,
      after: mappedValues,
      actorId: null,
    });

    const submission = await prisma.formSubmission.create({
      data: {
        formId: form.id,
        submitterId: null,
        values: submitted as Prisma.InputJsonValue,
        targetType: "base_table",
        targetId: form.tableId,
        resultRecordId: record.id,
        status: "pending",
        language: options?.language ?? form.defaultLanguage ?? "en",
        sourceType: "public_form",
        sourceEntityId: form.id,
        sourceEntityName: form.name,
      },
    });

    // Notify owner + configured recipients (mirror authed submit).
    const recipientIds = new Set<string>();
    if (settings.notifyOwner) recipientIds.add(form.createdById);
    if (settings.notifyRecipients) for (const rid of settings.notifyRecipients) recipientIds.add(rid);
    await createNotification(prisma, {
      userIds: [...recipientIds],
      type: "form_submission",
      title: `New submission on "${form.name}"`,
      body: "A new public form response was submitted",
      data: { formId: form.id, submissionId: submission.id },
      about: { workspaceId: form.workspaceId },
    }).catch(() => {});

    // `form.submitted` (FR-021). Anonymous: there is no actor.
    publishFormSubmitted(prisma, {
      workspaceId: form.workspaceId,
      formId: form.id,
      formName: form.name,
      submissionId: submission.id,
      recordId: record.id,
      actorId: null,
      values: submitted,
    });

    return { data: { outcome: "created", recordId: record.id, submissionId: submission.id } };
  } finally {
    if (lockToken && lockRedis) {
      await releaseIdentifierLock(lockRedis, lockKey, lockToken);
    }
  }
}
