import type { PrismaClient } from "@prisma/client";
import type {
  BaseView,
  BaseViewConfig,
  BaseViewPrivacy,
  BaseViewType,
  SourceRef,
  SystemTableKey,
  ViewTypeConfig,
} from "@axon/shared-types";
import { permittedEntryFieldIds } from "@axon/shared-types";
import type { ServiceResult } from "../../lib/service-result.js";
import { isAdministrator } from "../administrators.js";
import { openTableIds, tableOpens } from "./table-access.js";
import { spaceWriteRefusal } from "../space/space-permissions.service.js";
import { stoppedMakers, type Stopped } from "../space/maker-right.service.js";

type ViewRow = {
  id: string;
  workspaceId: string;
  sourceKind: string;
  sourceId: string;
  name: string;
  type: string;
  config: unknown;
  privacy: string;
  createdById: string;
  createdAt: Date;
  updatedAt: Date;
  deletedAt: Date | null;
};

function toView(row: ViewRow): BaseView {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    source: {
      kind: row.sourceKind as "custom" | "system",
      id: row.sourceId,
    } as SourceRef,
    name: row.name,
    type: row.type as BaseViewType,
    config: row.config as BaseViewConfig,
    privacy: row.privacy as BaseViewPrivacy,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    deletedAt: row.deletedAt ? row.deletedAt.toISOString() : null,
  };
}

function isValidSystemKey(s: string): s is SystemTableKey {
  return s === "tasks" || s === "projects" || s === "routine_runs";
}

/**
 * Restore-route resolver for base-views (lib/workspace-guard.ts exports no
 * view AnyState variant): same single-row lookup as the guard's
 * resolveBaseView, but the view's own deletedAt is IGNORED so a soft-deleted
 * view still resolves for its members — the plain resolver would 404 the
 * deleted row and a legitimate member could never reach the restore route.
 * Missing rows return null. Signature matches the guard's WorkspaceResolver.
 */
export async function resolveBaseViewAnyState(
  prisma: PrismaClient,
  id: string,
): Promise<{ workspaceId: string; parentId?: string } | null> {
  const row = await prisma.baseView.findUnique({ where: { id }, select: { workspaceId: true } });
  return row ? { workspaceId: row.workspaceId } : null;
}

type FormConfig = Extract<ViewTypeConfig, { type: "form" }>;

function formOf(config: unknown): FormConfig | null {
  const typeConfig = (config as Partial<BaseViewConfig> | null)?.typeConfig;
  return typeConfig?.type === "form" ? typeConfig : null;
}

/** A form that asks for a sign-in. Only `publishForm` makes one public; a client cannot send that state (spec 088). */
function closedForm(form: FormConfig): FormConfig {
  const { token: _token, publishAcknowledgedAt: _at, publishedById: _by, ...rest } = form;
  return { ...rest, requiresAuth: true };
}

async function newFormToken(): Promise<string> {
  const { randomBytes } = await import("crypto");
  return randomBytes(24).toString("base64url");
}

/** Whoever writes for a public form is its maker: the person who published it, for old ones the one who made the view. */
export function makerOfForm(view: { createdById: string }, form: { publishedById?: string }): string {
  return form.publishedById ?? view.createdById;
}

/** A public form lets strangers write into the space, so it needs somebody who may write there themselves. */
async function publicFormRefusal(prisma: PrismaClient, tableId: string, userId: string) {
  const message = await spaceWriteRefusal(prisma, tableId, userId, { kind: "contribute" });
  return message === null ? null : { error: "FORBIDDEN" as const, message };
}

/** A table is only ever seen through a view. The table of a form is made without one, and the last one can be deleted. */
async function ensureSomeView(prisma: PrismaClient, workspaceId: string, userId: string, tableId: string): Promise<void> {
  const visible = { sourceKind: "custom", sourceId: tableId, deletedAt: null, OR: [{ privacy: "workspace" }, { createdById: userId }] };
  if (await prisma.baseView.findFirst({ where: visible, select: { id: true } })) return;
  // Only for a live table of this workspace: the id comes from the address.
  const table = await prisma.baseTable.findFirst({ where: { id: tableId, workspaceId, deletedAt: null }, select: { id: true } });
  if (!table) return;
  const config: BaseViewConfig = {
    filter: { op: "and", children: [] },
    sort: [],
    groupBy: null,
    visibleFieldIds: [],
    typeConfig: { type: "table" },
  };
  await prisma.baseView.create({
    data: { workspaceId, sourceKind: "custom", sourceId: tableId, name: "All records", type: "table", privacy: "workspace", createdById: userId, config },
  });
}

export async function listViews(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  opts: { sourceKind?: string; sourceId?: string } = {},
): Promise<ServiceResult<BaseView[]>> {
  if (opts.sourceKind === "custom" && opts.sourceId && (await tableOpens(prisma, userId, opts.sourceId))) await ensureSomeView(prisma, workspaceId, userId, opts.sourceId);
  const rows = await prisma.baseView.findMany({
    where: {
      workspaceId,
      deletedAt: null,
      OR: [{ privacy: "workspace" }, { createdById: userId }],
      ...(opts.sourceKind ? { sourceKind: opts.sourceKind } : {}),
      ...(opts.sourceId ? { sourceId: opts.sourceId } : {}),
    },
    orderBy: { updatedAt: "desc" },
  });
  const open = await openTableIds(prisma, userId, rows.flatMap((row) => (row.sourceKind === "custom" ? [row.sourceId] : [])));
  return { data: rows.filter((row) => row.sourceKind !== "custom" || open.has(row.sourceId)).map(toView) };
}

export async function getView(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
): Promise<ServiceResult<BaseView>> {
  const row = await prisma.baseView.findFirst({
    where: {
      id: viewId,
      deletedAt: null,
      OR: [{ privacy: "workspace" }, { createdById: userId }],
    },
  });
  if (!row) return { error: "NOT_FOUND", message: "View not found" };
  return { data: toView(row) };
}

export async function createView(
  prisma: PrismaClient,
  input: {
    workspaceId: string;
    source: SourceRef;
    name: string;
    type: BaseViewType;
    config: BaseViewConfig;
    createdById: string;
  },
): Promise<ServiceResult<BaseView>> {
  const name = input.name.trim();
  if (!name || name.length > 80)
    return { error: "VALIDATION", message: "name must be 1-80 chars" };

  // Validate source
  if (input.source.kind === "custom") {
    const table = await prisma.baseTable.findFirst({
      where: { id: input.source.id, workspaceId: input.workspaceId, deletedAt: null },
      select: { id: true },
    });
    if (!table) return { error: "SOURCE_NOT_FOUND", message: "Custom table not found" };
  } else if (!isValidSystemKey(input.source.id)) {
    return { error: "SOURCE_NOT_FOUND", message: `Unknown system source: ${input.source.id}` };
  }

  if (input.config.typeConfig.type !== input.type)
    return { error: "VALIDATION", message: "config.typeConfig.type mismatch with view type" };

  const tcErr = validateTypeConfig(input.config.typeConfig);
  if (tcErr) return { error: "VALIDATION", message: tcErr };

  const typeConfig = input.config.typeConfig;
  const config = typeConfig.type === "form" ? { ...input.config, typeConfig: closedForm(typeConfig) } : input.config;

  const row = await prisma.baseView.create({
    data: {
      workspaceId: input.workspaceId,
      sourceKind: input.source.kind,
      sourceId: input.source.id,
      name,
      type: input.type,
      config: config as unknown as object,
      privacy: "private", // Always private at creation (clarification Q4)
      createdById: input.createdById,
    },
  });
  return { data: toView(row) };
}

export async function updateView(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
  patch: {
    name?: string;
    config?: BaseViewConfig;
    privacy?: BaseViewPrivacy;
  },
): Promise<ServiceResult<BaseView>> {
  const existing = await prisma.baseView.findFirst({
    where: { id: viewId, deletedAt: null },
  });
  if (!existing) return { error: "NOT_FOUND", message: "View not found" };

  // Visibility gate — must be creator or workspace view
  if (existing.privacy === "private" && existing.createdById !== userId) {
    return { error: "NOT_FOUND", message: "View not found" };
  }

  // Only the creator can change privacy
  if (patch.privacy !== undefined && existing.createdById !== userId) {
    return { error: "FORBIDDEN", message: "Only the creator can change privacy" };
  }

  if (patch.name !== undefined) {
    const name = patch.name.trim();
    if (!name || name.length > 80)
      return { error: "VALIDATION", message: "name must be 1-80 chars" };
  }

  if (patch.config !== undefined) {
    const tcErr = validateTypeConfig(patch.config.typeConfig);
    if (tcErr) return { error: "VALIDATION", message: tcErr };

    if (existing.type === "form" && patch.config.typeConfig.type !== "form")
      return { error: "VALIDATION", message: "config.typeConfig.type mismatch with view type" };
  }

  const stored = formOf(existing.config);
  const isPublic = stored?.requiresAuth === false;
  const sent = patch.config ? formOf(patch.config) : null;
  // Closing a form is always allowed.
  const closes = isPublic && sent?.requiresAuth === true;
  if (isPublic && !closes) {
    const refusal = await publicFormRefusal(prisma, existing.sourceId, userId);
    if (refusal) return refusal;
  }

  let config = patch.config;
  if (config && sent) {
    // 062 FR-002 — going public is a deliberate act, on EVERY path. An unchanged value is no change, so a form that is
    // public already keeps saving normally.
    if (!isPublic && !sent.requiresAuth) return { error: "VALIDATION", message: "Use Publish to make this form public." };
    const form = closedForm(sent);
    if (closes) form.token = await newFormToken();
    else if (stored?.token !== undefined) form.token = stored.token;
    if (isPublic && !closes) {
      form.requiresAuth = stored.requiresAuth;
      if (stored.publishAcknowledgedAt !== undefined) form.publishAcknowledgedAt = stored.publishAcknowledgedAt;
      if (stored.publishedById !== undefined) form.publishedById = stored.publishedById;
    }
    config = { ...config, typeConfig: form };
  }

  const updated = await prisma.baseView.update({
    where: { id: viewId },
    data: {
      name: patch.name,
      config: config as unknown as object,
      privacy: patch.privacy,
    },
  });
  return { data: toView(updated) };
}

/**
 * 062 FR-002 — publish a form view.
 *
 * `acknowledged` is required and must be explicitly true. Publishing exposes an
 * address that accepts writes from anyone who has it, and the spec requires
 * that be a deliberate act rather than a default. A server that accepted the
 * absent case would make the acknowledgement decorative.
 */
export async function publishForm(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
  acknowledged: boolean,
): Promise<ServiceResult<{ token: string }>> {
  if (acknowledged !== true) {
    return {
      error: "VALIDATION",
      message: "Publishing exposes a public address that accepts submissions; acknowledgement is required",
    };
  }
  const existing = await prisma.baseView.findFirst({ where: { id: viewId, deletedAt: null } });
  if (!existing) return { error: "NOT_FOUND", message: "View not found" };
  if (existing.privacy === "private" && existing.createdById !== userId) {
    return { error: "NOT_FOUND", message: "View not found" };
  }
  if (existing.type !== "form") {
    return { error: "VALIDATION", message: "Only form views can be published" };
  }

  const config = existing.config as unknown as BaseViewConfig;
  if (config.typeConfig.type !== "form") {
    return { error: "VALIDATION", message: "View is not a form" };
  }

  const refusal = await publicFormRefusal(prisma, existing.sourceId, userId);
  if (refusal) return refusal;

  // Public already: somebody takes it over. The address stays.
  if (config.typeConfig.requiresAuth === false && config.typeConfig.token) {
    config.typeConfig.publishedById = userId;
    await prisma.baseView.update({ where: { id: viewId }, data: { config: config as unknown as object } });
    return { data: { token: config.typeConfig.token } };
  }

  // Re-validate before going live. A form whose identifier was left dangling by
  // an earlier edit would otherwise refuse every submission the moment it became
  // public — a failure only strangers would ever see.
  const tcErr = validateTypeConfig(config.typeConfig);
  if (tcErr) return { error: "VALIDATION", message: tcErr };

  // FR-008 — a declared content type must belong to THIS space, and the form
  // may only expose fields that kind of entry can carry. Checked at publish
  // time as well as on save: otherwise a content type deleted between the two
  // would make every submission fail once the form went public.
  const ctErr = await validateFormContentType(prisma, existing.sourceId, config.typeConfig);
  if (ctErr) return { error: "VALIDATION", message: ctErr };

  const token = config.typeConfig.token ?? (await newFormToken());
  config.typeConfig.token = token;
  config.typeConfig.requiresAuth = false;
  config.typeConfig.publishAcknowledgedAt = new Date().toISOString();
  config.typeConfig.publishedById = userId;

  await prisma.baseView.update({
    where: { id: viewId },
    data: { config: config as unknown as object },
  });
  return { data: { token } };
}

/**
 * FR-008 — the declared content type must belong to the form's space, and every
 * exposed field must be one that content type can carry.
 *
 * Returns an error string, or null when there is nothing to check (no content
 * type declared, or the table is not a space).
 */
async function validateFormContentType(
  prisma: PrismaClient,
  tableId: string,
  tc: { type: "form"; contentTypeId?: string; visibleFieldIds: string[] },
): Promise<string | null> {
  if (!tc.contentTypeId) return null;
  const space = await prisma.space.findFirst({
    where: { tableId, deletedAt: null },
    select: { id: true },
  });
  if (!space) return "form.contentTypeId is only meaningful on a space";

  // `spaceId` in the where clause is load-bearing — looking the content type up
  // by id alone would silently accept one belonging to a different space.
  const ct = await prisma.spaceContentType.findFirst({
    where: { id: tc.contentTypeId, spaceId: space.id },
    select: { id: true, name: true, fieldIds: true },
  });
  if (!ct) return "form.contentTypeId does not belong to this space";

  const fields = await prisma.baseField.findMany({
    where: { tableId, deletedAt: null },
    select: { id: true, name: true, isPrimary: true, isSystem: true },
  });
  // Uses the SHARED rule, not ct.fieldIds directly: space-wide fields (Status,
  // Assignee, ...) are legitimately carried by every content type, and
  // validating against the raw declared list would reject them.
  // The shared rule takes only `fieldIds` — the name is ours, for the message.
  const permitted = permittedEntryFieldIds(
    { fieldIds: (ct.fieldIds as string[]) ?? [] },
    fields as never,
  );
  if (!permitted) return null;

  const offending = tc.visibleFieldIds.filter((id) => !permitted.has(id));
  if (offending.length > 0) {
    const names = offending
      .map((id) => fields.find((f) => f.id === id)?.name ?? id)
      .join(", ");
    return `form exposes fields that "${ct.name}" entries cannot carry: ${names}`;
  }
  return null;
}

/**
 * 062 FR-013 — unpublish, and ROTATE THE TOKEN.
 *
 * Flipping `requiresAuth` alone is not enough. The token was minted once at
 * view creation and never changed, so unpublish → republish re-armed the very
 * same address — handing access back to anyone who kept the old link, which is
 * usually the reason the publisher unpublished. Worse, it did so silently: the
 * publisher believes the old link is dead.
 *
 * Rotating means republishing yields a NEW address. That is the correct
 * behaviour and the UI must say so, since a publisher expecting a reversible
 * toggle will otherwise find their shared link broken.
 */
export async function unpublishForm(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
): Promise<ServiceResult<{ ok: true; tokenRotated: true }>> {
  const existing = await prisma.baseView.findFirst({ where: { id: viewId, deletedAt: null } });
  if (!existing) return { error: "NOT_FOUND", message: "View not found" };
  if (existing.privacy === "private" && existing.createdById !== userId) {
    return { error: "NOT_FOUND", message: "View not found" };
  }
  if (existing.type !== "form") {
    return { error: "VALIDATION", message: "Only form views can be unpublished" };
  }

  const config = existing.config as unknown as BaseViewConfig;
  if (config.typeConfig.type !== "form") {
    return { error: "VALIDATION", message: "View is not a form" };
  }

  config.typeConfig = { ...closedForm(config.typeConfig), token: await newFormToken() };

  await prisma.baseView.update({
    where: { id: viewId },
    data: { config: config as unknown as object },
  });
  return { data: { ok: true, tokenRotated: true } };
}

/**
 * 062 FR-012 — every live public form in a workspace, in one place.
 *
 * This is not a convenience. The security model is "possession of the link is
 * the only credential", which is acceptable only because someone can see and
 * revoke every live form. Without this, revocation depends on remembering which
 * forms exist.
 */
export async function listPublishedForms(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<
  ServiceResult<
    Array<{
      viewId: string;
      viewName: string;
      spaceId: string | null;
      spaceName: string | null;
      publishedAt: string | null;
      submissionCount: number;
      token: string;
      /** Why it takes no answers at the moment (spec 088). */
      stopped: Stopped | null;
    }>
  >
> {
  const rows = await prisma.baseView.findMany({
    where: { workspaceId, type: "form", deletedAt: null },
  });

  const live = rows.filter((r) => {
    const tc = (r.config as { typeConfig?: { requiresAuth?: boolean; token?: string } } | null)
      ?.typeConfig;
    return tc?.requiresAuth === false && !!tc.token;
  });
  if (live.length === 0) return { data: [] };

  const tableIds = [...new Set(live.map((r) => r.sourceId))];
  const spaces = await prisma.space.findMany({
    where: { tableId: { in: tableIds }, deletedAt: null },
    select: { id: true, name: true, tableId: true },
  });
  const spaceByTable = new Map(spaces.map((s) => [s.tableId, s]));

  // Submissions are counted per FORM, not per space: a space with two forms
  // must not report the same total twice.
  const counts = await prisma.baseRecord.groupBy({
    by: ["sourceEntityId"],
    where: {
      sourceType: "form_view",
      sourceEntityId: { in: live.map((r) => r.id) },
      deletedAt: null,
    },
    _count: { _all: true },
  });
  const countByView = new Map(counts.map((c) => [c.sourceEntityId, c._count._all]));

  const makers = new Map(
    live.map((r) => [r.id, { tableId: r.sourceId, makerId: makerOfForm(r, formOf(r.config) ?? {}) }]),
  );
  const stopped = await stoppedMakers(prisma, [...makers.values()]);

  return {
    data: live.map((r) => {
      const tc = (r.config as { typeConfig: { token: string; publishAcknowledgedAt?: string } })
        .typeConfig;
      const maker = makers.get(r.id);
      const space = spaceByTable.get(r.sourceId);
      return {
        viewId: r.id,
        viewName: r.name,
        spaceId: space?.id ?? null,
        spaceName: space?.name ?? null,
        publishedAt: tc.publishAcknowledgedAt ?? null,
        submissionCount: countByView.get(r.id) ?? 0,
        token: tc.token,
        stopped: (maker && stopped.get(maker)) ?? null,
      };
    }),
  };
}

export async function duplicateView(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
): Promise<ServiceResult<BaseView>> {
  const existing = await prisma.baseView.findFirst({
    where: {
      id: viewId,
      deletedAt: null,
      OR: [{ privacy: "workspace" }, { createdById: userId }],
    },
  });
  if (!existing) return { error: "NOT_FOUND", message: "View not found" };

  const form = formOf(existing.config);
  const config = form ? { ...(existing.config as object), typeConfig: closedForm(form) } : existing.config;

  const copy = await prisma.baseView.create({
    data: {
      workspaceId: existing.workspaceId,
      sourceKind: existing.sourceKind,
      sourceId: existing.sourceId,
      name: `${existing.name} (copy)`,
      type: existing.type,
      config: config as unknown as object,
      privacy: "private",
      createdById: userId,
    },
  });
  return { data: toView(copy) };
}

export async function deleteView(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
): Promise<ServiceResult<{ viewId: string; workspaceId: string; privacy: string; createdById: string }>> {
  const existing = await prisma.baseView.findFirst({
    where: { id: viewId, deletedAt: null },
  });
  if (!existing) return { error: "NOT_FOUND", message: "View not found" };

  if (existing.createdById !== userId && !(await isAdministrator(prisma, { workspaceId: existing.workspaceId, userId }))) {
    return { error: "FORBIDDEN", message: "Only the creator, an owner or an admin can delete this view" };
  }

  await prisma.baseView.update({
    where: { id: viewId },
    data: { deletedAt: new Date() },
  });
  return {
    data: {
      viewId,
      workspaceId: existing.workspaceId,
      privacy: existing.privacy,
      createdById: existing.createdById,
    },
  };
}

export async function restoreView(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
): Promise<ServiceResult<BaseView>> {
  const row = await prisma.baseView.findUnique({ where: { id: viewId } });
  if (!row || !row.deletedAt) return { error: "NOT_FOUND", message: "View not found" };
  if (row.createdById !== userId) return { error: "FORBIDDEN", message: "Only the creator can restore" };
  const cutoff = new Date(Date.now() - 30 * 86400_000);
  if (row.deletedAt < cutoff) return { error: "EXPIRED", message: "Recovery window expired" };
  if (formOf(row.config)?.requiresAuth === false) {
    const refusal = await publicFormRefusal(prisma, row.sourceId, userId);
    if (refusal) return refusal;
  }
  const updated = await prisma.baseView.update({
    where: { id: viewId },
    data: { deletedAt: null },
  });
  return { data: toView(updated) };
}

// 058 — extra typeConfig validation for new variants. Accepts pre-058 shapes
// unchanged; rejects malformed new shapes early so the database never holds
// a typeConfig the renderer cannot consume.
function validateTypeConfig(tc: ViewTypeConfig): string | null {
  if (tc.type === "form") {
    if (!Array.isArray(tc.visibleFieldIds) || tc.visibleFieldIds.length === 0) {
      return "form.visibleFieldIds must be a non-empty array";
    }
    if (typeof tc.requiresAuth !== "boolean") {
      return "form.requiresAuth must be a boolean";
    }
    // 062 FR-017 — the identifier must be a field the form actually exposes.
    //
    // Checked when the config is SAVED rather than when a stranger submits. An
    // identifier the form does not expose means every submission omits it, so
    // the form refuses everything — a break that only the public would ever
    // encounter, and that the publisher has no way to see. Validating here turns
    // it into an ordinary editing error.
    if (tc.identifierFieldId !== undefined) {
      if (typeof tc.identifierFieldId !== "string" || !tc.identifierFieldId) {
        return "form.identifierFieldId must be a non-empty string";
      }
      if (!tc.visibleFieldIds.includes(tc.identifierFieldId)) {
        return "form.identifierFieldId must be one of form.visibleFieldIds";
      }
    }
    if (tc.contentTypeId !== undefined && typeof tc.contentTypeId !== "string") {
      return "form.contentTypeId must be a string";
    }
    if (tc.repeatPolicy !== undefined) {
      if (!["allow", "reject", "update"].includes(tc.repeatPolicy)) {
        return "form.repeatPolicy must be allow | reject | update";
      }
      // Once-only is undecidable with nothing to deduplicate on — accepting the
      // combination would silently behave as "allow" and mislead the publisher
      // into thinking duplicates were being prevented.
      if (tc.repeatPolicy !== "allow" && !tc.identifierFieldId) {
        return "form.repeatPolicy requires form.identifierFieldId";
      }
    }
  }
  if (tc.type === "table") {
    if (tc.rowColor && typeof tc.rowColor.fieldId !== "string") {
      return "table.rowColor.fieldId must be a string";
    }
    if (tc.groupByDateBucket && !["day", "week", "month"].includes(tc.groupByDateBucket)) {
      return "table.groupByDateBucket must be day | week | month";
    }
  }
  if (tc.type === "calendar") {
    if (tc.endDateFieldId !== undefined && typeof tc.endDateFieldId !== "string") {
      return "calendar.endDateFieldId must be a string";
    }
    if (tc.colorFieldId !== undefined && typeof tc.colorFieldId !== "string") {
      return "calendar.colorFieldId must be a string";
    }
    if (tc.endDateFieldId === tc.dateFieldId) {
      return "calendar.endDateFieldId must differ from dateFieldId";
    }
  }
  return null;
}
