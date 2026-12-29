// 058 US 13 — public read-only share-link service for BaseView.
// Token is treated as a public identifier (Decision 12). Mint refuses views
// whose filter contains user-relative sentinels (Decision 13).
import { randomBytes } from "crypto";
import type { PrismaClient } from "@prisma/client";
import { columnsOfView, optionLabel, rowsOfView, type BaseField, type BaseViewConfig, type BaseViewShareDTO, type FilterLeaf } from "@axon/shared-types";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";
import type { ServiceResult } from "../../lib/service-result.js";
import { isAdministrator } from "../administrators.js";
import { fieldFromDb } from "./field-types.js";

const USER_RELATIVE_SENTINELS = new Set(["$me", "@current_user"]);

function token32(): string {
  return randomBytes(32).toString("base64url");
}

function obfuscate(token: string): string {
  if (token.length < 12) return token;
  return `${token.slice(0, 6)}…${token.slice(-4)}`;
}

function toDTO(row: {
  id: string; viewId: string; token: string; isEnabled: boolean;
  expiresAt: Date | null; revokedAt: Date | null; createdById: string; createdAt: Date;
}, options: { includeFullToken?: boolean } = {}): BaseViewShareDTO {
  return {
    id: row.id,
    viewId: row.viewId,
    ...(options.includeFullToken ? { token: row.token } : {}),
    tokenPreview: obfuscate(row.token),
    isEnabled: row.isEnabled,
    expiresAt: row.expiresAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
    createdById: row.createdById,
    createdAt: row.createdAt.toISOString(),
  };
}

/** Walk the FilterTree and reject if any leaf's value is a known user-relative sentinel. */
export function containsUserRelativeFilter(config: BaseViewConfig | null): FilterLeaf | null {
  if (!config?.filter?.children) return null;
  for (const leaf of config.filter.children) {
    const v = leaf.value;
    if (typeof v === "string" && USER_RELATIVE_SENTINELS.has(v)) return leaf;
    if (Array.isArray(v) && v.some((x) => typeof x === "string" && USER_RELATIVE_SENTINELS.has(x))) {
      return leaf;
    }
  }
  return null;
}

/** A view that this person may share with the public: administrators only. */
async function shareableView(prisma: PrismaClient, viewId: string, userId: string): Promise<ServiceResult<{ config: unknown }>> {
  const view = await prisma.baseView.findFirst({ where: { id: viewId, deletedAt: null }, select: { workspaceId: true, config: true } });
  if (!view || !(await isActiveWorkspaceMember(prisma, view.workspaceId, userId))) return { error: "NOT_FOUND", message: "View not found" };
  if (!(await isAdministrator(prisma, { workspaceId: view.workspaceId, userId }))) {
    return { error: "FORBIDDEN", message: "Only an owner or an admin can share a view" };
  }
  return { data: { config: view.config } };
}

export async function mintShare(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
  expiresAt: string | undefined,
  acknowledged: boolean,
): Promise<ServiceResult<BaseViewShareDTO>> {
  const view = await shareableView(prisma, viewId, userId);
  if ("error" in view) return view;
  if (!acknowledged) {
    return { error: "ACKNOWLEDGEMENT_REQUIRED", message: "Acknowledgement is required to mint a public share." };
  }

  const offending = containsUserRelativeFilter(view.data.config as BaseViewConfig);
  if (offending) {
    return {
      error: "UNSAFE_FILTER",
      message: `Cannot share a view whose filter uses a user-relative value (fieldId=${offending.fieldId}). Replace it with a static value or remove the filter, then retry.`,
    };
  }

  const existing = await prisma.baseViewShare.findUnique({ where: { viewId } });
  if (existing && existing.isEnabled && !existing.revokedAt) {
    return { error: "CONFLICT", message: "View is already shared. Revoke first to mint a new token." };
  }

  // If a previous share row exists (revoked), recreate to get a new token.
  if (existing) {
    await prisma.baseViewShare.delete({ where: { id: existing.id } });
  }

  const expiresAtDate = expiresAt ? new Date(expiresAt) : null;
  if (expiresAtDate && Number.isNaN(expiresAtDate.getTime())) {
    return { error: "VALIDATION", message: "expiresAt is not a valid date" };
  }

  const row = await prisma.baseViewShare.create({
    data: {
      viewId,
      token: token32(),
      isEnabled: true,
      expiresAt: expiresAtDate,
      createdById: userId,
    },
  });
  return { data: toDTO(row, { includeFullToken: true }) };
}

export async function revokeShare(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
): Promise<ServiceResult<{ revoked: true }>> {
  const view = await shareableView(prisma, viewId, userId);
  if ("error" in view) return view;
  const existing = await prisma.baseViewShare.findUnique({ where: { viewId } });
  if (!existing) return { data: { revoked: true } }; // idempotent
  await prisma.baseViewShare.update({
    where: { id: existing.id },
    data: { isEnabled: false, revokedAt: new Date() },
  });
  return { data: { revoked: true } };
}

export async function getShareForView(
  prisma: PrismaClient,
  viewId: string,
  userId: string,
): Promise<ServiceResult<BaseViewShareDTO | null>> {
  const view = await shareableView(prisma, viewId, userId);
  if ("error" in view) return view;
  const row = await prisma.baseViewShare.findUnique({ where: { viewId } });
  return { data: row ? toDTO(row) : null };
}

/** Text for the ids in a person or relation column, so that a visitor reads names. */
async function namesOfIds(prisma: PrismaClient, columns: BaseField[], rows: { values: Record<string, unknown> }[]): Promise<Map<string, string>> {
  const idsOf = (field: BaseField) =>
    rows.flatMap(({ values }) => [values[field.id]].flat().flatMap((v) => (typeof v === "string" ? v : isPerson(v) ? v.userId : [])));
  const names = new Map<string, string>();

  const people = columns.filter((f) => f.type === "user").flatMap(idsOf);
  if (people.length > 0) {
    for (const u of await prisma.user.findMany({ where: { id: { in: [...new Set(people)] } }, select: { id: true, name: true } })) {
      names.set(u.id, u.name ?? "");
    }
  }
  const linked = columns.filter((f) => f.type === "relation").flatMap(idsOf);
  if (linked.length > 0) {
    const records = await prisma.baseRecord.findMany({
      where: { id: { in: [...new Set(linked)] }, deletedAt: null },
      select: { id: true, values: true, table: { select: { primaryFieldId: true } } },
    });
    for (const r of records) {
      const text = r.table.primaryFieldId ? (r.values as Record<string, unknown> | null)?.[r.table.primaryFieldId] : null;
      names.set(r.id, text === null || text === undefined ? "" : String(text));
    }
  }
  return names;
}

function isPerson(v: unknown): v is { userId: string } {
  return v !== null && typeof v === "object" && "userId" in v && typeof v.userId === "string";
}

/**
 * What a visitor with the link receives: the rows the view shows and, of each row, the
 * columns the view shows. The filter's conditions and the hidden columns stay here.
 */
export async function resolveByToken(
  prisma: PrismaClient,
  token: string,
): Promise<{
  shareId: string;
  view: { id: string; name: string; type: string };
  fields: BaseField[];
  records: { id: string; values: Record<string, unknown> }[];
} | null> {
  const share = await prisma.baseViewShare.findFirst({
    where: { token, isEnabled: true, revokedAt: null },
  });
  if (!share) return null;
  if (share.expiresAt && share.expiresAt.getTime() < Date.now()) return null;

  const view = await prisma.baseView.findFirst({ where: { id: share.viewId, deletedAt: null } });
  // Tables of the system (tasks, projects) are not shown in public.
  if (!view || view.sourceKind !== "custom") return null;
  const table = await prisma.baseTable.findFirst({
    where: { id: view.sourceId, deletedAt: null },
    include: { fields: { where: { deletedAt: null }, orderBy: { position: "asc" } } },
  });
  if (!table) return null;

  const stored = await prisma.baseRecord.findMany({
    where: { tableId: table.id, deletedAt: null },
    select: { id: true, values: true },
    take: 5_000,
    orderBy: { createdAt: "desc" },
  });

  const config = view.config as BaseViewConfig;
  const fields = table.fields.map(fieldFromDb);
  const columns = columnsOfView(config, fields);
  const rows = rowsOfView(config, stored.map((r) => ({ id: r.id, values: (r.values ?? {}) as Record<string, unknown> })), fields);
  const names = await namesOfIds(prisma, columns, rows);

  const shown = (field: BaseField, v: unknown): unknown => {
    if (v === null || v === undefined) return null;
    if (field.type === "select") return optionLabel(field, v);
    if (field.type === "multi_select") return [v].flat().map((id) => optionLabel(field, id));
    if (field.type === "user" || field.type === "relation") {
      return [v].flat().flatMap((x) => names.get(isPerson(x) ? x.userId : String(x)) || []);
    }
    return v;
  };

  return {
    shareId: share.id,
    view: { id: view.id, name: view.name, type: view.type },
    // A formula's text can name hidden columns.
    fields: columns.map((f) => (f.config.type === "formula" ? { ...f, config: { type: "formula", expression: "" } } : f)),
    records: rows.map((r) => ({ id: r.id, values: Object.fromEntries(columns.map((f) => [f.id, shown(f, r.values[f.id])])) })),
  };
}
