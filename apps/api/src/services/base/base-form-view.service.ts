// 058 US 10 — public Form view: load schema, validate + insert submission.
// 062 — hardened for space use: indexed token lookup, space-aware load,
// relation lookups closed for spaces.
import type { PrismaClient } from "@prisma/client";
import type {
  BaseField,
  BaseViewConfig,
  CaptchaProvider,
  FieldValue,
  PublicFormField,
  PublicFieldTypeConfig,
} from "@axon/shared-types";
import { isPublicFormFieldVisible } from "@axon/shared-types";
import { PUBLIC_FORM_HONEYPOT_FIELD_KEY } from "@axon/shared-types";
import type { DetailedResult, ServiceResult } from "../../lib/service-result.js";
import { fieldIdOf } from "../../lib/service-result.js";
import type { QuotaLogger, QuotaRedis } from "../data-table-api/daily-write-quota.js";
import {
  consumeFormDailySubmissionQuota,
  releaseFormDailySubmissionQuota,
} from "./form-daily-submission-quota.js";
import {
  findPriorSubmission,
  hasLockRedis,
  identifierLockKey,
  isBlank,
  releaseIdentifierLock,
  stripHoneypot,
  tryAcquireIdentifierLock,
  type FormLockRedis,
} from "./public-form-hardening.js";
import { makerOfForm } from "./base-view.service.js";
import { makerRefusal } from "../space/maker-right.service.js";
// Re-exported for compatibility: consumers (and tests) still import this type
// from here even though it now lives in public-form-hardening.
export type { FormLockRedis } from "./public-form-hardening.js";

type FormConfig = {
  type: "form";
  title?: string;
  description?: string;
  submitLabel?: string;
  successMessage?: string;
  visibleFieldIds: string[];
  fieldHelpText?: Record<string, string>;
  requiresAuth: boolean;
  token?: string;
  identifierFieldId?: string;
  repeatPolicy?: "allow" | "reject" | "update";
  publishAcknowledgedAt?: string;
  publishedById?: string;
  contentTypeId?: string;
  dailySubmissionQuota?: number;
};

type LoadedForm = {
  view: { id: string; name: string };
  captcha?: { provider: CaptchaProvider; siteKey: string } | null;
  form: {
    title?: string;
    description?: string;
    submitLabel?: string;
    successMessage?: string;
    fields: PublicFormField[];
    fieldHelpText?: Record<string, string>;
    /** Disclosed deliberately: a submitter benefits from knowing "one per
     *  email" BEFORE typing a long report. Neither value reveals anything about
     *  the space's contents, and both stay enforced server-side regardless of
     *  what the client does with them. */
    identifierFieldId?: string;
    repeatPolicy?: "allow" | "reject" | "update";
  };
};

/**
 * Everything the public endpoints need, resolved once.
 *
 * The three anonymous entry points used to each re-derive this, and `submitForm`
 * managed to query the view twice on its own — four round trips to answer one
 * submission. They now share this.
 */
type FormContext = {
  /** `makerId`: the person in whose name and with whose role in the space the form writes (spec 088). */
  view: { id: string; name: string; sourceId: string; makerId: string };
  config: FormConfig;
  fields: BaseField[];
  workspaceId: string;
  /** The Space owning the form's table, when there is one. Null for a generic
   *  data table — the distinction gates relation lookups (see searchRelations). */
  space: { id: string; workspaceId: string } | null;
};

export type SubmitFormOptions = {
  redis?: QuotaRedis & Partial<FormLockRedis>;
  log?: QuotaLogger;
  captchaToken?: string;
  ip?: string;
};

function isRelationConfig(
  config: BaseField["config"],
): config is Extract<BaseField["config"], { type: "relation" }> {
  return config.type === "relation";
}

function isSelectConfig(
  config: BaseField["config"],
): config is Extract<BaseField["config"], { type: "select" | "multi_select" }> {
  return config.type === "select" || config.type === "multi_select";
}

/** Project a live field to the public GET schema — strip internal topology. */
export function projectPublicFormField(field: BaseField): PublicFormField {
  const { tableId: _tableId, config, ...rest } = field;
  return { ...rest, config: projectPublicFieldConfig(field.type, config) };
}

function projectPublicFieldConfig(
  type: BaseField["type"],
  config: BaseField["config"],
): PublicFieldTypeConfig {
  if (type === "relation" && isRelationConfig(config)) {
    return { type: "relation", cardinality: config.cardinality };
  }
  if (type === "select" && config.type === "select") {
    return {
      type: "select",
      options: config.options,
      ...(config.cachedLabels ? { cachedLabels: config.cachedLabels } : {}),
    };
  }
  if (type === "multi_select" && config.type === "multi_select") {
    return {
      type: "multi_select",
      options: config.options,
      ...(config.cachedLabels ? { cachedLabels: config.cachedLabels } : {}),
    };
  }
  return config as PublicFieldTypeConfig;
}

/**
 * Resolve a form by its public token.
 *
 * The token lives inside `config.typeConfig` JSON, so this is a JSON-path
 * predicate rather than an indexed column. That is still enormously better than
 * what it replaced: a `findMany` over EVERY form view in the database followed
 * by a JavaScript `.find()`. On an unauthenticated endpoint, per-request cost
 * that grows with total tenant count is a denial-of-service lever, not merely
 * slow. If the JSON predicate itself ever shows up in profiling, the fix is a
 * functional index on the expression — deferred until there is evidence.
 *
 * The token is bound as a parameter, never interpolated.
 */
async function loadFormContext(
  prisma: PrismaClient,
  token: string,
): Promise<ServiceResult<FormContext>> {
  // A blank token must never match a form whose token key is missing.
  if (!token) return { error: "NOT_FOUND", message: "Form not found" };

  const hits = await prisma.$queryRaw<Array<{ id: string }>>`
    SELECT "id" FROM "BaseView"
    WHERE "type" = 'form'
      AND "deletedAt" IS NULL
      AND "config" -> 'typeConfig' ->> 'token' = ${token}
    LIMIT 1
  `;
  const hit = hits[0];
  if (!hit) return { error: "NOT_FOUND", message: "Form not found" };

  const view = await prisma.baseView.findFirst({ where: { id: hit.id, deletedAt: null } });
  if (!view) return { error: "NOT_FOUND", message: "Form not found" };

  const config = (view.config as BaseViewConfig & { typeConfig: FormConfig }).typeConfig;
  if (config.requiresAuth !== false) {
    return { error: "REQUIRES_AUTH", message: "Form requires authentication" };
  }

  // Custom tables only, as in 058.
  if (view.sourceKind !== "custom") return { error: "NOT_FOUND", message: "Source not supported" };
  const table = await prisma.baseTable.findFirst({
    where: { id: view.sourceId, deletedAt: null },
    include: { fields: true },
  });
  if (!table) return { error: "NOT_FOUND", message: "Source table missing" };

  // Deliberately queried WITHOUT a `deletedAt: null` filter, so a soft-deleted
  // space is distinguishable from a table that never had one. A form on a
  // deleted space must stop accepting submissions rather than keep filing into
  // a space nobody can see (spec edge case).
  const space = await prisma.space.findFirst({
    where: { tableId: view.sourceId },
    select: { id: true, workspaceId: true, deletedAt: true },
  });
  if (space?.deletedAt) return { error: "NOT_FOUND", message: "Form not found" };

  const makerId = makerOfForm(view, config);
  if (await makerRefusal(prisma, { tableId: view.sourceId, makerId, write: { kind: "contribute" } })) {
    return { error: "NOT_FOUND", message: "Form not found" };
  }

  // Live fields only, in the order the publisher declared. A field removed from
  // the table after publishing simply drops out — the form must not offer a
  // field that no longer exists (spec edge case).
  const byId = new Map(table.fields.map((f) => [f.id, f]));
  const fields = config.visibleFieldIds
    .map((id) => byId.get(id))
    .filter((f): f is NonNullable<typeof f> => !!f && !f.deletedAt)
    .filter((f) =>
      isPublicFormFieldVisible({
        type: f.type as BaseField["type"],
        config: f.config as BaseField["config"],
        hidden: false,
      }),
    )
    .map(
      (f): BaseField => ({
        id: f.id,
        tableId: f.tableId,
        name: f.name,
        type: f.type as BaseField["type"],
        config: f.config as BaseField["config"],
        position: f.position,
        isPrimary: f.isPrimary,
        deletedAt: null,
      }),
    );

  return {
    data: {
      view: {
        id: view.id,
        name: view.name,
        sourceId: view.sourceId,
        makerId,
      },
      config,
      fields,
      workspaceId: table.workspaceId,
      space: space ? { id: space.id, workspaceId: space.workspaceId } : null,
    },
  };
}

/** Look up a Form view by its token and project the public schema. */
export async function loadFormByToken(
  prisma: PrismaClient,
  token: string,
): Promise<ServiceResult<LoadedForm>> {
  const ctx = await loadFormContext(prisma, token);
  if ("error" in ctx) return { error: ctx.error, message: ctx.message };

  const { resolvePublicCaptcha } = await import("./workspace-captcha.service.js");
  const captcha = await resolvePublicCaptcha(prisma, ctx.data.workspaceId);

  return {
    data: {
      view: { id: ctx.data.view.id, name: ctx.data.view.name },
      captcha,
      form: {
        title: ctx.data.config.title,
        description: ctx.data.config.description,
        submitLabel: ctx.data.config.submitLabel,
        successMessage: ctx.data.config.successMessage,
        fields: ctx.data.fields.map(projectPublicFormField),
        fieldHelpText: ctx.data.config.fieldHelpText,
        identifierFieldId: ctx.data.config.identifierFieldId,
        repeatPolicy: ctx.data.config.repeatPolicy ?? "allow",
      },
    },
  };
}

export type SubmitOutcome = "created" | "updated" | "discarded";

/**
 * Validate + create a record from a public form submission.
 *
 * The write goes through `createRecord`, NOT `prisma.baseRecord.create`. That
 * distinction is the whole point of this feature: the direct create bypassed
 * content-type validation, space required-fields, relation-target validation,
 * table rules, the activity log, and the `space_entry.created` event. A public
 * submission could violate rules the space enforces on its own members, and
 * nothing watching the space was told it had arrived.
 */
export async function submitForm(
  prisma: PrismaClient,
  token: string,
  values: Record<string, FieldValue>,
  options?: SubmitFormOptions,
): Promise<DetailedResult<{ recordId?: string; outcome: SubmitOutcome }>> {
  const ctx = await loadFormContext(prisma, token);
  if ("error" in ctx) return { error: ctx.error, message: ctx.message };
  const { view, fields } = ctx.data;

  // Honeypot trap — before the unknown-field allowlist. Bots that fill every
  // input hit `_hp_url`; humans never see it. A non-blank value is spam: fake
  // success, no record. Blank/absent values are stripped and ignored.
  const { cleaned: submitted, isSpam } = stripHoneypot(values, PUBLIC_FORM_HONEYPOT_FIELD_KEY);
  if (isSpam) {
    return { data: { outcome: "discarded" } };
  }

  const { verifyCaptcha } = await import("./workspace-captcha.service.js");
  const captcha = await verifyCaptcha(
    prisma,
    ctx.data.workspaceId,
    options?.captchaToken,
    options?.ip,
  );
  if (captcha.required && !captcha.ok) {
    return { error: "CAPTCHA_FAILED", message: "CAPTCHA verification failed" };
  }

  // Reject any keys outside the exposed set (defence-in-depth — what the form
  // rendered is not the boundary; what is accepted is). Runs before anything
  // else so a probe for hidden fields cannot be distinguished by timing from a
  // merely invalid value.
  const visibleIds = new Set(fields.map((f) => f.id));
  for (const k of Object.keys(submitted)) {
    if (!visibleIds.has(k)) {
      return {
        error: "UNKNOWN_FIELD",
        message: `Field "${k}" is not on this form`,
        details: { fieldId: k },
      };
    }
  }

  // Form-level required flags. Space-level required fields are enforced further
  // down by createRecord, which owns that rule for every write path.
  for (const f of fields) {
    if ((f as { required?: boolean }).required) {
      if (isBlank(submitted[f.id])) {
        return {
          error: "VALIDATION",
          message: `Required field missing: ${f.name}`,
          details: { fieldId: f.id },
        };
      }
    }
  }

  // ── identifier + repeat policy (FR-017 … FR-022) ──
  const identifierFieldId = ctx.data.config.identifierFieldId;
  const repeatPolicy = ctx.data.config.repeatPolicy ?? "allow";

  if (identifierFieldId) {
    // The identifier must still be an exposed, live field. Config validation
    // enforces this on save, but a field deleted from the table afterwards
    // would drop out of `fields` — better to refuse than to file entries that
    // can be neither deduplicated nor traced to a submitter.
    if (!visibleIds.has(identifierFieldId)) {
      return { error: "NOT_FOUND", message: "Form not found" };
    }
    if (isBlank(submitted[identifierFieldId])) {
      const field = fields.find((f) => f.id === identifierFieldId);
      return {
        error: "IDENTIFIER_REQUIRED",
        message: `${field?.name ?? "Identifier"} is required`,
        details: { fieldId: identifierFieldId },
      };
    }
  }

  if (identifierFieldId && repeatPolicy !== "allow") {
    const identifierValue = submitted[identifierFieldId];
    if (identifierValue === undefined) {
      return { error: "IDENTIFIER_REQUIRED", message: "Identifier is required" };
    }
    const lockKey = identifierLockKey(view.id, identifierValue);
    let lockToken: string | null = null;
    const lockRedis = hasLockRedis(options?.redis) ? options.redis : null;
    if (lockRedis) {
      lockToken = await tryAcquireIdentifierLock(lockRedis, lockKey);
      if (!lockToken) {
        return {
          error: "SUBMISSION_BUSY",
          message: "Please wait a moment and try again.",
        };
      }
    }

    try {
      const prior = await findPriorSubmission(prisma, {
        tableId: view.sourceId,
        sourceType: "form_view",
        sourceEntityId: view.id,
        identifierFieldId,
        value: identifierValue,
      });

      if (prior) {
        if (repeatPolicy === "reject") {
          const field = fields.find((f) => f.id === identifierFieldId);
          return {
            error: "DUPLICATE_SUBMISSION",
            message: `This ${field?.name ?? "identifier"} has already submitted this form`,
            details: { fieldId: identifierFieldId },
          };
        }

        // repeatPolicy === "update" — revise the earlier entry rather than
        // creating a second. The publisher opted into this knowing an identifier
        // is an unverified claim (FR-020a); what the product owes them in return
        // is that the revision is never silent (FR-020b).
        const overwrite = { kind: "edit" as const, entryIds: [prior.id] };
        if (await makerRefusal(prisma, { tableId: view.sourceId, makerId: view.makerId, write: overwrite })) {
          return { error: "NOT_FOUND", message: "Form not found" };
        }
        const { patchRecord } = await import("./base-record.service.js");
        const before = { ...(prior.values as Record<string, FieldValue>) };
        // Events left ON deliberately: a revision changes what a member is
        // looking at, so the space should hear about it exactly as it would for
        // any other update.
        const patched = await patchRecord(prisma, prior.id, submitted, { skipInverseSync: true });
        if ("error" in patched) {
          const fieldId = fieldIdOf(patched);
          return {
            error: patched.error,
            message: patched.message,
            ...(fieldId ? { details: { fieldId } } : {}),
          };
        }

        const changed = Object.keys(submitted).filter(
          (k) => JSON.stringify(before[k]) !== JSON.stringify(submitted[k]),
        );
        try {
          const { logActivity } = await import("./base-record-activity.service.js");
          await logActivity(prisma, prior.id, view.makerId, "record.public_revised", {
            fieldsChanged: changed,
            // Kept so a member can see what the entry said before. Without it,
            // "revised" tells them their triage may be stale but not how.
            previousValues: Object.fromEntries(changed.map((k) => [k, before[k] ?? null])),
            formViewId: view.id,
          });
        } catch {
          // Never fail a committed revision on its audit trail.
        }

        return { data: { recordId: prior.id, outcome: "updated" } };
      }

      const dailySubmissionQuota = ctx.data.config.dailySubmissionQuota;
      if (options?.redis && dailySubmissionQuota != null) {
        const quota = await consumeFormDailySubmissionQuota(
          options.redis,
          view.id,
          dailySubmissionQuota,
          options.log,
        );
        if ("error" in quota) {
          return { error: quota.error, message: quota.message };
        }
      }

      const contentTypeId = ctx.data.config.contentTypeId;
      const valuesToWrite = contentTypeId
        ? { ...submitted, __contentTypeId: contentTypeId }
        : submitted;

      const { createRecord } = await import("./base-record.service.js");
      const created = await createRecord(prisma, {
        tableId: view.sourceId,
        values: valuesToWrite,
        createdById: view.makerId,
        // Anonymous: the publisher is the creator, not the person submitting (FR-020).
        actorId: null,
        source: "form_view",
        sourceRef: { type: "form_view", entityId: view.id, entityName: view.name },
      });
      if ("error" in created) {
        if (options?.redis && dailySubmissionQuota != null) {
          await releaseFormDailySubmissionQuota(options.redis, view.id, dailySubmissionQuota);
        }
        const fieldId = fieldIdOf(created);
        return {
          error: created.error,
          message: created.message,
          ...(fieldId ? { details: { fieldId } } : {}),
        };
      }

      await notifyPublisher(prisma, { ...view, workspaceId: ctx.data.workspaceId }, ctx.data.space !== null);

      return { data: { recordId: created.data.id, outcome: "created" } };
    } finally {
      if (lockToken && lockRedis) {
        await releaseIdentifierLock(lockRedis, lockKey, lockToken);
      }
    }
  }

  const dailySubmissionQuota = ctx.data.config.dailySubmissionQuota;
  if (options?.redis && dailySubmissionQuota != null) {
    const quota = await consumeFormDailySubmissionQuota(
      options.redis,
      view.id,
      dailySubmissionQuota,
      options.log,
    );
    if ("error" in quota) {
      return { error: quota.error, message: quota.message };
    }
  }

  // FR-008 — the form declares the kind of entry it files; the submitter never
  // does. Injected here, AFTER the unknown-field check, so a client that tries
  // to send `__contentTypeId` itself is rejected rather than trusted.
  const contentTypeId = ctx.data.config.contentTypeId;
  const valuesToWrite = contentTypeId
    ? { ...submitted, __contentTypeId: contentTypeId }
    : submitted;

  const { createRecord } = await import("./base-record.service.js");
  const created = await createRecord(prisma, {
    tableId: view.sourceId,
    values: valuesToWrite,
    // The publisher is the creator (FR-007) — there is no authenticated
    // submitter to attribute this to. The marker below is what stops that
    // reading as work the publisher did themselves.
    createdById: view.makerId,
    // Anonymous: no person is the actor (FR-020).
    actorId: null,
    source: "form_view",
    sourceRef: { type: "form_view", entityId: view.id, entityName: view.name },
  });
  if ("error" in created) {
    if (options?.redis && dailySubmissionQuota != null) {
      await releaseFormDailySubmissionQuota(options.redis, view.id, dailySubmissionQuota);
    }
    // createRecord's declared return type is the plain ServiceResult, so the
    // field detail survives at runtime but not in the signature — read it back
    // through the guard rather than asserting.
    const fieldId = fieldIdOf(created);
    return {
      error: created.error,
      message: created.message,
      ...(fieldId ? { details: { fieldId } } : {}),
    };
  }

  await notifyPublisher(prisma, { ...view, workspaceId: ctx.data.workspaceId }, ctx.data.space !== null);

  return { data: { recordId: created.data.id, outcome: "created" } };
}

/** How long submissions are folded into one notification (FR-011 scenario 2). */
const NOTIFY_COALESCE_MS = 10 * 60 * 1000;

/**
 * Tell whoever published the form that something arrived (FR-011).
 *
 * Coalesced: a form linked from an announcement can take a burst, and one
 * notification per submission would bury every other notification the person
 * has — the requirement is explicit that a burst must not make the space
 * unusable. Within the window we update the existing unread notification's
 * count rather than adding another.
 *
 * Best-effort throughout. The submission is already committed by the time this
 * runs, and a notification failure must never turn a successful submission into
 * an error the submitter sees (SC-003).
 */
async function notifyPublisher(
  prisma: PrismaClient,
  view: { id: string; name: string; makerId: string; workspaceId: string },
  isSpace: boolean,
): Promise<void> {
  if (!isSpace) return; // generic data-table forms keep 058's silent behaviour
  try {
    const since = new Date(Date.now() - NOTIFY_COALESCE_MS);
    const existing = await prisma.notification.findFirst({
      where: {
        userId: view.makerId,
        type: "form_submission",
        // `isRead` is the canonical flag on this model; `readAt` is only
        // stamped alongside it. Coalescing into an already-read notification
        // would silently revive something the publisher had dismissed.
        isRead: false,
        createdAt: { gte: since },
      },
      orderBy: { createdAt: "desc" },
    });

    const priorCount =
      existing && typeof (existing.data as { count?: unknown } | null)?.count === "number"
        ? ((existing.data as { count: number }).count)
        : 1;

    if (existing && (existing.data as { viewId?: string } | null)?.viewId === view.id) {
      const count = priorCount + 1;
      await prisma.notification.update({
        where: { id: existing.id },
        data: {
          title: `${count} new submissions`,
          body: `via "${view.name}"`,
          data: { viewId: view.id, count },
        },
      });
      return;
    }

    const { createNotification } = await import("../notification.service.js");
    await createNotification(prisma, {
      userIds: [view.makerId],
      about: { workspaceId: view.workspaceId },
      type: "form_submission",
      title: "New form submission",
      body: `via "${view.name}"`,
      data: { viewId: view.id, count: 1 },
    });
  } catch {
    // Swallowed on purpose — see the doc comment.
  }
}

/**
 * 058 US 10 / Decision 11 — token-scoped relation lookup.
 *
 * 062: **closed for space-owned forms.** The scoping here is real but narrow —
 * it confirms the field is on the form and reads `targetTableId` from the field
 * config rather than the client. What it cannot do is limit what the target
 * table CONTAINS, so an anonymous holder of the link can enumerate that table's
 * primary-name values with single-letter queries. On a space that contradicts
 * FR-014 ("MUST NOT disclose anything about the space beyond the fields it
 * exposes") and SC-008 outright.
 *
 * Generic data-table forms keep 058's behaviour so this does not regress them.
 * Re-opening this for spaces needs its own decision about which records an
 * anonymous form-filler may see, which is a bigger question than this feature.
 */
export async function searchRelations(
  prisma: PrismaClient,
  token: string,
  fieldId: string,
  q: string,
  limit: number,
): Promise<ServiceResult<{ results: Array<{ id: string; name: string }> }>> {
  if (q.length > 200) return { error: "VALIDATION", message: "q too long" };
  const ctx = await loadFormContext(prisma, token);
  if ("error" in ctx) return { error: ctx.error, message: ctx.message };

  if (ctx.data.space) {
    return { error: "NOT_FOUND", message: "Field not on this form" };
  }

  if (q.trim().length < 2) return { data: { results: [] } };

  // Confirm the requested fieldId is on the form (server-resolved scope).
  const field = ctx.data.fields.find((f) => f.id === fieldId);
  if (!field) return { error: "NOT_FOUND", message: "Field not on this form" };
  if (field.type !== "relation") {
    return { error: "VALIDATION", message: "Field is not a relation field" };
  }

  // Resolve the target table from the field config (NEVER trust the client to
  // supply a table id).
  const cfg = field.config as { type: "relation"; targetTableId?: string } | undefined;
  const targetTableId = cfg?.targetTableId;
  if (!targetTableId) {
    return { error: "VALIDATION", message: "Relation field has no target table" };
  }
  const targetTable = await prisma.baseTable.findFirst({
    where: { id: targetTableId, deletedAt: null },
    include: { fields: true },
  });
  if (!targetTable) return { error: "NOT_FOUND", message: "Target table missing" };

  // Identify the primary-name field (or fall back to first field).
  const nameField = targetTable.fields.find((f) => f.isPrimary) ?? targetTable.fields[0];
  if (!nameField) return { data: { results: [] } };

  // Fetch records and filter by primary-name substring client-side. JSONB has
  // no direct text-key index without an extra GIN; for v2 small tables this is
  // adequate.
  const records = await prisma.baseRecord.findMany({
    where: { tableId: targetTableId, deletedAt: null },
    take: 200,
    orderBy: { createdAt: "desc" },
  });
  const ql = q.toLowerCase();
  const results = records
    .map((r) => {
      const v = (r.values as Record<string, unknown>)[nameField.id];
      const name = typeof v === "string" ? v : v == null ? "" : String(v);
      return { id: r.id, name };
    })
    .filter((r) => (ql ? r.name.toLowerCase().includes(ql) : true))
    .slice(0, limit);

  return { data: { results } };
}
