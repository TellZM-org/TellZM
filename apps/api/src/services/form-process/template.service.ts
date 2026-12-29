/**
 * FormProcessTemplate CRUD + static validation.
 */
import { Prisma } from "@prisma/client";
import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { FormProcessTemplateSpec, FormProcessNodeDef, FormProcessEdgeDef, ValidationIssue } from "@axon/shared-types";
import { findUnknownOperators, KNOWN_OPERATORS } from "../../lib/form-conditions.js";
import { extractFieldRefs, extractNamePartsRefs } from "../../lib/name-template.js";
import { getProjectAccess, projectWhere } from "../project-access/index.js";
import { tableOpens } from "../base/table-access.js";
import { makerRefusal } from "../space/maker-right.service.js";
import { spaceWriteRefusal } from "../space/space-permissions.service.js";

// ─── List Templates ─────────────────────────────────────────

export async function listTemplates(
  prisma: PrismaClient,
  workspaceId: string,
  filters?: { status?: string },
): Promise<ServiceResult<unknown[]>> {
  const where: Prisma.FormProcessTemplateWhereInput = { workspaceId };
  if (filters?.status) where.status = filters.status;

  const templates = await prisma.formProcessTemplate.findMany({
    where,
    orderBy: { updatedAt: "desc" },
    include: { _count: { select: { instances: true } } },
  });

  return {
    data: templates.map(t => ({
      id: t.id,
      name: t.name,
      nameAr: t.nameAr,
      description: t.description,
      status: t.status,
      triggerFormId: t.triggerFormId,
      triggerFormRef: t.triggerFormRef,
      masterTableId: t.masterTableId,
      slaHours: t.slaHours,
      slaPolicy: t.slaPolicy,
      nameTemplate: t.nameTemplate,
      nameParts: ((t as { nameParts?: unknown }).nameParts as unknown) ?? null,
      nodeCount: (t.nodes as any[]).length,
      edgeCount: (t.edges as any[]).length,
      instanceCount: t._count.instances,
      createdAt: t.createdAt.toISOString(),
      updatedAt: t.updatedAt.toISOString(),
    })),
  };
}

// ─── Get Template ───────────────────────────────────────────

export async function getTemplate(
  prisma: PrismaClient,
  templateId: string,
): Promise<ServiceResult<unknown>> {
  const t = await prisma.formProcessTemplate.findUnique({
    where: { id: templateId },
    include: { _count: { select: { instances: true } } },
  });
  if (!t) return { error: "NOT_FOUND", message: "Template not found" };

  return {
    data: {
      id: t.id, workspaceId: t.workspaceId,
      name: t.name, nameAr: t.nameAr, description: t.description, descriptionAr: t.descriptionAr,
      status: t.status, triggerFormId: t.triggerFormId, triggerFormRef: t.triggerFormRef,
      masterTableId: t.masterTableId, slaHours: t.slaHours,
      slaPolicy: t.slaPolicy,
      nameTemplate: t.nameTemplate,
      nameParts: ((t as { nameParts?: unknown }).nameParts as unknown) ?? null,
      nodes: t.nodes, edges: t.edges,
      // Feature 054: action buttons for the editor + instance runtime payload
      actions: (t as { actions?: unknown }).actions ?? [],
      // Feature 053: version bump tracking
      version: (t as { version?: number }).version ?? 1,
      instanceCount: t._count.instances,
      createdById: t.createdById ?? null,
      createdAt: t.createdAt.toISOString(), updatedAt: t.updatedAt.toISOString(),
    },
  };
}

// ─── Spec id tenancy (spec 078 review R2) ───────────────────
//
// Ids in the spec (masterTableId, node formIds, processTemplateIds,
// processChecklistIds, onCompleteActions process template ids) arrive in the
// request BODY, invisible to the route-level workspaceGuard — so the service
// must check them. Every id must be a row of the template's own workspace;
// otherwise the caller gets the SAME NOT_FOUND a missing id gets, with a
// message that carries nothing read from the foreign row. Called from
// createFromSpec/updateFromSpec (non-dry-run); validateSpec additionally
// scopes all of its row lookups by the workspace so dry-run/publish never
// echo foreign slugs or field keys either.

type SpecIdRefusal = { error: "NOT_FOUND" | "FORBIDDEN"; message: string };

/** Who saves a spec, and the stages and the table the template has already. */
type SpecAuthor = { userId: string; storedNodes: readonly FormProcessNodeDef[]; storedTableId?: string };

type CopiesProcesses = Pick<FormProcessNodeDef, "processTemplateId" | "onCompleteActions">;

/** The processes that stages copy: of project stages and of the last actions. */
function processIdsOf(nodes: readonly CopiesProcesses[]): Set<string> {
  const ids = new Set<string>();
  for (const node of nodes) {
    if (node.processTemplateId) ids.add(node.processTemplateId);
    for (const action of Array.isArray(node.onCompleteActions) ? node.onCompleteActions : []) {
      const id = action?.config?.["process_template_id"];
      if (typeof id === "string" && id) ids.add(id);
    }
  }
  return ids;
}

/**
 * The processes named in `nodes` that this person cannot name: of another workspace, missing, or made from a project that
 * is closed to them (spec 086) - a run would give them a copy of it. What the template names already stays.
 */
async function unknownProcesses(
  prisma: PrismaClient,
  workspaceId: string,
  nodes: readonly CopiesProcesses[],
  author: SpecAuthor | null,
): Promise<Set<string>> {
  const named = [...processIdsOf(nodes)];
  if (named.length === 0) return new Set();
  const access = author && (await getProjectAccess(prisma, author.userId, workspaceId));
  const stored = processIdsOf(author?.storedNodes ?? []);
  const known = await prisma.processTemplate.findMany({
    where: {
      id: { in: named },
      workspaceId,
      ...(access ? { OR: [{ id: { in: [...stored] } }, { project: projectWhere(access) }] } : {}),
    },
    select: { id: true },
  });
  const knownIds = new Set(known.map((row) => row.id));
  return new Set(named.filter((id) => !knownIds.has(id)));
}

async function assertSpecIdsInWorkspace(
  prisma: PrismaClient,
  workspaceId: string,
  author: SpecAuthor,
  spec: Partial<FormProcessTemplateSpec>,
): Promise<SpecIdRefusal | null> {
  const tableIds = new Set<string>();
  const formIds = new Set<string>();
  const checklistIds = new Set<string>();
  if (spec.masterTableId) tableIds.add(spec.masterTableId);
  for (const n of spec.nodes ?? []) {
    if (n.formId) formIds.add(n.formId);
    if (n.processChecklistId) checklistIds.add(n.processChecklistId);
  }

  const owned = async (
    ids: Set<string>,
    model: "baseTable" | "form" | "processChecklistTemplate",
  ): Promise<boolean> => {
    const idList = [...ids];
    if (idList.length === 0) return true;
    const rows =
      model === "baseTable"
        ? await prisma.baseTable.findMany({ where: { id: { in: idList }, workspaceId, deletedAt: null }, select: { id: true } })
        : model === "form"
          ? await prisma.form.findMany({ where: { id: { in: idList }, workspaceId, deletedAt: null }, select: { id: true } })
          : await prisma.processChecklistTemplate.findMany({ where: { id: { in: idList }, workspaceId, archivedAt: null }, select: { id: true } });
    return rows.length === idList.length;
  };

  if (!(await owned(tableIds, "baseTable"))) return { error: "NOT_FOUND", message: "Not found" };
  // Every run writes its record into this table, so whoever names it must be able to write there (spec 088).
  if (spec.masterTableId && spec.masterTableId !== author.storedTableId) {
    if (!(await tableOpens(prisma, author.userId, spec.masterTableId))) return { error: "NOT_FOUND", message: "Not found" };
    const refusal = await spaceWriteRefusal(prisma, spec.masterTableId, author.userId, { kind: "contribute" });
    if (refusal !== null) return { error: "FORBIDDEN", message: refusal };
  }
  if (!(await owned(formIds, "form"))) return { error: "NOT_FOUND", message: "Not found" };
  if ((await unknownProcesses(prisma, workspaceId, spec.nodes ?? [], author)).size > 0) return { error: "NOT_FOUND", message: "Not found" };
  if (!(await owned(checklistIds, "processChecklistTemplate"))) return { error: "NOT_FOUND", message: "Not found" };
  return null;
}

// ─── Create from Spec ───────────────────────────────────────

export async function createFromSpec(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  spec: FormProcessTemplateSpec,
  dryRun = false,
): Promise<ServiceResult<{ templateId: string; warnings: string[] } | { valid: boolean; issues: ValidationIssue[] }>> {
  const author: SpecAuthor = { userId, storedNodes: [] };
  if (!dryRun) {
    const refusal = await assertSpecIdsInWorkspace(prisma, workspaceId, author, spec);
    if (refusal) return refusal;
  }
  const issues = await validateSpec(prisma, workspaceId, spec, author);
  const errors = issues.filter(i => i.severity === "error");
  const warnings = issues.filter(i => i.severity === "warning");

  if (dryRun || errors.length > 0) {
    return { data: { valid: errors.length === 0, issues } };
  }

  // Find trigger node
  const triggerNode = spec.nodes.find(n => n.ref === spec.triggerFormRef);
  if (!triggerNode) return { error: "VALIDATION", message: `Trigger form ref '${spec.triggerFormRef}' not found in nodes` };

  const template = await prisma.formProcessTemplate.create({
    data: {
      workspaceId,
      name: spec.name,
      nameAr: spec.nameAr,
      description: spec.description,
      descriptionAr: spec.descriptionAr,
      triggerFormId: triggerNode.formId,
      triggerFormRef: spec.triggerFormRef,
      masterTableId: spec.masterTableId,
      slaHours: spec.slaHours ?? 168,
      slaPolicy: spec.slaPolicy === undefined ? Prisma.JsonNull : (spec.slaPolicy as unknown as Prisma.InputJsonValue),
      nameTemplate: spec.nameTemplate ?? null,
      nameParts: spec.nameParts == null ? Prisma.JsonNull : (spec.nameParts as unknown as Prisma.InputJsonValue),
      nodes: spec.nodes as unknown as Prisma.InputJsonValue,
      edges: spec.edges as unknown as Prisma.InputJsonValue,
      createdById: userId,
    },
  });

  return { data: { templateId: template.id, warnings: warnings.map(w => w.message) } };
}

// ─── Update from Spec ───────────────────────────────────────

/**
 * Whether the process writes for the person who saves it from now on (spec 088): they choose another table, or the person it
 * wrote for may not write there any more and they may. Otherwise nothing changes, so somebody without the role can go on
 * changing the steps.
 */
async function takesOverTable(
  prisma: PrismaClient,
  template: { masterTableId: string; tableSetById: string | null; createdById: string },
  userId: string,
  tableId: string,
): Promise<boolean> {
  if (tableId !== template.masterTableId) return true;
  const makerId = template.tableSetById ?? template.createdById;
  if ((await makerRefusal(prisma, { tableId, makerId, write: { kind: "contribute" } })) === null) return false;
  return (await tableOpens(prisma, userId, tableId)) && (await spaceWriteRefusal(prisma, tableId, userId, { kind: "contribute" })) === null;
}

export async function updateFromSpec(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
  spec: Partial<FormProcessTemplateSpec>,
  dryRun = false,
): Promise<ServiceResult<{ updated: boolean; warnings: string[] } | { valid: boolean; issues: ValidationIssue[] }>> {
  const template = await prisma.formProcessTemplate.findUnique({ where: { id: templateId } });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };

  // Only the ids THIS request supplies are checked — a template stored before
  // the tenancy fix keeps its stored ids, which trigger/submit re-check at
  // use time (see engine.service.ts).
  const author: SpecAuthor = { userId, storedNodes: template.nodes as FormProcessNodeDef[], storedTableId: template.masterTableId };
  if (!dryRun) {
    const refusal = await assertSpecIdsInWorkspace(prisma, template.workspaceId, author, spec);
    if (refusal) return refusal;
  }

  // Merge existing with updates
  const existingNameParts = (template as { nameParts?: unknown }).nameParts as
    | FormProcessTemplateSpec["nameParts"]
    | undefined;
  const merged: FormProcessTemplateSpec = {
    name: spec.name ?? template.name,
    triggerFormRef: spec.triggerFormRef ?? template.triggerFormRef,
    masterTableId: spec.masterTableId ?? template.masterTableId,
    slaHours: spec.slaHours ?? template.slaHours,
    nameTemplate: spec.nameTemplate ?? template.nameTemplate ?? undefined,
    nameParts: spec.nameParts !== undefined ? spec.nameParts : (existingNameParts ?? null),
    nodes: spec.nodes ?? template.nodes as FormProcessNodeDef[],
    edges: spec.edges ?? template.edges as FormProcessEdgeDef[],
  };

  const issues = await validateSpec(prisma, template.workspaceId, merged, author);
  const errors = issues.filter(i => i.severity === "error");
  const warnings = issues.filter(i => i.severity === "warning");

  if (dryRun || errors.length > 0) {
    return { data: { valid: errors.length === 0, issues } };
  }

  const data: Record<string, unknown> = {};
  if (spec.name !== undefined) data.name = spec.name;
  if (spec.nameAr !== undefined) data.nameAr = spec.nameAr;
  if (spec.description !== undefined) data.description = spec.description;
  if (spec.descriptionAr !== undefined) data.descriptionAr = spec.descriptionAr;
  if (spec.slaHours !== undefined) data.slaHours = spec.slaHours;
  if (spec.nodes !== undefined) data.nodes = spec.nodes as unknown as Prisma.InputJsonValue;
  if (spec.edges !== undefined) data.edges = spec.edges as unknown as Prisma.InputJsonValue;
  if (spec.triggerFormRef !== undefined) {
    data.triggerFormRef = spec.triggerFormRef;
    const triggerNode = (spec.nodes ?? template.nodes as FormProcessNodeDef[]).find(n => n.ref === spec.triggerFormRef);
    if (triggerNode) data.triggerFormId = triggerNode.formId;
  }
  if (spec.masterTableId !== undefined) {
    data.masterTableId = spec.masterTableId;
    if (await takesOverTable(prisma, template, userId, spec.masterTableId)) data.tableSetById = userId;
  }
  if (spec.nameTemplate !== undefined) data.nameTemplate = spec.nameTemplate;
  if (spec.nameParts !== undefined) {
    // Pass null explicitly to clear the structured config; Prisma needs JsonNull for that.
    data.nameParts = spec.nameParts === null ? Prisma.JsonNull : (spec.nameParts as unknown as Prisma.InputJsonValue);
  }
  if (spec.slaPolicy !== undefined) {
    // Pass null explicitly to clear back to defaults; Prisma needs JsonNull for that.
    data.slaPolicy = spec.slaPolicy === null ? Prisma.JsonNull : (spec.slaPolicy as unknown as Prisma.InputJsonValue);
  }
  // Feature 054: action buttons (parallel array to edges).
  if ((spec as unknown as { actions?: unknown }).actions !== undefined) {
    data.actions = (spec as unknown as { actions: unknown }).actions as Prisma.InputJsonValue;
  }

  // Bump version on every spec mutation. Existing instances are isolated via
  // their nodesSnapshot/edgesSnapshot, so version bumps are safe wrt in-flight
  // work. New triggers will start at the new version automatically.
  data.version = { increment: 1 };

  await prisma.formProcessTemplate.update({ where: { id: templateId }, data });
  return { data: { updated: true, warnings: warnings.map(w => w.message) } };
}

// ─── Publish / Archive ──────────────────────────────────────

export async function publishTemplate(
  prisma: PrismaClient,
  templateId: string,
): Promise<ServiceResult<{ status: string }>> {
  const t = await prisma.formProcessTemplate.findUnique({ where: { id: templateId } });
  if (!t) return { error: "NOT_FOUND", message: "Template not found" };
  if (t.status === "PUBLISHED") return { data: { status: "PUBLISHED" } };
  if (t.status === "ARCHIVED") return { error: "BAD_REQUEST", message: "Cannot publish an archived template. Revert to DRAFT first." };

  // Validate before publish — include nameTemplate/nameParts so their field-ref checks fire.
  const spec: FormProcessTemplateSpec = {
    name: t.name, triggerFormRef: t.triggerFormRef, masterTableId: t.masterTableId,
    nameTemplate: t.nameTemplate ?? undefined,
    nameParts: ((t as { nameParts?: unknown }).nameParts as FormProcessTemplateSpec["nameParts"]) ?? null,
    nodes: t.nodes as FormProcessNodeDef[], edges: t.edges as FormProcessEdgeDef[],
  };
  const issues = await validateSpec(prisma, t.workspaceId, spec, null);
  const errors = issues.filter(i => i.severity === "error");
  if (errors.length > 0) {
    return { error: "VALIDATION", message: `Cannot publish: ${errors.map(e => `[${e.path}] ${e.message}`).join(" | ")}` };
  }

  await prisma.formProcessTemplate.update({ where: { id: templateId }, data: { status: "PUBLISHED" } });
  return { data: { status: "PUBLISHED" } };
}

export async function archiveTemplate(
  prisma: PrismaClient,
  templateId: string,
): Promise<ServiceResult<{ status: string }>> {
  const t = await prisma.formProcessTemplate.findUnique({ where: { id: templateId } });
  if (!t) return { error: "NOT_FOUND", message: "Template not found" };
  await prisma.formProcessTemplate.update({ where: { id: templateId }, data: { status: "ARCHIVED", archivedAt: new Date() } });
  return { data: { status: "ARCHIVED" } };
}

// ─── Set Status (any → any with rules) ──────────────────────
//
// Allowed transitions:
//   DRAFT      → PUBLISHED   (validated)
//   DRAFT      → ARCHIVED
//   PUBLISHED  → DRAFT       (revert: pull new triggers offline while keeping history)
//   PUBLISHED  → ARCHIVED
//   ARCHIVED   → DRAFT       (re-open for editing)
//   ARCHIVED   → PUBLISHED   (re-instate without going through DRAFT)
//
// Note: existing in-flight instances are NEVER affected — they read from
// nodesSnapshot/edgesSnapshot frozen at trigger time.

export async function setStatus(
  prisma: PrismaClient,
  templateId: string,
  newStatus: "DRAFT" | "PUBLISHED" | "ARCHIVED",
): Promise<ServiceResult<{ status: string }>> {
  const t = await prisma.formProcessTemplate.findUnique({ where: { id: templateId } });
  if (!t) return { error: "NOT_FOUND", message: "Template not found" };
  if (t.status === newStatus) return { data: { status: newStatus } };
  if (!["DRAFT", "PUBLISHED", "ARCHIVED"].includes(newStatus)) {
    return { error: "BAD_REQUEST", message: `Invalid status: ${newStatus}` };
  }

  // Re-validate before transitioning to PUBLISHED so we don't ship a broken spec.
  if (newStatus === "PUBLISHED") {
    const spec: FormProcessTemplateSpec = {
      name: t.name, triggerFormRef: t.triggerFormRef, masterTableId: t.masterTableId,
      nameTemplate: t.nameTemplate ?? undefined,
      nodes: t.nodes as FormProcessNodeDef[], edges: t.edges as FormProcessEdgeDef[],
    };
    const issues = await validateSpec(prisma, t.workspaceId, spec, null);
    const errors = issues.filter((i) => i.severity === "error");
    if (errors.length > 0) {
      return {
        error: "VALIDATION",
        message: `Cannot publish: ${errors.map((e) => `[${e.path}] ${e.message}`).join(" | ")}`,
      };
    }
  }

  const data: Prisma.FormProcessTemplateUpdateInput = { status: newStatus };
  if (newStatus === "ARCHIVED") data.archivedAt = new Date();
  if (newStatus !== "ARCHIVED") data.archivedAt = null;

  await prisma.formProcessTemplate.update({ where: { id: templateId }, data });
  return { data: { status: newStatus } };
}

// ─── Clone Template ─────────────────────────────────────────
//
// Creates a brand-new template (status=DRAFT) by deep-copying the source's
// spec. Source is unchanged. Returned id can be navigated to /edit immediately.

export async function cloneTemplate(
  prisma: PrismaClient,
  sourceId: string,
  callerUserId: string,
  overrides?: { name?: string; nameAr?: string },
): Promise<ServiceResult<{ id: string; name: string; status: string }>> {
  const src = await prisma.formProcessTemplate.findUnique({ where: { id: sourceId } });
  if (!src) return { error: "NOT_FOUND", message: "Source template not found" };

  const newName = (overrides?.name ?? `${src.name} — copy`).trim();
  const newNameAr = overrides?.nameAr ?? src.nameAr;

  const created = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: src.workspaceId,
      name: newName,
      nameAr: newNameAr ?? null,
      description: src.description,
      descriptionAr: src.descriptionAr,
      status: "DRAFT",
      triggerFormId: src.triggerFormId,
      triggerFormRef: src.triggerFormRef,
      masterTableId: src.masterTableId,
      slaHours: src.slaHours,
      nameTemplate: src.nameTemplate,
      nameParts: ((src as { nameParts?: unknown }).nameParts ?? null) === null
        ? Prisma.JsonNull
        : ((src as { nameParts: unknown }).nameParts as Prisma.InputJsonValue),
      slaPolicy: src.slaPolicy === null ? Prisma.JsonNull : (src.slaPolicy as Prisma.InputJsonValue),
      nodes: (src.nodes ?? []) as Prisma.InputJsonValue,
      edges: (src.edges ?? []) as Prisma.InputJsonValue,
      createdById: callerUserId,
    },
    select: { id: true, name: true, status: true },
  });

  return { data: { id: created.id, name: created.name, status: created.status } };
}

// ─── Granular Node/Edge CRUD ────────────────────────────────

export async function addNode(
  prisma: PrismaClient,
  templateId: string,
  userId: string,
  node: FormProcessNodeDef,
): Promise<ServiceResult<{ ref: string }>> {
  const t = await prisma.formProcessTemplate.findUnique({ where: { id: templateId } });
  if (!t) return { error: "NOT_FOUND", message: "Template not found" };
  const nodes = t.nodes as FormProcessNodeDef[];
  if (nodes.some(n => n.ref === node.ref)) return { error: "BAD_REQUEST", message: `Node ref '${node.ref}' already exists` };
  if ((await unknownProcesses(prisma, t.workspaceId, [node], { userId, storedNodes: nodes })).size > 0) {
    return { error: "NOT_FOUND", message: "Not found" };
  }
  nodes.push(node);
  await prisma.formProcessTemplate.update({ where: { id: templateId }, data: { nodes: nodes as unknown as Prisma.InputJsonValue } });
  return { data: { ref: node.ref } };
}

export async function updateNode(
  prisma: PrismaClient,
  templateId: string,
  nodeRef: string,
  userId: string,
  updates: Partial<FormProcessNodeDef>,
): Promise<ServiceResult<{ updated: boolean }>> {
  const t = await prisma.formProcessTemplate.findUnique({ where: { id: templateId } });
  if (!t) return { error: "NOT_FOUND", message: "Template not found" };
  const nodes = t.nodes as FormProcessNodeDef[];
  const idx = nodes.findIndex(n => n.ref === nodeRef);
  if (idx === -1) return { error: "NOT_FOUND", message: `Node '${nodeRef}' not found` };
  if ((await unknownProcesses(prisma, t.workspaceId, [updates], { userId, storedNodes: nodes })).size > 0) {
    return { error: "NOT_FOUND", message: "Not found" };
  }
  nodes[idx] = { ...nodes[idx]!, ...updates, ref: nodeRef };
  await prisma.formProcessTemplate.update({ where: { id: templateId }, data: { nodes: nodes as unknown as Prisma.InputJsonValue } });
  return { data: { updated: true } };
}

export async function deleteNode(
  prisma: PrismaClient,
  templateId: string,
  nodeRef: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const t = await prisma.formProcessTemplate.findUnique({ where: { id: templateId } });
  if (!t) return { error: "NOT_FOUND", message: "Template not found" };
  const edges = t.edges as FormProcessEdgeDef[];
  const referencingEdges = edges.filter(e => e.fromRef === nodeRef || e.toRef === nodeRef);
  if (referencingEdges.length > 0) {
    return { error: "BAD_REQUEST", message: `Node '${nodeRef}' is referenced by ${referencingEdges.length} edge(s). Remove them first.` };
  }
  const nodes = (t.nodes as FormProcessNodeDef[]).filter(n => n.ref !== nodeRef);
  await prisma.formProcessTemplate.update({ where: { id: templateId }, data: { nodes: nodes as unknown as Prisma.InputJsonValue } });
  return { data: { deleted: true } };
}

export async function addEdge(
  prisma: PrismaClient,
  templateId: string,
  edge: FormProcessEdgeDef,
): Promise<ServiceResult<{ added: boolean }>> {
  const t = await prisma.formProcessTemplate.findUnique({ where: { id: templateId } });
  if (!t) return { error: "NOT_FOUND", message: "Template not found" };
  const nodes = t.nodes as FormProcessNodeDef[];
  if (!nodes.some(n => n.ref === edge.fromRef)) return { error: "BAD_REQUEST", message: `Source node '${edge.fromRef}' not found` };
  if (!nodes.some(n => n.ref === edge.toRef)) return { error: "BAD_REQUEST", message: `Target node '${edge.toRef}' not found` };
  const edges = t.edges as FormProcessEdgeDef[];
  edges.push(edge);
  await prisma.formProcessTemplate.update({ where: { id: templateId }, data: { edges: edges as unknown as Prisma.InputJsonValue } });
  return { data: { added: true } };
}

export async function updateEdge(
  prisma: PrismaClient,
  templateId: string,
  fromRef: string,
  toRef: string,
  updates: Partial<FormProcessEdgeDef>,
): Promise<ServiceResult<{ updated: boolean }>> {
  const t = await prisma.formProcessTemplate.findUnique({ where: { id: templateId } });
  if (!t) return { error: "NOT_FOUND", message: "Template not found" };
  const edges = t.edges as FormProcessEdgeDef[];
  const idx = edges.findIndex(e => e.fromRef === fromRef && e.toRef === toRef);
  if (idx === -1) return { error: "NOT_FOUND", message: `Edge ${fromRef} → ${toRef} not found` };
  edges[idx] = { ...edges[idx]!, ...updates, fromRef, toRef };
  await prisma.formProcessTemplate.update({ where: { id: templateId }, data: { edges: edges as unknown as Prisma.InputJsonValue } });
  return { data: { updated: true } };
}

export async function deleteEdge(
  prisma: PrismaClient,
  templateId: string,
  fromRef: string,
  toRef: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const t = await prisma.formProcessTemplate.findUnique({ where: { id: templateId } });
  if (!t) return { error: "NOT_FOUND", message: "Template not found" };
  const edges = (t.edges as FormProcessEdgeDef[]).filter(e => !(e.fromRef === fromRef && e.toRef === toRef));
  await prisma.formProcessTemplate.update({ where: { id: templateId }, data: { edges: edges as unknown as Prisma.InputJsonValue } });
  return { data: { deleted: true } };
}

// ─── Static Validation ──────────────────────────────────────

/** `author`: who changes the spec. Null when a stored template is only checked again. */
export async function validateSpec(
  prisma: PrismaClient,
  workspaceId: string,
  spec: FormProcessTemplateSpec,
  author: SpecAuthor | null,
): Promise<ValidationIssue[]> {
  const issues: ValidationIssue[] = [];
  const nodeRefs = new Set(spec.nodes.map(n => n.ref));

  // 1. No duplicate node refs
  const refCounts = new Map<string, number>();
  for (const n of spec.nodes) {
    refCounts.set(n.ref, (refCounts.get(n.ref) ?? 0) + 1);
  }
  for (const [ref, count] of refCounts) {
    if (count > 1) issues.push({ path: `nodes/${ref}`, code: "DUPLICATE_REF", message: `Duplicate node ref '${ref}'`, severity: "error" });
  }

  // 2. Trigger ref exists
  if (!nodeRefs.has(spec.triggerFormRef)) {
    issues.push({ path: "triggerFormRef", code: "INVALID_TRIGGER", message: `Trigger ref '${spec.triggerFormRef}' not found in nodes`, severity: "error" });
  }

  // 3. No orphan nodes (every non-trigger node has ≥1 incoming forward/skip edge)
  for (const node of spec.nodes) {
    if (node.ref === spec.triggerFormRef) continue;
    const hasIncoming = spec.edges.some(e => e.toRef === node.ref && (e.kind === "forward" || e.kind === "skip"));
    if (!hasIncoming) {
      issues.push({ path: `nodes/${node.ref}`, code: "ORPHAN_NODE", message: `Node '${node.ref}' has no incoming forward edges`, severity: "error" });
    }
  }

  // 4. No cycles in forward edges (DFS)
  const forwardAdj = new Map<string, string[]>();
  for (const e of spec.edges) {
    if (e.kind === "forward" || e.kind === "skip") {
      if (!forwardAdj.has(e.fromRef)) forwardAdj.set(e.fromRef, []);
      forwardAdj.get(e.fromRef)!.push(e.toRef);
    }
  }
  const visited = new Set<string>();
  const stack = new Set<string>();
  function hasCycle(node: string): boolean {
    if (stack.has(node)) return true;
    if (visited.has(node)) return false;
    visited.add(node);
    stack.add(node);
    for (const next of forwardAdj.get(node) ?? []) {
      if (hasCycle(next)) return true;
    }
    stack.delete(node);
    return false;
  }
  for (const ref of nodeRefs) {
    if (hasCycle(ref)) {
      issues.push({ path: "edges", code: "CYCLE_DETECTED", message: `Forward-edge cycle detected involving '${ref}'`, severity: "error" });
      break;
    }
  }

  // 5. Back-edges reference valid earlier nodes
  for (const e of spec.edges) {
    if (!nodeRefs.has(e.fromRef)) {
      issues.push({ path: `edges/${e.fromRef}->${e.toRef}`, code: "INVALID_FROM", message: `Edge source '${e.fromRef}' not found`, severity: "error" });
    }
    if (!nodeRefs.has(e.toRef)) {
      issues.push({ path: `edges/${e.fromRef}->${e.toRef}`, code: "INVALID_TO", message: `Edge target '${e.toRef}' not found`, severity: "error" });
    }
    if (e.invalidatesDownstream) {
      for (const ref of e.invalidatesDownstream) {
        if (!nodeRefs.has(ref)) {
          issues.push({ path: `edges/${e.fromRef}->${e.toRef}/invalidatesDownstream`, code: "INVALID_INVALIDATE_REF", message: `Invalidate ref '${ref}' not found`, severity: "error" });
        }
      }
    }
  }

  // 6. Referenced forms / process templates / checklists exist (per-node by nodeType)
  const formNodes = spec.nodes.filter((n) => (n.nodeType ?? "form") === "form");
  const projectNodes = spec.nodes.filter((n) => n.nodeType === "project_step");
  const checklistNodes = spec.nodes.filter((n) => n.nodeType === "checklist");

  // 6a. Form nodes — formId must exist IN THIS WORKSPACE (a form of another
  // workspace must be indistinguishable from a missing one).
  if (formNodes.length > 0) {
    const formIds = [...new Set(formNodes.map((n) => n.formId))];
    const existingForms = await prisma.form.findMany({
      where: { id: { in: formIds }, deletedAt: null, workspaceId },
      select: { id: true },
    });
    const existingFormIds = new Set(existingForms.map((f) => f.id));
    for (const node of formNodes) {
      if (!existingFormIds.has(node.formId)) {
        issues.push({ path: `nodes/${node.ref}/formId`, code: "FORM_NOT_FOUND", message: `Form '${node.formId}' not found or deleted`, severity: "error" });
      }
    }
  }

  // 6b. Project-step nodes — processTemplateId must exist in this workspace
  if (projectNodes.length > 0) {
    const unknown = await unknownProcesses(prisma, workspaceId, projectNodes, author);
    for (const node of projectNodes) {
      if (!node.processTemplateId) {
        issues.push({ path: `nodes/${node.ref}/processTemplateId`, code: "MISSING_PROCESS_TEMPLATE", message: `project_step node '${node.ref}' requires processTemplateId`, severity: "error" });
        continue;
      }
      if (unknown.has(node.processTemplateId)) {
        issues.push({ path: `nodes/${node.ref}/processTemplateId`, code: "PROCESS_TEMPLATE_NOT_FOUND", message: `ProcessTemplate '${node.processTemplateId}' not found in this workspace`, severity: "error" });
      }
    }
  }

  // 6c. Checklist nodes — processChecklistId must exist in this workspace
  if (checklistNodes.length > 0) {
    const ids = checklistNodes.map((n) => n.processChecklistId ?? "").filter((id) => id);
    const existing = await prisma.processChecklistTemplate.findMany({
      where: { id: { in: ids }, workspaceId, archivedAt: null },
      select: { id: true },
    });
    const existingIds = new Set(existing.map((t) => t.id));
    for (const node of checklistNodes) {
      if (!node.processChecklistId) {
        issues.push({ path: `nodes/${node.ref}/processChecklistId`, code: "MISSING_CHECKLIST", message: `checklist node '${node.ref}' requires processChecklistId`, severity: "error" });
        continue;
      }
      if (!existingIds.has(node.processChecklistId)) {
        issues.push({ path: `nodes/${node.ref}/processChecklistId`, code: "CHECKLIST_NOT_FOUND", message: `ProcessChecklistTemplate '${node.processChecklistId}' not found or archived`, severity: "error" });
      }
    }
  }

  // 7. Master table exists IN THIS WORKSPACE
  const masterTable = await prisma.baseTable.findFirst({ where: { id: spec.masterTableId, workspaceId }, select: { id: true } });
  if (!masterTable) {
    issues.push({ path: "masterTableId", code: "TABLE_NOT_FOUND", message: `Master table '${spec.masterTableId}' not found`, severity: "error" });
  }

  // 8. Owner resolver validation — check references and role existence
  for (const node of spec.nodes) {
    const or = node.ownerResolver;
    if (or.type === "field") {
      if (!nodeRefs.has(or.nodeRef)) {
        issues.push({ path: `nodes/${node.ref}/ownerResolver`, code: "INVALID_OWNER_REF", message: `Owner resolver references unknown node '${or.nodeRef}'`, severity: "error" });
      }
    }
    if (or.type === "submitter") {
      if (!nodeRefs.has(or.nodeRef)) {
        issues.push({ path: `nodes/${node.ref}/ownerResolver`, code: "INVALID_OWNER_REF", message: `Owner resolver references unknown node '${or.nodeRef}'`, severity: "error" });
      } else {
        const sourceIdx = spec.nodes.findIndex(n => n.ref === or.nodeRef);
        const targetIdx = spec.nodes.findIndex(n => n.ref === node.ref);
        if (sourceIdx !== -1 && targetIdx !== -1 && sourceIdx >= targetIdx) {
          issues.push({
            path: `nodes/${node.ref}/ownerResolver`,
            code: "INVALID_OWNER_REF",
            message: `Owner resolver source node '${or.nodeRef}' must appear before '${node.ref}'`,
            severity: "error",
          });
        }
        const sourceNode = sourceIdx !== -1 ? spec.nodes[sourceIdx] : undefined;
        if (sourceNode && sourceNode.nodeType && sourceNode.nodeType !== "form") {
          issues.push({
            path: `nodes/${node.ref}/ownerResolver`,
            code: "INVALID_OWNER_REF",
            message: `Owner resolver type 'submitter' requires source node '${or.nodeRef}' to be a form node (got '${sourceNode.nodeType}')`,
            severity: "error",
          });
        }
      }
    }
    if (or.type === "role") {
      const role = await prisma.workspaceRole.findFirst({
        where: { workspaceId, name: or.roleKey },
        select: { id: true },
      });
      if (!role) {
        issues.push({
          path: `nodes/${node.ref}/ownerResolver`,
          code: "ROLE_NOT_FOUND",
          message: `Role '${or.roleKey}' does not exist in workspace. Create the role before publishing.`,
          severity: "error",
        });
      }
    }
    if (or.type === "user") {
      const user = await prisma.user.findUnique({ where: { id: or.userId }, select: { id: true } });
      if (!user) {
        issues.push({
          path: `nodes/${node.ref}/ownerResolver`,
          code: "USER_NOT_FOUND",
          message: `User '${or.userId}' not found`,
          severity: "error",
        });
      }
    }
  }

  // 9. At least one terminal node
  if (!spec.nodes.some(n => n.isTerminal)) {
    issues.push({ path: "nodes", code: "NO_TERMINAL", message: "No terminal node defined", severity: "warning" });
  }

  // 9b. An end with stages after it. The engine goes on to them and ends here only when none of them
  // opens (`isProcessFinished`), which is rarely what the author meant.
  for (const node of spec.nodes) {
    if (node.isTerminal && spec.edges.some((e) => e.fromRef === node.ref && (e.kind === "forward" || e.kind === "skip"))) {
      issues.push({
        path: `nodes/${node.ref}/isTerminal`,
        code: "TERMINAL_HAS_OUTGOING_EDGE",
        message: `Stage '${node.ref}' is marked as the end but leads to another stage. The process ends here only when no next stage opens.`,
        severity: "warning",
      });
    }
  }

  // 9c. on_complete_actions are terminal-only, and every action type must be
  // known. Unknown types silently no-op otherwise — this is the silent-failure
  // class the §5b build explicitly guarded against.
  const KNOWN_ON_COMPLETE_ACTION_TYPES = new Set(["clone_project_process"]);
  for (const node of spec.nodes) {
    const actions = (node as any).onCompleteActions;
    if (actions === undefined) continue;
    if (!Array.isArray(actions)) {
      issues.push({
        path: `nodes/${node.ref}/onCompleteActions`,
        code: "INVALID_ON_COMPLETE_ACTIONS",
        message: "onCompleteActions must be an array of { type, config }.",
        severity: "error",
      });
      continue;
    }
    if (!node.isTerminal && actions.length > 0) {
      issues.push({
        path: `nodes/${node.ref}/onCompleteActions`,
        code: "ON_COMPLETE_ON_NON_TERMINAL",
        message: `Node '${node.ref}' has onCompleteActions but is not terminal. Mark it isTerminal: true, or move the action to a Forms v2 automation on the stage's form.`,
        severity: "error",
      });
    }
    actions.forEach((a: any, i: number) => {
      if (typeof a?.type !== "string" || !KNOWN_ON_COMPLETE_ACTION_TYPES.has(a.type)) {
        issues.push({
          path: `nodes/${node.ref}/onCompleteActions[${i}].type`,
          code: "UNKNOWN_ON_COMPLETE_ACTION",
          message: `Unknown action type '${a?.type}'. Valid: ${[...KNOWN_ON_COMPLETE_ACTION_TYPES].join(", ")}.`,
          severity: "error",
        });
      }
      if (!a?.config || typeof a.config !== "object") {
        issues.push({
          path: `nodes/${node.ref}/onCompleteActions[${i}].config`,
          code: "MISSING_ACTION_CONFIG",
          message: `onCompleteActions[${i}] missing 'config' object.`,
          severity: "error",
        });
      }
      // Per-type config sanity
      if (a?.type === "clone_project_process") {
        if (typeof a?.config?.process_template_id !== "string") {
          issues.push({
            path: `nodes/${node.ref}/onCompleteActions[${i}].config.process_template_id`,
            code: "MISSING_PROCESS_TEMPLATE_ID",
            message: `clone_project_process requires config.process_template_id (string).`,
            severity: "error",
          });
        }
      }
    });
  }

  // 9b. Per-stage SLA sanity. Template SLA is the ceiling — a node SLA larger
  // than the template envelope would never escalate first, which is rarely
  // intended. Negative or zero is a hard error.
  const templateSla = spec.slaHours ?? 168;
  for (const node of spec.nodes) {
    if (node.slaHours === undefined || node.slaHours === null) continue;
    if (typeof node.slaHours !== "number" || node.slaHours <= 0) {
      issues.push({
        path: `nodes/${node.ref}/slaHours`,
        code: "INVALID_NODE_SLA",
        message: `Node '${node.ref}' has invalid slaHours '${node.slaHours}'. Must be a positive number of hours.`,
        severity: "error",
      });
    } else if (node.slaHours > templateSla) {
      issues.push({
        path: `nodes/${node.ref}/slaHours`,
        code: "NODE_SLA_EXCEEDS_TEMPLATE",
        message: `Node '${node.ref}' slaHours (${node.slaHours}h) exceeds template slaHours (${templateSla}h). The template SLA is the ceiling — this node will never breach before the instance does. Lower the node SLA or raise the template SLA.`,
        severity: "warning",
      });
    }
  }

  // 10a. slaPolicy must be well-formed when provided. Wrong shape silently disables
  // escalation otherwise — fail loud at validation time.
  if (spec.slaPolicy) {
    const VALID_KINDS = new Set(["remind_assignee", "escalate_responsible", "flag_instance"]);
    const policy = spec.slaPolicy as { thresholds?: unknown; actions?: unknown };
    if (!Array.isArray(policy.thresholds) || policy.thresholds.length === 0) {
      issues.push({
        path: "slaPolicy.thresholds",
        code: "INVALID_SLA_POLICY",
        message: "slaPolicy.thresholds must be a non-empty number[] (e.g. [80, 100, 150]).",
        severity: "error",
      });
    } else {
      policy.thresholds.forEach((t, i) => {
        if (typeof t !== "number" || t <= 0) {
          issues.push({
            path: `slaPolicy.thresholds[${i}]`,
            code: "INVALID_SLA_THRESHOLD",
            message: `slaPolicy.thresholds[${i}] must be a positive number (percent of SLA window).`,
            severity: "error",
          });
        }
      });
    }
    if (!Array.isArray(policy.actions)) {
      issues.push({
        path: "slaPolicy.actions",
        code: "INVALID_SLA_POLICY",
        message: "slaPolicy.actions must be an array of { threshold, kinds }.",
        severity: "error",
      });
    } else {
      policy.actions.forEach((a: any, i: number) => {
        if (typeof a?.threshold !== "number") {
          issues.push({
            path: `slaPolicy.actions[${i}].threshold`,
            code: "INVALID_SLA_ACTION",
            message: `Each slaPolicy.actions entry needs a numeric 'threshold'.`,
            severity: "error",
          });
        }
        if (!Array.isArray(a?.kinds) || a.kinds.length === 0) {
          issues.push({
            path: `slaPolicy.actions[${i}].kinds`,
            code: "INVALID_SLA_ACTION",
            message: `Each slaPolicy.actions entry needs a non-empty 'kinds' array.`,
            severity: "error",
          });
        } else {
          a.kinds.forEach((k: unknown, j: number) => {
            if (typeof k !== "string" || !VALID_KINDS.has(k)) {
              issues.push({
                path: `slaPolicy.actions[${i}].kinds[${j}]`,
                code: "INVALID_SLA_ACTION_KIND",
                message: `Unknown SLA action kind '${k}'. Valid: ${[...VALID_KINDS].sort().join(", ")}.`,
                severity: "error",
              });
            }
          });
        }
      });
    }
  }

  // 10b. nameTemplate field references must exist on the trigger form.
  // Fail loud at validation/publish time so an instance is never triggered against
  // a template that would silently render an empty or partial master record name.
  if (spec.nameTemplate) {
    const refs = extractFieldRefs(spec.nameTemplate);
    if (refs.length === 0) {
      issues.push({
        path: "nameTemplate",
        code: "EMPTY_NAME_TEMPLATE",
        message: "nameTemplate has no field references — drop it or add at least one {{field_key}}.",
        severity: "warning",
      });
    } else {
      const triggerNode = spec.nodes.find(n => n.ref === spec.triggerFormRef);
      if (triggerNode) {
        // Scoped to the workspace — a foreign trigger form must not contribute
        // its slug or field keys to any validation message.
        const triggerForm = await prisma.form.findFirst({
          where: { id: triggerNode.formId, workspaceId },
          select: { id: true, fields: true, slug: true, name: true },
        });
        if (triggerForm) {
          const triggerKeys = new Set<string>(
            ((triggerForm.fields as { key?: unknown }[] | null) ?? [])
              .map(f => (typeof f.key === "string" ? f.key : ""))
              .filter(Boolean),
          );
          const validRefs: string[] = [];
          for (const ref of refs) {
            // A reference like "department.Name" is rooted at "department".
            const root = ref.split(".")[0]!;
            if (!triggerKeys.has(root)) {
              issues.push({
                path: "nameTemplate",
                code: "UNKNOWN_NAME_TEMPLATE_REF",
                message: `nameTemplate references '{{${ref}}}' but trigger form '${triggerForm.slug}' has no field '${root}'. Available: ${[...triggerKeys].sort().join(", ") || "(none)"}.`,
                severity: "error",
              });
            } else {
              validRefs.push(ref);
            }
          }
          // Note (warning) when a ref points at a known field but is unlikely to render
          // meaningfully (e.g. complex JSON types). Authors can ignore.
          if (validRefs.length > 0) {
            const NON_TEXT_TYPES = new Set(["table_group", "checklist", "approval", "attachment"]);
            for (const ref of validRefs) {
              const root = ref.split(".")[0]!;
              const f = ((triggerForm.fields as { key?: string; type?: string }[] | null) ?? [])
                .find(x => x.key === root);
              if (f && f.type && NON_TEXT_TYPES.has(f.type)) {
                issues.push({
                  path: "nameTemplate",
                  code: "NAME_TEMPLATE_NON_TEXT_REF",
                  message: `nameTemplate references '{{${ref}}}' which is type '${f.type}' — will render as JSON or empty. Prefer scalar fields (text, number, select, date).`,
                  severity: "warning",
                });
              }
            }
          }
        }
      }
    }
  }

  // 10c. nameParts — every part must resolve to a real source.
  // Same loud-fail semantics as nameTemplate: never let a template publish with
  // a broken ref, because at runtime that ref would silently render as empty
  // and the master record name would be a partial / mis-shaped string.
  if (spec.nameParts && Array.isArray(spec.nameParts.parts)) {
    const parts = extractNamePartsRefs(spec.nameParts);
    const nodeRefSet = new Set(spec.nodes.map((n) => n.ref));
    const triggerNode = spec.nodes.find((n) => n.ref === spec.triggerFormRef);

    // Load every form referenced by the parts (trigger + each stage) in one
    // batch so the validator doesn't N+1 the Form table.
    const formIdsByStage = new Map<string, string>();
    for (const p of parts) {
      if (p.source === "stage") {
        const stageNode = spec.nodes.find((n) => n.ref === p.stageId);
        if (stageNode?.formId) formIdsByStage.set(p.stageId, stageNode.formId);
      }
    }
    const allFormIds = Array.from(new Set<string>([
      ...(triggerNode?.formId ? [triggerNode.formId] : []),
      ...Array.from(formIdsByStage.values()),
    ]));
    const forms = allFormIds.length > 0
      ? await prisma.form.findMany({
          where: { id: { in: allFormIds }, workspaceId },
          select: { id: true, fields: true, slug: true },
        })
      : [];
    const formById = new Map(forms.map((f) => [f.id, f]));
    const fieldKeysOf = (formId: string | undefined): Set<string> => {
      if (!formId) return new Set<string>();
      const f = formById.get(formId);
      if (!f) return new Set<string>();
      const keys = ((f.fields as { key?: unknown }[] | null) ?? [])
        .map((x) => (typeof x.key === "string" ? x.key : ""))
        .filter(Boolean);
      return new Set<string>(keys);
    };

    // Preload the union of ProcessChecklistItem.ids across every checklist node
    // referenced by this template. The picker stores ids (not titles), so each
    // checklist NamePart's itemKey must be a member of this union — otherwise
    // it's a stale ref that would silently render as empty at runtime.
    const namePartChecklistNodes = spec.nodes.filter((n) => n.nodeType === "checklist" && n.processChecklistId);
    const checklistTplIds = [...new Set(namePartChecklistNodes.map((n) => n.processChecklistId!).filter(Boolean))];
    const checklistItemIdsUnion: Set<string> = checklistTplIds.length === 0
      ? new Set<string>()
      : new Set(
          (await prisma.processChecklistItem.findMany({
            where: { templateId: { in: checklistTplIds } },
            select: { id: true },
          })).map((r) => r.id),
        );

    parts.forEach((p, idx) => {
      const path = `nameParts.parts[${idx}]`;
      if (p.source === "trigger") {
        const keys = fieldKeysOf(triggerNode?.formId);
        if (!keys.has(p.fieldKey)) {
          issues.push({
            path, code: "UNKNOWN_NAME_PART_REF",
            message: `nameParts[${idx}] references trigger field '${p.fieldKey}' but the trigger form has no such field. Available: ${[...keys].sort().join(", ") || "(none)"}.`,
            severity: "error",
          });
        }
      } else if (p.source === "stage") {
        if (!nodeRefSet.has(p.stageId)) {
          issues.push({
            path, code: "UNKNOWN_NAME_PART_STAGE",
            message: `nameParts[${idx}] references stage '${p.stageId}' but no node has that ref.`,
            severity: "error",
          });
          return;
        }
        if (p.stageId === spec.triggerFormRef) {
          issues.push({
            path, code: "NAME_PART_STAGE_IS_TRIGGER",
            message: `nameParts[${idx}] references the trigger stage as a 'stage' source. Use source: "trigger" instead.`,
            severity: "warning",
          });
        }
        const stageNode = spec.nodes.find((n) => n.ref === p.stageId);
        const keys = fieldKeysOf(stageNode?.formId);
        if (!keys.has(p.fieldKey)) {
          issues.push({
            path, code: "UNKNOWN_NAME_PART_REF",
            message: `nameParts[${idx}] references field '${p.fieldKey}' on stage '${p.stageId}' but that form has no such field. Available: ${[...keys].sort().join(", ") || "(none)"}.`,
            severity: "error",
          });
        }
      } else if (p.source === "project") {
        if (p.field !== "name" && p.field !== "slug") {
          issues.push({
            path, code: "INVALID_NAME_PART_PROJECT_FIELD",
            message: `nameParts[${idx}] project field must be 'name' or 'slug', got '${(p as { field?: string }).field}'.`,
            severity: "error",
          });
        }
      } else if (p.source === "checklist") {
        // Tightened check: the itemKey must be a valid ProcessChecklistItem.id
        // under one of the template's checklist nodes. (Engine keys checklistCtx
        // by id since the picker stores ids — stable under renames.) Unknown
        // checklist-template ids are already caught by 6c; here we verify
        // membership in the preloaded union of valid item ids.
        if (checklistTplIds.length === 0) {
          issues.push({
            path, code: "NAME_PART_CHECKLIST_WITHOUT_NODE",
            message: `nameParts[${idx}] references checklist item '${p.itemKey}' but the template has no checklist node.`,
            severity: "error",
          });
        } else if (!checklistItemIdsUnion.has(p.itemKey)) {
          issues.push({
            path, code: "VALIDATION",
            message: `Checklist item id '${p.itemKey}' not found in any checklist of this process`,
            severity: "error",
          });
        }
      } else {
        issues.push({
          path, code: "UNKNOWN_NAME_PART_SOURCE",
          message: `nameParts[${idx}] has unknown source '${(p as { source?: string }).source}'.`,
          severity: "error",
        });
      }
    });
  }

  // 10. Edge condition operators must be in the known set.
  // Unknown operators silently evaluate to false at runtime, leaving instances stuck
  // (BLOCKED_NO_TRANSITION). Reject loud at validation time so the author sees the
  // real problem and the valid alternatives.
  const knownList = [...KNOWN_OPERATORS].sort().join(", ");
  spec.edges.forEach((e, i) => {
    const unknowns = findUnknownOperators(e.condition as any, `edges[${i}]/${e.fromRef}->${e.toRef}/condition`);
    for (const u of unknowns) {
      issues.push({
        path: u.path,
        code: "UNKNOWN_OPERATOR",
        message: `Unknown operator '${u.operator}' in edge condition. Valid: ${knownList}.`,
        severity: "error",
      });
    }
  });

  // ── Feature 054 — validate `actions[]` (VAL-1..VAL-7) ─────────────────
  type StageActionDef = {
    id: string;
    sourceStageRef: string;
    targetStageRef?: string;
    actionType: "request" | "review" | "cancel" | "reject" | "complete";
    label?: string;
    labelAr?: string;
    position: number;
  };
  const actions = ((spec as unknown as { actions?: unknown }).actions ?? []) as StageActionDef[];
  if (Array.isArray(actions)) {
    const seenIds = new Set<string>();
    for (const a of actions) {
      const path = `actions/${a.id ?? "?"}`;
      // VAL-6 unique ids
      if (!a.id) {
        issues.push({ path, code: "ACTION_MISSING_ID", message: "Action is missing an id", severity: "error" });
      } else if (seenIds.has(a.id)) {
        issues.push({ path, code: "ACTION_DUPLICATE_ID", message: `Duplicate action id '${a.id}'`, severity: "error" });
      } else {
        seenIds.add(a.id);
      }
      // VAL-1 source ref exists
      if (!nodeRefs.has(a.sourceStageRef)) {
        issues.push({ path, code: "ACTION_BAD_SOURCE", message: `Action sourceStageRef '${a.sourceStageRef}' not found in nodes`, severity: "error" });
      }
      // VAL-2 target ref exists for request/review
      if ((a.actionType === "request" || a.actionType === "review")) {
        if (!a.targetStageRef) {
          issues.push({ path, code: "ACTION_MISSING_TARGET", message: `Action '${a.actionType}' requires targetStageRef`, severity: "error" });
        } else if (!nodeRefs.has(a.targetStageRef)) {
          issues.push({ path, code: "ACTION_BAD_TARGET", message: `Action targetStageRef '${a.targetStageRef}' not found in nodes`, severity: "error" });
        }
      }
      // VAL-3 every request has a forward edge
      if (a.actionType === "request" && a.targetStageRef && nodeRefs.has(a.sourceStageRef) && nodeRefs.has(a.targetStageRef)) {
        const hasFwd = spec.edges.some((e) => e.kind === "forward" && e.fromRef === a.sourceStageRef && e.toRef === a.targetStageRef);
        if (!hasFwd) {
          issues.push({ path, code: "ACTION_NO_FORWARD_EDGE", message: `Request action ${a.sourceStageRef}→${a.targetStageRef} has no matching forward edge`, severity: "error" });
        }
      }
      // VAL-4 every review has a back edge
      if (a.actionType === "review" && a.targetStageRef && nodeRefs.has(a.sourceStageRef) && nodeRefs.has(a.targetStageRef)) {
        const hasBack = spec.edges.some((e) => e.kind === "back" && e.fromRef === a.sourceStageRef && e.toRef === a.targetStageRef);
        if (!hasBack) {
          issues.push({ path, code: "ACTION_NO_BACK_EDGE", message: `Review action ${a.sourceStageRef}→${a.targetStageRef} has no matching back edge`, severity: "error" });
        }
      }
      // VAL-5 no review on trigger stage
      if (a.actionType === "review" && a.sourceStageRef === spec.triggerFormRef) {
        issues.push({ path, code: "ACTION_REVIEW_ON_TRIGGER", message: `Review action cannot be placed on the trigger stage (no previous step)`, severity: "error" });
      }
      // VAL-7 label length
      if (a.label && a.label.length > 100) {
        issues.push({ path, code: "ACTION_LABEL_TOO_LONG", message: `Action label exceeds 100 chars`, severity: "error" });
      }
      if (a.labelAr && a.labelAr.length > 100) {
        issues.push({ path, code: "ACTION_LABEL_AR_TOO_LONG", message: `Action labelAr exceeds 100 chars`, severity: "error" });
      }
    }
  }

  return issues;
}
