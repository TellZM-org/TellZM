import type { PrismaClient } from "@prisma/client";
import type { DetailedResult, ServiceResult } from "../../lib/service-result.js";
import { GUEST_REFUSED, mayChangeWorkspace } from "../../lib/workspace-guard.js";
import { assertCanCreate } from "../../edition/entitlements.js";
import type { SpaceDTO, SpaceTemplateDTO, CreateSpaceInput } from "@axon/shared-types";
import type { FieldTypeConfig } from "@axon/shared-types";
import { isDefaultSpaceField, resolveSpaceBehaviour } from "@axon/shared-types";
import type { SpaceBehaviourConfigInput } from "@axon/shared-types";
import { fieldFromDb } from "../base/field-types.js";

/**
 * Every content type implicitly carries the space-wide fields — the primary
 * field, system fields, attachments, Category / Tags, and the status /
 * priority / assignee chips. Writing them into the stored `fieldIds` rather
 * than only inferring them at read time keeps `get_space` (and therefore the
 * MCP tools and the content-type editor) an honest description of what an
 * entry of this type may carry.
 *
 * Order is preserved: explicitly declared fields stay in the order the caller
 * gave them, and the implicit ones are appended in table position order.
 */
function withDefaultSpaceFields(
  declaredFieldIds: string[],
  tableFields: Array<{ id: string; name: string; type: string; config: unknown; position: number; isPrimary: boolean; isSystem?: boolean; deletedAt?: Date | null }>,
): string[] {
  const ids = new Set(declaredFieldIds);
  const ordered = [...tableFields].sort((a, b) => a.position - b.position);
  for (const row of ordered) {
    if (ids.has(row.id)) continue;
    if (isDefaultSpaceField(fieldFromDb(row as never))) {
      declaredFieldIds.push(row.id);
      ids.add(row.id);
    }
  }
  return declaredFieldIds;
}

/**
 * Templates name their board grouping with a placeholder — "__status__",
 * "__priority__" — because a template is authored before its fields exist and
 * so cannot know their ids.
 *
 * Nothing resolved these before. The value never reached the column at all
 * (createSpace dropped it), and had it done so it would have stored the token
 * verbatim, leaving boardGroupByFieldId matching no field. Either way the
 * board renders "Board view not configured" on a space whose template
 * explicitly asked for a board.
 *
 * Resolution is by field NAME, matching how `contentTypes[].fieldNames`
 * already refers to fields in the same template — no new indirection.
 */
export function resolveBoardGroupByToken(
  token: string | undefined | null,
  fieldsByName: Map<string, string>,
): string | null {
  if (!token) return null;
  const match = /^__(.+)__$/.exec(token);
  // A template may name a field directly; pass any non-token through.
  if (!match) return token;
  const name = match[1]!;
  // Template field names are title-case ("Status", "Priority").
  const titled = name.charAt(0).toUpperCase() + name.slice(1);
  return fieldsByName.get(titled) ?? null;
}

function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 100);
}

/**
 * For every select/multi_select field whose `config.sourceTableId` is set,
 * replace `config.options` with options derived from records of that source
 * table (using `config.sourceLabelFieldId` as the label). Option ids are
 * source record ids so values stored on entries are stable across reads
 * even if the source label changes. Batches one query per source table.
 */
async function resolveLinkedFieldOptions<T extends { id: string; type: string; config: unknown }>(
  prisma: PrismaClient,
  fields: T[],
  ownerTableId?: string,
): Promise<T[]> {
  type Cfg = {
    options?: Array<{ id: string; label: string; color: string }>;
    sourceTableId?: string;
    sourceLabelFieldId?: string;
    optionsMode?: "inline" | "linked";
  };
  const linked: Array<{ field: T; sourceTableId: string; sourceLabelFieldId?: string }> = [];
  for (const f of fields) {
    if (f.type !== "select" && f.type !== "multi_select") continue;
    const cfg = (f.config ?? {}) as Cfg;
    // Effective mode: explicit when set, else inferred from presence of a
    // source table (back-compat with fields saved before optionsMode existed).
    const mode = cfg.optionsMode ?? (cfg.sourceTableId ? "linked" : "inline");
    if (mode === "linked" && cfg.sourceTableId) {
      linked.push({ field: f, sourceTableId: cfg.sourceTableId, sourceLabelFieldId: cfg.sourceLabelFieldId });
    }
  }
  const tableIds = Array.from(new Set(linked.map((l) => l.sourceTableId)));
  const [records, sourceTables] = await Promise.all([
    prisma.baseRecord.findMany({
      where: { tableId: { in: tableIds }, deletedAt: null },
      orderBy: { createdAt: "asc" },
      take: 5000,
      select: { id: true, tableId: true, values: true },
    }),
    prisma.baseTable.findMany({
      where: { id: { in: tableIds } },
      select: { id: true, primaryFieldId: true },
    }),
  ]);
  const primaryByTable = new Map(sourceTables.map((t) => [t.id, t.primaryFieldId]));
  const recordsByTable = new Map<string, typeof records>();
  for (const r of records) {
    if (!recordsByTable.has(r.tableId)) recordsByTable.set(r.tableId, []);
    recordsByTable.get(r.tableId)!.push(r);
  }

  const palette = ["#7C6FF7", "#F87171", "#34D399", "#FBBF24", "#60A5FA", "#FB923C", "#A78BFA", "#F472B6", "#2DD4BF", "#818CF8", "#888884"];

  // Pre-load owner records once. Used for both (a) read-time backfill of
  // cached labels for legacy entries and (b) filtering orphan options to
  // only those actually referenced by an entry — so unused cached ids
  // (e.g. left over from a previous inline list) don't pollute the picker.
  const usedIdsByField = new Map<string, Set<string>>();
  let ownerRecords: Array<{ values: unknown }> = [];
  if (ownerTableId) {
    ownerRecords = await prisma.baseRecord.findMany({
      where: { tableId: ownerTableId, deletedAt: null },
      select: { values: true },
    });
    for (const f of fields) {
      if (f.type !== "select" && f.type !== "multi_select") continue;
      const used = new Set<string>();
      for (const r of ownerRecords) {
        const v = (r.values as Record<string, unknown> | null)?.[f.id];
        if (typeof v === "string" && v.length > 0) used.add(v);
        else if (Array.isArray(v)) for (const x of v) if (typeof x === "string" && x.length > 0) used.add(x);
      }
      usedIdsByField.set(f.id, used);
    }
    // Backfill cached labels for entries referencing ids that aren't yet
    // captured (entries that pre-date the snapshot mechanism).
    for (const link of linked) {
      const cfg = (link.field.config ?? {}) as Cfg & { cachedLabels?: Record<string, string> };
      const cached = cfg.cachedLabels ?? {};
      const used = usedIdsByField.get(link.field.id) ?? new Set();
      const missing: string[] = [];
      for (const id of used) if (!cached[id]) missing.push(id);
      if (missing.length === 0) continue;
      const labelFieldId = link.sourceLabelFieldId ?? primaryByTable.get(link.sourceTableId) ?? null;
      if (!labelFieldId) continue;
      const sourceRows = (recordsByTable.get(link.sourceTableId) ?? []).filter((r) => missing.includes(r.id));
      const additions: Record<string, string> = {};
      for (const r of sourceRows) {
        const lbl = (r.values as Record<string, unknown>)?.[labelFieldId];
        if (typeof lbl === "string" && lbl.length > 0) additions[r.id] = lbl;
      }
      if (Object.keys(additions).length === 0) continue;
      const next = { ...cached, ...additions };
      (link.field as { config: unknown }).config = { ...cfg, cachedLabels: next };
      await prisma.baseField.update({
        where: { id: link.field.id },
        data: { config: { ...cfg, cachedLabels: next } as object },
      });
    }
  }

  return fields.map((f) => {
    if (f.type !== "select" && f.type !== "multi_select") return f;
    const cfg = (f.config ?? {}) as Cfg & Record<string, unknown> & {
      options?: Array<{ id: string; label: string; color: string }>;
      cachedLabels?: Record<string, string>;
    };
    const cached = cfg.cachedLabels ?? {};
    const linkInfo = linked.find((l) => l.field.id === f.id);

    let activeOptions: Array<{ id: string; label: string; color: string }>;
    let extras: Record<string, unknown> = {};

    if (linkInfo) {
      // Linked mode — resolve from source, overlay cached, expose inline list
      // for the dialog under inlineOptions.
      const storedInline = cfg.options ?? [];
      const labelFieldId = linkInfo.sourceLabelFieldId ?? primaryByTable.get(linkInfo.sourceTableId) ?? null;
      const rows = recordsByTable.get(linkInfo.sourceTableId) ?? [];
      activeOptions = rows.map((r, idx) => {
        const values = (r.values ?? {}) as Record<string, unknown>;
        const raw = labelFieldId ? values[labelFieldId] : null;
        const sourceLabel = typeof raw === "string" && raw.length > 0 ? raw : `Record ${r.id.slice(-6)}`;
        const label = cached[r.id] ?? sourceLabel;
        return { id: r.id, label, color: palette[idx % palette.length]! };
      });
      extras = { inlineOptions: storedInline, optionsMode: "linked" };
    } else {
      // Inline mode — stored options are returned as-is so the user's inline
      // list stays "pure" (no labels copied in from a previously-linked
      // table). Cached labels are kept on the field but only used to surface
      // orphan ids referenced by old entries (below).
      activeOptions = [...(cfg.options ?? [])];
      // Expose the same raw list under inlineOptions so the field-edit dialog
      // can read it consistently across both modes.
      extras = { inlineOptions: cfg.options ?? [] };
    }

    // We deliberately do NOT add orphan options into cfg.options anymore —
    // the picker should only ever offer active choices. Entry values that
    // reference an orphan id still get their original label thanks to
    // cfg.cachedLabels, which the FE consults as a fallback when rendering
    // the currently-selected value.
    if (!linkInfo && Object.keys(cached).length === 0) {
      return f; // Pure-inline field with nothing to enrich — pass through.
    }

    return {
      ...f,
      config: {
        ...cfg,
        options: activeOptions,
        ...extras,
      },
    } as T;
  });
}

function spaceFromDb(row: {
  id: string;
  workspaceId: string;
  tableId: string;
  name: string;
  slug: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  categories: unknown;
  config: unknown;
  defaultView: string;
  boardGroupByFieldId: string | null;
  createdAt: Date;
  deletedAt: Date | null;
}, entryCount: number): SpaceDTO {
  return {
    id: row.id,
    workspaceId: row.workspaceId,
    tableId: row.tableId,
    name: row.name,
    slug: row.slug,
    description: row.description,
    icon: row.icon,
    color: row.color,
    categories: (row.categories ?? []) as SpaceDTO["categories"],
    behaviour: resolveSpaceBehaviour(row.config),
    contentTypes: [],
    defaultView: row.defaultView,
    boardGroupByFieldId: row.boardGroupByFieldId,
    entryCount,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function createSpace(
  prisma: PrismaClient,
  input: {
    workspaceId: string;
    name: string;
    slug?: string;
    icon?: string | null;
    color?: string | null;
    description?: string | null;
    templateId?: string;
    createdById: string;
    categories?: Array<{ id: string; name: string; color?: string }>;
  },
): Promise<DetailedResult<SpaceDTO & { fields: unknown[] }>> {
  const name = input.name.trim();
  if (!name || name.length > 100)
    return { error: "VALIDATION", message: "name must be 1-100 chars" };

  const slug = input.slug ?? slugify(name);
  if (!slug) return { error: "VALIDATION", message: "Could not generate slug from name" };

  if (!(await mayChangeWorkspace(prisma, input.workspaceId, input.createdById))) return GUEST_REFUSED;

  const gate = await assertCanCreate(prisma, { workspaceId: input.workspaceId }, "space", {
    actorUserId: input.createdById,
  });
  if (!gate.ok) return gate.error;

  // Check slug uniqueness
  const existing = await prisma.space.findFirst({
    where: { workspaceId: input.workspaceId, slug, deletedAt: null },
  });
  if (existing) return { error: "NAME_CONFLICT", message: "A space with this slug already exists" };

  // If templateId provided, load template config
  type TemplateField = { name: string; type: string; config: unknown; position: number; isPrimary: boolean };
  type TemplateContentType = { name: string; icon?: string; color?: string; fieldNames: string[] };
  let templateFields: TemplateField[] | null = null;
  let templateContentTypes: TemplateContentType[] | null = null;
  let templateCategories: Array<{ id: string; name: string; color?: string }> | null = null;
  // Read alongside the rest of the template config. These two were previously
  // parsed nowhere and so never reached the Space row.
  let templateDefaultView: string | null = null;
  let templateBoardGroupBy: string | null = null;
  if (input.templateId) {
    // A template is usable if it is a built-in or this workspace's own. Loaded by
    // id alone, another workspace's private template (its field layout, content
    // types, categories) could be copied just by knowing its id.
    const tpl = await prisma.spaceTemplate.findFirst({
      where: { id: input.templateId, OR: [{ workspaceId: input.workspaceId }, { isSystem: true }] },
    });
    if (!tpl) return { error: "NOT_FOUND", message: "Template not found" };
    const cfg = tpl.config as {
      fields?: TemplateField[];
      contentTypes?: TemplateContentType[];
      categories?: Array<{ id: string; name: string; color?: string }>;
      defaultView?: string;
      boardGroupByFieldId?: string;
    };
    templateFields = cfg.fields ?? null;
    templateContentTypes = cfg.contentTypes ?? null;
    templateCategories = cfg.categories ?? null;
    templateDefaultView = cfg.defaultView ?? null;
    templateBoardGroupBy = cfg.boardGroupByFieldId ?? null;
  }

  const result = await prisma.$transaction(async (tx) => {
    // Create the BaseTable
    const table = await tx.baseTable.create({
      data: {
        workspaceId: input.workspaceId,
        name: `__space_${slug}`,
        createdById: input.createdById,
      },
    });

    // Create fields
    if (templateFields && templateFields.length > 0) {
      // Clone fields from template
      let primaryFieldId: string | null = null;
      for (let i = 0; i < templateFields.length; i++) {
        const f = templateFields[i]!;
        const field = await tx.baseField.create({
          data: {
            tableId: table.id,
            name: f.name,
            type: f.type,
            config: f.config as object,
            position: f.position ?? i,
            isPrimary: f.isPrimary ?? (i === 0),
          },
        });
        if (f.isPrimary || i === 0) primaryFieldId = field.id;
      }
      if (primaryFieldId) {
        await tx.baseTable.update({ where: { id: table.id }, data: { primaryFieldId } });
      }
    } else {
      // Default fields: Name (text, primary) + Description (rich_text)
      const nameConfig: FieldTypeConfig = { type: "text" };
      const primaryField = await tx.baseField.create({
        data: {
          tableId: table.id,
          name: "Name",
          type: "text",
          config: nameConfig as unknown as object,
          position: 0,
          isPrimary: true,
        },
      });
      const descConfig: FieldTypeConfig = { type: "rich_text" };
      await tx.baseField.create({
        data: {
          tableId: table.id,
          name: "Description",
          type: "rich_text",
          config: descConfig as unknown as object,
          position: 1,
          isPrimary: false,
        },
      });
      await tx.baseTable.update({ where: { id: table.id }, data: { primaryFieldId: primaryField.id } });
    }

    // Create default view
    const fields = await tx.baseField.findMany({
      where: { tableId: table.id, deletedAt: null },
      orderBy: { position: "asc" },
    });
    // Hoisted: both the board-grouping token and the content-type loop below
    // resolve template references by field name against this map.
    const fieldsByName = new Map(fields.map((f) => [f.name, f.id]));
    await tx.baseView.create({
      data: {
        workspaceId: input.workspaceId,
        sourceKind: "custom",
        sourceId: table.id,
        name: "All entries",
        type: "table",
        privacy: "workspace",
        createdById: input.createdById,
        config: {
          filter: { op: "and", children: [] },
          sort: [{ fieldId: "__createdAt", direction: "desc" }],
          groupBy: null,
          visibleFieldIds: fields.map((f) => f.id),
          typeConfig: { type: "table" },
        } as unknown as object,
      },
    });

    // Create Space row
    const space = await tx.space.create({
      data: {
        workspaceId: input.workspaceId,
        tableId: table.id,
        name,
        slug,
        description: input.description ?? null,
        icon: input.icon ?? null,
        color: input.color ?? null,
        categories: (templateCategories ?? input.categories ?? []) as unknown as object,
        // Previously dropped: the template declared these and createSpace never
        // passed them, so every templated space took the schema defaults.
        defaultView: templateDefaultView ?? "list",
        boardGroupByFieldId: resolveBoardGroupByToken(templateBoardGroupBy, fieldsByName),
        createdById: input.createdById,
      },
    });

    // Auto-add creator as a manager so the space has at least one member
    // and the creator always retains management rights.
    await tx.spaceRole.create({
      data: {
        spaceId: space.id,
        subjectType: "user",
        subjectId: input.createdById,
        role: "manager",
      },
    });

    // Create content types from template
    if (templateContentTypes && templateContentTypes.length > 0) {
      for (let i = 0; i < templateContentTypes.length; i++) {
        const ct = templateContentTypes[i]!;
        const fieldIds = withDefaultSpaceFields(
          ct.fieldNames
            .map((n) => fieldsByName.get(n))
            .filter((id): id is string => !!id),
          fields,
        );
        await tx.spaceContentType.create({
          data: {
            spaceId: space.id,
            name: ct.name,
            icon: ct.icon ?? null,
            color: ct.color ?? null,
            fieldIds: fieldIds,
            sortOrder: i,
          },
        });
      }
    }

    return { space, fields };
  });

  // If a template defined a Category select field with hardcoded options
  // (e.g. "Product / Growth / Process" on the Idea template), reconcile
  // those options to the space's canonical category list so all surfaces
  // share one source of truth.
  const initialCategories = (result.space.categories ?? []) as Array<{ id: string; name: string; color?: string }>;
  if (initialCategories.length > 0) {
    await syncCategoryFieldOptions(prisma, result.space.tableId, initialCategories);
  }

  const resolvedFields = await resolveLinkedFieldOptions(prisma, result.fields, result.space.tableId);

  return {
    data: {
      ...spaceFromDb(result.space, 0),
      fields: resolvedFields,
    },
  };
}

export async function getSpace(
  prisma: PrismaClient,
  spaceId: string,
): Promise<ServiceResult<SpaceDTO & { fields: unknown[]; tags: unknown[] }>> {
  const space = await prisma.space.findFirst({
    where: { id: spaceId, deletedAt: null },
    include: {
      table: { include: { fields: { where: { deletedAt: null }, orderBy: { position: "asc" } } } },
      tags: true,
      contentTypes: { orderBy: { sortOrder: "asc" } },
    },
  });
  if (!space) return { error: "NOT_FOUND", message: "Space not found" };

  const entryCount = await prisma.baseRecord.count({
    where: { tableId: space.tableId, deletedAt: null },
  });

  const resolvedFields = await resolveLinkedFieldOptions(prisma, space.table.fields, space.tableId);

  return {
    data: {
      ...spaceFromDb(space, entryCount),
      fields: resolvedFields,
      tags: space.tags,
      contentTypes: space.contentTypes.map((ct) => ({
        id: ct.id,
        spaceId: ct.spaceId,
        name: ct.name,
        icon: ct.icon,
        color: ct.color,
        fieldIds: (ct.fieldIds as string[]) ?? [],
        fieldOverrides:
          (ct.fieldOverrides as SpaceDTO["contentTypes"][number]["fieldOverrides"]) ?? {},
        sortOrder: ct.sortOrder,
      })),
    },
  };
}

export async function updateSpace(
  prisma: PrismaClient,
  spaceId: string,
  patch: {
    name?: string;
    icon?: string | null;
    color?: string | null;
    description?: string | null;
    categories?: Array<{ id: string; name: string; color?: string }>;
    defaultView?: string;
    boardGroupByFieldId?: string | null;
    config?: SpaceBehaviourConfigInput;
  },
): Promise<ServiceResult<SpaceDTO>> {
  const existing = await prisma.space.findFirst({
    where: { id: spaceId, deletedAt: null },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Space not found" };

  const updated = await prisma.space.update({
    where: { id: spaceId },
    data: {
      ...(patch.name !== undefined ? { name: patch.name.trim() } : {}),
      ...(patch.icon !== undefined ? { icon: patch.icon } : {}),
      ...(patch.color !== undefined ? { color: patch.color } : {}),
      ...(patch.description !== undefined ? { description: patch.description } : {}),
      ...(patch.categories !== undefined ? { categories: patch.categories as unknown as object } : {}),
      ...(patch.defaultView !== undefined ? { defaultView: patch.defaultView } : {}),
      ...(patch.boardGroupByFieldId !== undefined ? { boardGroupByFieldId: patch.boardGroupByFieldId } : {}),
      ...(patch.config !== undefined ? { config: patch.config as object } : {}),
    },
  });

  // Keep the per-space "Category" select field's options in sync with
  // space.categories so the cell-editor dropdown, board grouping, and
  // sidebar filter all share one source of truth.
  if (patch.categories !== undefined) {
    await syncCategoryFieldOptions(prisma, updated.tableId, patch.categories);
  }

  const entryCount = await prisma.baseRecord.count({
    where: { tableId: updated.tableId, deletedAt: null },
  });

  return { data: spaceFromDb(updated, entryCount) };
}

/**
 * Mirror `space.categories` onto every select/multi_select field on the
 * space's table whose name matches "category". Adds missing options
 * (preserving id), drops options that aren't in `categories` AND aren't
 * referenced by any record (so template-bundled defaults disappear when
 * the user replaces them with their own list), and keeps still-referenced
 * orphans so existing entry values keep rendering.
 */
async function syncCategoryFieldOptions(
  prisma: PrismaClient,
  tableId: string,
  categories: Array<{ id: string; name: string; color?: string }>,
): Promise<void> {
  const fields = await prisma.baseField.findMany({
    where: { tableId, deletedAt: null },
  });
  let targets = fields.filter((f) => {
    const isSelect = f.type === "select" || f.type === "multi_select";
    return isSelect && f.name.toLowerCase().includes("categor");
  });

  // Auto-create a Category select field if categories are defined but no
  // matching field exists. Keeps Category visible on every entry form via
  // the "default space data points" rule on the FE.
  if (targets.length === 0 && categories.length > 0) {
    const maxPos = fields.reduce((m, f) => Math.max(m, f.position), -1);
    const palette = ["#7C6FF7", "#F87171", "#34D399", "#FBBF24", "#60A5FA", "#FB923C", "#A78BFA", "#F472B6", "#2DD4BF", "#818CF8", "#888884"];
    const seededOptions = categories.map((cat, idx) => ({
      id: cat.id,
      label: cat.name,
      color: cat.color ?? palette[idx % palette.length]!,
    }));
    const created = await prisma.baseField.create({
      data: {
        tableId,
        name: "Category",
        type: "select",
        config: { type: "select", options: seededOptions } as object,
        position: maxPos + 1,
        isPrimary: false,
      },
    });
    targets = [created];
  }

  if (targets.length === 0) return;

  for (const field of targets) {
    const cfg = (field.config ?? {}) as { type?: string; options?: Array<{ id: string; label: string; color?: string }> };
    const existingOptions = cfg.options ?? [];
    const byId = new Map(existingOptions.map((o) => [o.id, o]));
    const canonicalIds = new Set(categories.map((c) => c.id));

    // Figure out which existing option ids would be orphaned by the new list.
    const orphanCandidates = existingOptions
      .map((o) => o.id)
      .filter((id) => !canonicalIds.has(id));

    // Only keep orphan options that are actually referenced by a record,
    // to avoid leaving stale template defaults on the picker forever.
    const referencedOrphanIds = new Set<string>();
    if (orphanCandidates.length > 0) {
      const records = await prisma.baseRecord.findMany({
        where: { tableId, deletedAt: null },
        select: { values: true },
      });
      for (const r of records) {
        const v = (r.values as Record<string, unknown> | null)?.[field.id];
        if (typeof v === "string" && orphanCandidates.includes(v)) {
          referencedOrphanIds.add(v);
        } else if (Array.isArray(v)) {
          for (const item of v) {
            if (typeof item === "string" && orphanCandidates.includes(item)) {
              referencedOrphanIds.add(item);
            }
          }
        }
      }
    }

    const nextOptions: Array<{ id: string; label: string; color?: string }> = [];
    for (const cat of categories) {
      nextOptions.push({ id: cat.id, label: cat.name, color: cat.color });
      byId.delete(cat.id);
    }
    for (const orphan of byId.values()) {
      if (referencedOrphanIds.has(orphan.id)) nextOptions.push(orphan);
    }

    await prisma.baseField.update({
      where: { id: field.id },
      data: { config: { ...cfg, type: field.type, options: nextOptions } as object },
    });
  }
}

export async function deleteSpace(
  prisma: PrismaClient,
  spaceId: string,
): Promise<ServiceResult<{ spaceId: string; workspaceId: string }>> {
  const existing = await prisma.space.findFirst({
    where: { id: spaceId, deletedAt: null },
  });
  if (!existing) return { error: "NOT_FOUND", message: "Space not found" };

  await prisma.space.update({
    where: { id: spaceId },
    data: { deletedAt: new Date() },
  });

  return { data: { spaceId, workspaceId: existing.workspaceId } };
}

export async function listSpaces(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<ServiceResult<SpaceDTO[]>> {
  // Check if user is workspace admin/owner
  const membership = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true, workspace: { deletedAt: null } },
  });
  const isAdmin = membership && (membership.role === "OWNER" || membership.role === "ADMIN");

  let spaces;
  if (isAdmin) {
    // Admins/owners see all non-deleted spaces
    spaces = await prisma.space.findMany({
      where: { workspaceId, deletedAt: null },
      include: {
        table: { include: { _count: { select: { records: { where: { deletedAt: null } } } } } },
      },
      orderBy: { updatedAt: "desc" },
    });
  } else {
    // Non-admins: spaces where they have a SpaceRole
    const roles = await prisma.spaceRole.findMany({
      where: { subjectType: "user", subjectId: userId },
      select: { spaceId: true },
    });
    const spaceIds = roles.map((r) => r.spaceId);

    // Also check team-based roles
    const teamMembers = await prisma.teamMember.findMany({
      where: { userId },
      select: { teamId: true },
    });
    if (teamMembers.length > 0) {
      const teamRoles = await prisma.spaceRole.findMany({
        where: {
          subjectType: "team",
          subjectId: { in: teamMembers.map((t) => t.teamId) },
        },
        select: { spaceId: true },
      });
      for (const r of teamRoles) {
        if (!spaceIds.includes(r.spaceId)) spaceIds.push(r.spaceId);
      }
    }

    spaces = await prisma.space.findMany({
      where: { workspaceId, deletedAt: null, id: { in: spaceIds } },
      include: {
        table: { include: { _count: { select: { records: { where: { deletedAt: null } } } } } },
      },
      orderBy: { updatedAt: "desc" },
    });
  }

  return {
    data: spaces.map((s) => spaceFromDb(s, s.table._count.records)),
  };
}

// ─── Templates ──────────────────────────────────────────────

export async function listTemplates(
  prisma: PrismaClient,
  workspaceId: string,
): Promise<ServiceResult<SpaceTemplateDTO[]>> {
  const rows = await prisma.spaceTemplate.findMany({
    where: {
      OR: [
        { workspaceId },
        { isSystem: true },
      ],
    },
    orderBy: { createdAt: "desc" },
  });

  return {
    data: rows.map((r) => {
      const cfg = r.config as { fields?: unknown[] };
      return {
        id: r.id,
        name: r.name,
        description: r.description,
        category: r.category,
        icon: r.icon,
        isSystem: r.isSystem,
        fieldCount: cfg.fields?.length ?? 0,
      };
    }),
  };
}

export async function saveAsTemplate(
  prisma: PrismaClient,
  input: {
    workspaceId: string;
    sourceSpaceId: string;
    name: string;
    description?: string;
    category?: string;
  },
): Promise<ServiceResult<SpaceTemplateDTO>> {
  // The source must be a space of the workspace the template is being saved
  // into — otherwise any caller could copy another workspace's space structure.
  const space = await prisma.space.findFirst({
    where: { id: input.sourceSpaceId, workspaceId: input.workspaceId, deletedAt: null },
    include: { table: { include: { fields: { where: { deletedAt: null }, orderBy: { position: "asc" } } } } },
  });
  if (!space) return { error: "NOT_FOUND", message: "Source space not found" };

  const config = {
    fields: space.table.fields.map((f) => ({
      name: f.name,
      type: f.type,
      config: f.config,
      position: f.position,
      isPrimary: f.isPrimary,
    })),
  };

  const tpl = await prisma.spaceTemplate.create({
    data: {
      workspaceId: input.workspaceId,
      sourceSpaceId: input.sourceSpaceId,
      name: input.name,
      description: input.description ?? null,
      category: input.category ?? null,
      config: config as unknown as object,
    },
  });

  return {
    data: {
      id: tpl.id,
      name: tpl.name,
      description: tpl.description,
      category: tpl.category,
      icon: tpl.icon,
      isSystem: tpl.isSystem,
      fieldCount: config.fields.length,
    },
  };
}

// ─── Content Types ─────────────────────────────────────────

export async function listContentTypes(
  prisma: PrismaClient,
  spaceId: string,
) {
  const types = await prisma.spaceContentType.findMany({
    where: { spaceId },
    orderBy: { sortOrder: "asc" },
  });
  return {
    data: types.map((t) => ({
      id: t.id,
      spaceId: t.spaceId,
      name: t.name,
      icon: t.icon,
      color: t.color,
      fieldIds: (t.fieldIds as string[]) ?? [],
      fieldOverrides: (t.fieldOverrides as Record<string, unknown>) ?? {},
      sortOrder: t.sortOrder,
    })),
  };
}

type FieldDef = { name: string; type: string; config: Record<string, unknown> };

export async function createContentType(
  prisma: PrismaClient,
  spaceId: string,
  input: {
    name: string;
    icon?: string | null;
    color?: string | null;
    fieldIds?: string[];
    fields?: FieldDef[];
  },
): Promise<ServiceResult<{ id: string; name: string }>> {
  const space = await prisma.space.findFirst({ where: { id: spaceId, deletedAt: null }, include: { table: { include: { fields: { where: { deletedAt: null } } } } } });
  if (!space) return { error: "NOT_FOUND", message: "Space not found" };

  const conflict = await prisma.spaceContentType.findFirst({
    where: { spaceId, name: { equals: input.name, mode: "insensitive" } },
  });
  if (conflict) return { error: "NAME_CONFLICT", message: "Content type name already exists" };

  let resolvedFieldIds = input.fieldIds ?? [];

  if (input.fields && input.fields.length > 0) {
    const existingFields = space.table.fields;
    const existingByName = new Map(existingFields.map(f => [f.name.toLowerCase(), f.id]));
    const maxPos = existingFields.reduce((m, f) => Math.max(m, f.position), -1);
    let pos = maxPos + 1;

    resolvedFieldIds = [];
    for (const fd of input.fields) {
      const existingId = existingByName.get(fd.name.toLowerCase());
      if (existingId) {
        resolvedFieldIds.push(existingId);
      } else {
        const created = await prisma.baseField.create({
          data: {
            tableId: space.tableId,
            name: fd.name,
            type: fd.type,
            config: fd.config as unknown as object,
            position: pos++,
            isPrimary: false,
          },
        });
        resolvedFieldIds.push(created.id);
        existingByName.set(fd.name.toLowerCase(), created.id);
      }
    }

    const primaryId = existingByName.get(existingFields.find(f => f.isPrimary)?.name?.toLowerCase() ?? "");
    if (primaryId && !resolvedFieldIds.includes(primaryId)) {
      resolvedFieldIds.unshift(primaryId);
    }
  }

  const max = await prisma.spaceContentType.aggregate({
    where: { spaceId },
    _max: { sortOrder: true },
  });

  // Re-read: `input.fields` may have created new fields above, and those are
  // themselves candidates for the implicit set (a freshly added "Assignee").
  const tableFields = await prisma.baseField.findMany({
    where: { tableId: space.tableId, deletedAt: null },
  });
  resolvedFieldIds = withDefaultSpaceFields(resolvedFieldIds, tableFields);

  const ct = await prisma.spaceContentType.create({
    data: {
      spaceId,
      name: input.name,
      icon: input.icon ?? null,
      color: input.color ?? null,
      fieldIds: resolvedFieldIds,
      sortOrder: (max._max.sortOrder ?? -1) + 1,
    },
  });

  // Reconcile any newly-created "Category" select field with space.categories
  // so template-bundled options don't override the user's canonical list.
  const spaceCategories = (space.categories ?? []) as Array<{ id: string; name: string; color?: string }>;
  if (spaceCategories.length > 0 && (input.fields?.some((f) => (f.type === "select" || f.type === "multi_select") && f.name.toLowerCase().includes("categor")) ?? false)) {
    await syncCategoryFieldOptions(prisma, space.tableId, spaceCategories);
  }

  return { data: { id: ct.id, name: ct.name } };
}

export async function updateContentType(
  prisma: PrismaClient,
  contentTypeId: string,
  patch: {
    name?: string;
    icon?: string | null;
    color?: string | null;
    fieldIds?: string[];
    fieldOverrides?: Record<string, unknown>;
    sortOrder?: number;
  },
): Promise<ServiceResult<{ id: string }>> {
  const ct = await prisma.spaceContentType.findUnique({ where: { id: contentTypeId } });
  if (!ct) return { error: "NOT_FOUND", message: "Content type not found" };

  await prisma.spaceContentType.update({
    where: { id: contentTypeId },
    data: {
      name: patch.name,
      icon: patch.icon,
      color: patch.color,
      fieldIds: patch.fieldIds,
      ...(patch.fieldOverrides !== undefined
        ? { fieldOverrides: patch.fieldOverrides as object }
        : {}),
      sortOrder: patch.sortOrder,
    },
  });

  return { data: { id: contentTypeId } };
}

export async function deleteContentType(
  prisma: PrismaClient,
  contentTypeId: string,
): Promise<ServiceResult<{ ok: boolean }>> {
  const ct = await prisma.spaceContentType.findUnique({ where: { id: contentTypeId } });
  if (!ct) return { error: "NOT_FOUND", message: "Content type not found" };

  await prisma.spaceContentType.delete({ where: { id: contentTypeId } });
  return { data: { ok: true } };
}
