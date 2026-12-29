/**
 * Surgical CRUD for form sub-elements: layout blocks, cascade rules,
 * conditional rules, table group subfields, checklist items, approval steps.
 *
 * All operations work on Form.fields / Form.layout JSON columns.
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import type { ServiceResult } from "../lib/service-result.js";
import { evaluateRule } from "../lib/form-conditions.js";
import { refuseForeignSources } from "./option-source.service.js";

// ─── Shared helpers ─────────────────────────────────────────

type LayoutBlock = {
  id: string;
  type: "section" | "divider" | "richtext" | "pagebreak";
  label?: string;
  labelAr?: string;
  description?: string;
  descriptionAr?: string;
  icon?: string;
  slug?: string;
  ownerRole?: string;
  visibilityRule?: unknown;
  position: number;
};

type FormField = {
  key: string;
  type: string;
  label: string;
  labelAr?: string;
  placeholder?: string;
  placeholderAr?: string;
  helperText?: string;
  helperTextAr?: string;
  required: boolean;
  options?: string[];
  optionsAr?: string[];
  optionSourceId?: string;
  cascadeRules?: CascadeRule[];
  visibilityRule?: ConditionRule;
  requiredRule?: ConditionRule;
  validationRule?: { rule: ConditionRule; regex?: string; message?: string; messageAr?: string };
  disableRule?: ConditionRule;
  columnSpan?: number;
  sectionId?: string;
  tableGroupConfig?: TableGroupConfig;
  checklistConfig?: ChecklistConfig;
  approvalConfig?: ApprovalConfig;
};

type CascadeRule = {
  parentFieldKey: string;
  filterColumn: string;
  operator: string;
  emptyParentBehavior: string;
};

type ConditionRule = {
  conditions: { field: string; operator: string; value: unknown }[];
  logic: string;
};

type TableGroupConfig = {
  subFields: { key: string; type: string; label: string; labelAr?: string; required?: boolean; options?: string[]; optionSourceId?: string; maxLength?: number }[];
  minRows: number;
  maxRows: number;
  defaultRows: number;
  reorderable: boolean;
  allowAddRemove?: boolean;
  rowLabelTemplate?: string;
  childTableId?: string;
};

type ChecklistConfig = {
  items: { label: string; labelAr?: string; mandatory: boolean; owner?: string; conditionalExpression?: string }[];
  blockSubmitUntilComplete: boolean;
};

type ApprovalConfig = {
  ownerFieldKey?: string;
  ownerRole?: string;
  ownerUserId?: string;
  actions: string[];
  locksSection?: string;
  clearsOnReject?: string[];
};

async function loadForm(prisma: PrismaClient, formId: string) {
  const form = await prisma.form.findUnique({ where: { id: formId } });
  if (!form || form.deletedAt) return null;
  return form;
}

async function saveFormFields(prisma: PrismaClient, formId: string, fields: FormField[]) {
  await prisma.form.update({ where: { id: formId }, data: { fields: fields as unknown as Prisma.InputJsonValue } });
}

async function saveFormLayout(prisma: PrismaClient, formId: string, layout: LayoutBlock[]) {
  await prisma.form.update({ where: { id: formId }, data: { layout: layout as unknown as Prisma.InputJsonValue } });
}

function generateId(): string {
  return Math.random().toString(36).substring(2, 10);
}

// ═══════════════════════════════════════════════════════════════
// §1 — Layout / Section CRUD
// ═══════════════════════════════════════════════════════════════

export async function addSection(
  prisma: PrismaClient,
  formId: string,
  input: { slug?: string; label: string; labelAr?: string; description?: string; descriptionAr?: string; icon?: string; ownerRole?: string; position?: number },
): Promise<ServiceResult<{ blockId: string }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const layout = form.layout as LayoutBlock[];
  const block: LayoutBlock = {
    id: generateId(),
    type: "section",
    label: input.label,
    labelAr: input.labelAr,
    description: input.description,
    descriptionAr: input.descriptionAr,
    icon: input.icon,
    slug: input.slug ?? generateId(),
    ownerRole: input.ownerRole,
    position: input.position ?? layout.length,
  };

  layout.push(block);
  layout.sort((a, b) => a.position - b.position);
  await saveFormLayout(prisma, formId, layout);
  return { data: { blockId: block.id } };
}

export async function updateSection(
  prisma: PrismaClient,
  formId: string,
  blockId: string,
  updates: Partial<Pick<LayoutBlock, "label" | "labelAr" | "description" | "descriptionAr" | "icon" | "ownerRole" | "position" | "visibilityRule">>,
): Promise<ServiceResult<{ updated: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const layout = form.layout as LayoutBlock[];
  const idx = layout.findIndex(b => b.id === blockId);
  if (idx === -1) return { error: "NOT_FOUND", message: "Block not found" };

  Object.assign(layout[idx]!, updates);
  layout.sort((a, b) => a.position - b.position);
  await saveFormLayout(prisma, formId, layout);
  return { data: { updated: true } };
}

export async function deleteSection(
  prisma: PrismaClient,
  formId: string,
  blockId: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const layout = form.layout as LayoutBlock[];
  const fields = form.fields as FormField[];

  // A blockId in the URL must exist on THIS form (§2 item 4): a member
  // deleting an id that belongs to another workspace's form gets the same
  // 404 as a missing block, and a silent no-op would leave the delete
  // unaccounted for.
  const idx = layout.findIndex(b => b.id === blockId);
  if (idx === -1) return { error: "NOT_FOUND", message: "Block not found" };
  const block = layout[idx]!;

  // Check for fields assigned to this section
  const assignedFields = fields.filter(f => f.sectionId === block.id || f.sectionId === block.slug);
  if (assignedFields.length > 0) {
    return { error: "BAD_REQUEST", message: `Section has ${assignedFields.length} field(s) assigned. Re-parent or delete them first.` };
  }

  const filtered = layout.filter(b => b.id !== blockId);
  // Reindex positions
  filtered.forEach((b, i) => { b.position = i; });
  await saveFormLayout(prisma, formId, filtered);
  return { data: { deleted: true } };
}

export async function reorderSections(
  prisma: PrismaClient,
  formId: string,
  blockIds: string[],
): Promise<ServiceResult<{ reordered: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const layout = form.layout as LayoutBlock[];
  const blockMap = new Map(layout.map(b => [b.id, b]));
  const reordered: LayoutBlock[] = [];
  let pos = 0;
  for (const id of blockIds) {
    const b = blockMap.get(id);
    if (b) { b.position = pos++; reordered.push(b); }
  }
  // Append anything not in the list
  for (const b of layout) {
    if (!blockIds.includes(b.id)) { b.position = pos++; reordered.push(b); }
  }

  await saveFormLayout(prisma, formId, reordered);
  return { data: { reordered: true } };
}

export async function addPageBreak(
  prisma: PrismaClient,
  formId: string,
  afterPosition: number,
): Promise<ServiceResult<{ blockId: string }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const layout = form.layout as LayoutBlock[];
  const block: LayoutBlock = {
    id: generateId(),
    type: "pagebreak",
    position: afterPosition + 0.5, // Will be re-indexed
  };
  layout.push(block);
  layout.sort((a, b) => a.position - b.position);
  layout.forEach((b, i) => { b.position = i; });
  await saveFormLayout(prisma, formId, layout);
  return { data: { blockId: block.id } };
}

export async function addRichTextBlock(
  prisma: PrismaClient,
  formId: string,
  input: { content: string; contentAr?: string; variant?: string; position?: number },
): Promise<ServiceResult<{ blockId: string }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const layout = form.layout as LayoutBlock[];
  const block: LayoutBlock = {
    id: generateId(),
    type: "richtext",
    label: input.content,
    labelAr: input.contentAr,
    description: input.variant ?? "plain", // Store variant in description
    position: input.position ?? layout.length,
  };
  layout.push(block);
  layout.sort((a, b) => a.position - b.position);
  layout.forEach((b, i) => { b.position = i; });
  await saveFormLayout(prisma, formId, layout);
  return { data: { blockId: block.id } };
}

export async function addDivider(
  prisma: PrismaClient,
  formId: string,
  position?: number,
): Promise<ServiceResult<{ blockId: string }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const layout = form.layout as LayoutBlock[];
  const block: LayoutBlock = {
    id: generateId(),
    type: "divider",
    position: position ?? layout.length,
  };
  layout.push(block);
  layout.sort((a, b) => a.position - b.position);
  layout.forEach((b, i) => { b.position = i; });
  await saveFormLayout(prisma, formId, layout);
  return { data: { blockId: block.id } };
}

export async function setColumnLayout(
  prisma: PrismaClient,
  formId: string,
  fieldKeys: string[],
  columns: 2 | 3,
): Promise<ServiceResult<{ updated: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  // Convert logical columns to grid spans in a 6-column grid:
  // 2 columns = each field spans 3 cells (half), 3 columns = each spans 2 cells (third)
  const gridSpan = columns === 2 ? 3 : 2;
  for (const key of fieldKeys) {
    const f = fields.find(ff => ff.key === key);
    if (f) f.columnSpan = gridSpan;
  }
  await saveFormFields(prisma, formId, fields);
  return { data: { updated: true } };
}

export async function setSectionVisibility(
  prisma: PrismaClient,
  formId: string,
  sectionId: string,
  rule: ConditionRule | null,
): Promise<ServiceResult<{ updated: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const layout = form.layout as LayoutBlock[];
  const block = layout.find(b => b.id === sectionId || b.slug === sectionId);
  if (!block) return { error: "NOT_FOUND", message: "Section not found" };

  block.visibilityRule = rule ?? undefined;
  await saveFormLayout(prisma, formId, layout);
  return { data: { updated: true } };
}

// ═══════════════════════════════════════════════════════════════
// §2 — Cascade Rule CRUD
// ═══════════════════════════════════════════════════════════════

export async function setCascadeRule(
  prisma: PrismaClient,
  formId: string,
  childFieldKey: string,
  rule: CascadeRule,
): Promise<ServiceResult<{ set: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const child = fields.find(f => f.key === childFieldKey);
  if (!child) return { error: "NOT_FOUND", message: `Field '${childFieldKey}' not found` };

  // Check parent exists
  if (!fields.some(f => f.key === rule.parentFieldKey)) {
    return { error: "BAD_REQUEST", message: `Parent field '${rule.parentFieldKey}' not found` };
  }

  // Cycle detection: walk up the cascade chain
  const visited = new Set<string>([childFieldKey]);
  let cursor = rule.parentFieldKey;
  while (cursor) {
    if (visited.has(cursor)) return { error: "BAD_REQUEST", message: `Cascade cycle detected: ${childFieldKey} → ${cursor}` };
    visited.add(cursor);
    const parent = fields.find(f => f.key === cursor);
    const parentCascade = parent?.cascadeRules?.[0];
    cursor = parentCascade?.parentFieldKey ?? "";
  }

  if (!child.cascadeRules) child.cascadeRules = [];
  // Replace existing rule for same parent, or add
  const existIdx = child.cascadeRules.findIndex(r => r.parentFieldKey === rule.parentFieldKey);
  if (existIdx >= 0) child.cascadeRules[existIdx] = rule;
  else child.cascadeRules.push(rule);

  await saveFormFields(prisma, formId, fields);
  return { data: { set: true } };
}

export async function removeCascadeRule(
  prisma: PrismaClient,
  formId: string,
  childFieldKey: string,
  parentFieldKey: string,
): Promise<ServiceResult<{ removed: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const child = fields.find(f => f.key === childFieldKey);
  if (!child) return { error: "NOT_FOUND", message: `Field '${childFieldKey}' not found` };

  if (child.cascadeRules) {
    child.cascadeRules = child.cascadeRules.filter(r => r.parentFieldKey !== parentFieldKey);
  }

  await saveFormFields(prisma, formId, fields);
  return { data: { removed: true } };
}

export async function listCascadeRules(
  prisma: PrismaClient,
  formId: string,
): Promise<ServiceResult<{ fieldKey: string; rules: CascadeRule[] }[]>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const result = fields
    .filter(f => f.cascadeRules && f.cascadeRules.length > 0)
    .map(f => ({ fieldKey: f.key, rules: f.cascadeRules! }));

  return { data: result };
}

export async function testCascade(
  prisma: PrismaClient,
  formId: string,
  childFieldKey: string,
  parentValues: Record<string, unknown>,
): Promise<ServiceResult<{ optionsFiltered: boolean; parentValues: Record<string, unknown> }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const child = fields.find(f => f.key === childFieldKey);
  if (!child) return { error: "NOT_FOUND", message: `Field '${childFieldKey}' not found` };

  // Check if any parent has a value
  const hasParentValues = child.cascadeRules?.some(r => {
    const pv = parentValues[r.parentFieldKey];
    return pv !== undefined && pv !== null && pv !== "";
  }) ?? false;

  return { data: { optionsFiltered: hasParentValues, parentValues } };
}

// ═══════════════════════════════════════════════════════════════
// §3 — Conditional Rule CRUD
// ═══════════════════════════════════════════════════════════════

type RuleType = "visibilityRule" | "requiredRule" | "disableRule" | "validationRule";

export async function addConditionalRule(
  prisma: PrismaClient,
  formId: string,
  target: string, // "field:<key>" or "section:<id>"
  ruleType: string, // "visible_when" | "required_when" | "disabled_when" | "valid_when"
  rule: ConditionRule,
  message?: string,
): Promise<ServiceResult<{ set: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const ruleMap: Record<string, RuleType> = {
    visible_when: "visibilityRule",
    required_when: "requiredRule",
    disabled_when: "disableRule",
    valid_when: "validationRule",
  };
  const ruleKey = ruleMap[ruleType];
  if (!ruleKey) return { error: "BAD_REQUEST", message: `Unknown rule type '${ruleType}'` };

  if (target.startsWith("section:")) {
    const sectionId = target.slice(8);
    const r = await setSectionVisibility(prisma, formId, sectionId, rule);
    if ("error" in r) return r;
    return { data: { set: true } };
  }

  // Field target
  const fieldKey = target.startsWith("field:") ? target.slice(6) : target;
  const fields = form.fields as FormField[];
  const field = fields.find(f => f.key === fieldKey);
  if (!field) return { error: "NOT_FOUND", message: `Field '${fieldKey}' not found` };

  if (ruleKey === "validationRule") {
    field.validationRule = { rule, message };
  } else {
    (field as any)[ruleKey] = rule;
  }

  await saveFormFields(prisma, formId, fields);
  return { data: { set: true } };
}

export async function removeConditionalRule(
  prisma: PrismaClient,
  formId: string,
  target: string,
  ruleType: string,
): Promise<ServiceResult<{ removed: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const ruleMap: Record<string, RuleType> = {
    visible_when: "visibilityRule",
    required_when: "requiredRule",
    disabled_when: "disableRule",
    valid_when: "validationRule",
  };
  const ruleKey = ruleMap[ruleType];
  if (!ruleKey) return { error: "BAD_REQUEST", message: `Unknown rule type '${ruleType}'` };

  if (target.startsWith("section:")) {
    const r = await setSectionVisibility(prisma, formId, target.slice(8), null);
    if ("error" in r) return r;
    return { data: { removed: true } };
  }

  const fieldKey = target.startsWith("field:") ? target.slice(6) : target;
  const fields = form.fields as FormField[];
  const field = fields.find(f => f.key === fieldKey);
  if (!field) return { error: "NOT_FOUND", message: `Field '${fieldKey}' not found` };

  (field as any)[ruleKey] = undefined;
  await saveFormFields(prisma, formId, fields);
  return { data: { removed: true } };
}

export async function listConditionalRules(
  prisma: PrismaClient,
  formId: string,
): Promise<ServiceResult<{ target: string; ruleType: string; rule: unknown }[]>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const rules: { target: string; ruleType: string; rule: unknown }[] = [];
  const fields = form.fields as FormField[];
  const layout = form.layout as LayoutBlock[];

  for (const f of fields) {
    if (f.visibilityRule) rules.push({ target: `field:${f.key}`, ruleType: "visible_when", rule: f.visibilityRule });
    if (f.requiredRule) rules.push({ target: `field:${f.key}`, ruleType: "required_when", rule: f.requiredRule });
    if (f.disableRule) rules.push({ target: `field:${f.key}`, ruleType: "disabled_when", rule: f.disableRule });
    if (f.validationRule) rules.push({ target: `field:${f.key}`, ruleType: "valid_when", rule: f.validationRule });
  }

  for (const b of layout) {
    if (b.visibilityRule) rules.push({ target: `section:${b.slug ?? b.id}`, ruleType: "visible_when", rule: b.visibilityRule });
  }

  return { data: rules };
}

export async function testExpression(
  _prisma: PrismaClient,
  rule: ConditionRule,
  values: Record<string, unknown>,
): Promise<ServiceResult<{ result: boolean }>> {
  const result = evaluateRule(rule as any, values);
  return { data: { result } };
}

// ═══════════════════════════════════════════════════════════════
// §4 — Table Group Subfield CRUD
// ═══════════════════════════════════════════════════════════════

export async function addTableGroupSubfield(
  prisma: PrismaClient,
  formId: string,
  groupFieldKey: string,
  subfield: { key: string; type: string; label: string; labelAr?: string; required?: boolean; options?: string[]; optionSourceId?: string; maxLength?: number },
): Promise<ServiceResult<{ added: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const group = fields.find(f => f.key === groupFieldKey && f.type === "table_group");
  if (!group) return { error: "NOT_FOUND", message: `Table group '${groupFieldKey}' not found` };
  if (!group.tableGroupConfig) return { error: "BAD_REQUEST", message: "Field is not configured as table group" };

  if (group.tableGroupConfig.subFields.some(sf => sf.key === subfield.key)) {
    return { error: "BAD_REQUEST", message: `Subfield key '${subfield.key}' already exists` };
  }
  const foreign = await refuseForeignSources(prisma, form.workspaceId, subfield, fields);
  if (foreign) return foreign;

  group.tableGroupConfig.subFields.push(subfield);
  await saveFormFields(prisma, formId, fields);
  return { data: { added: true } };
}

export async function updateTableGroupSubfield(
  prisma: PrismaClient,
  formId: string,
  groupFieldKey: string,
  subfieldKey: string,
  updates: Partial<{ label: string; labelAr: string; required: boolean; options: string[]; optionSourceId: string; maxLength: number }>,
): Promise<ServiceResult<{ updated: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const group = fields.find(f => f.key === groupFieldKey && f.type === "table_group");
  if (!group?.tableGroupConfig) return { error: "NOT_FOUND", message: `Table group '${groupFieldKey}' not found` };

  const sf = group.tableGroupConfig.subFields.find(s => s.key === subfieldKey);
  if (!sf) return { error: "NOT_FOUND", message: `Subfield '${subfieldKey}' not found` };

  Object.assign(sf, updates);
  await saveFormFields(prisma, formId, fields);
  return { data: { updated: true } };
}

export async function deleteTableGroupSubfield(
  prisma: PrismaClient,
  formId: string,
  groupFieldKey: string,
  subfieldKey: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const group = fields.find(f => f.key === groupFieldKey && f.type === "table_group");
  if (!group?.tableGroupConfig) return { error: "NOT_FOUND", message: `Table group '${groupFieldKey}' not found` };

  group.tableGroupConfig.subFields = group.tableGroupConfig.subFields.filter(s => s.key !== subfieldKey);
  await saveFormFields(prisma, formId, fields);
  return { data: { deleted: true } };
}

export async function updateTableGroupConfig(
  prisma: PrismaClient,
  formId: string,
  groupFieldKey: string,
  updates: Partial<Pick<TableGroupConfig, "minRows" | "maxRows" | "defaultRows" | "reorderable" | "allowAddRemove" | "rowLabelTemplate">>,
): Promise<ServiceResult<{ updated: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const group = fields.find(f => f.key === groupFieldKey && f.type === "table_group");
  if (!group?.tableGroupConfig) return { error: "NOT_FOUND", message: `Table group '${groupFieldKey}' not found` };

  Object.assign(group.tableGroupConfig, updates);
  await saveFormFields(prisma, formId, fields);
  return { data: { updated: true } };
}

// ═══════════════════════════════════════════════════════════════
// §5 — Checklist Item CRUD
// ═══════════════════════════════════════════════════════════════

export async function addChecklistItem(
  prisma: PrismaClient,
  formId: string,
  checklistFieldKey: string,
  item: { label: string; labelAr?: string; mandatory: boolean; owner?: string; conditionalExpression?: string },
): Promise<ServiceResult<{ added: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const checklist = fields.find(f => f.key === checklistFieldKey && f.type === "checklist");
  if (!checklist) return { error: "NOT_FOUND", message: `Checklist '${checklistFieldKey}' not found` };
  if (!checklist.checklistConfig) checklist.checklistConfig = { items: [], blockSubmitUntilComplete: false };

  checklist.checklistConfig.items.push(item);
  await saveFormFields(prisma, formId, fields);
  return { data: { added: true } };
}

export async function updateChecklistItem(
  prisma: PrismaClient,
  formId: string,
  checklistFieldKey: string,
  itemIndex: number,
  updates: Partial<{ label: string; labelAr: string; mandatory: boolean; owner: string; conditionalExpression: string }>,
): Promise<ServiceResult<{ updated: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const checklist = fields.find(f => f.key === checklistFieldKey && f.type === "checklist");
  if (!checklist?.checklistConfig) return { error: "NOT_FOUND", message: `Checklist '${checklistFieldKey}' not found` };
  if (itemIndex < 0 || itemIndex >= checklist.checklistConfig.items.length) {
    return { error: "BAD_REQUEST", message: "Item index out of range" };
  }

  Object.assign(checklist.checklistConfig.items[itemIndex]!, updates);
  await saveFormFields(prisma, formId, fields);
  return { data: { updated: true } };
}

export async function reorderChecklistItems(
  prisma: PrismaClient,
  formId: string,
  checklistFieldKey: string,
  newOrder: number[],
): Promise<ServiceResult<{ reordered: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const checklist = fields.find(f => f.key === checklistFieldKey && f.type === "checklist");
  if (!checklist?.checklistConfig) return { error: "NOT_FOUND", message: `Checklist '${checklistFieldKey}' not found` };

  const items = checklist.checklistConfig.items;
  const reordered = newOrder.filter(i => i >= 0 && i < items.length).map(i => items[i]!);
  checklist.checklistConfig.items = reordered;

  await saveFormFields(prisma, formId, fields);
  return { data: { reordered: true } };
}

export async function deleteChecklistItem(
  prisma: PrismaClient,
  formId: string,
  checklistFieldKey: string,
  itemIndex: number,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const checklist = fields.find(f => f.key === checklistFieldKey && f.type === "checklist");
  if (!checklist?.checklistConfig) return { error: "NOT_FOUND", message: `Checklist '${checklistFieldKey}' not found` };
  if (itemIndex < 0 || itemIndex >= checklist.checklistConfig.items.length) {
    return { error: "BAD_REQUEST", message: "Item index out of range" };
  }

  checklist.checklistConfig.items.splice(itemIndex, 1);
  await saveFormFields(prisma, formId, fields);
  return { data: { deleted: true } };
}

// ═══════════════════════════════════════════════════════════════
// §6 — Approval Step CRUD
// ═══════════════════════════════════════════════════════════════

export async function addApprovalStep(
  prisma: PrismaClient,
  formId: string,
  input: {
    slug: string;
    label?: string;
    labelAr?: string;
    afterSection: string;
    approver: string; // role, userId, or "$field.<key>"
    actionsAllowed: string[];
    locksOnApprove?: string[];
    clearsOnReject?: string[];
  },
): Promise<ServiceResult<{ fieldKey: string }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  if (fields.some(f => f.key === input.slug)) {
    return { error: "BAD_REQUEST", message: `Field key '${input.slug}' already exists` };
  }

  // Parse approver
  const config: ApprovalConfig = {
    actions: input.actionsAllowed,
    locksSection: input.locksOnApprove?.join(","),
    clearsOnReject: input.clearsOnReject,
  };
  if (input.approver.startsWith("$field.")) {
    config.ownerFieldKey = input.approver.slice(7);
  } else if (input.approver.startsWith("role:")) {
    config.ownerRole = input.approver.slice(5);
  } else {
    config.ownerUserId = input.approver;
  }

  const field: FormField = {
    key: input.slug,
    type: "approval",
    label: input.label ?? `Approval: ${input.afterSection}`,
    labelAr: input.labelAr,
    required: false,
    sectionId: input.afterSection,
    approvalConfig: config,
  };

  fields.push(field);
  await saveFormFields(prisma, formId, fields);
  return { data: { fieldKey: input.slug } };
}

export async function updateApprovalStep(
  prisma: PrismaClient,
  formId: string,
  fieldKey: string,
  updates: Partial<{
    approver: string;
    actionsAllowed: string[];
    locksOnApprove: string[];
    clearsOnReject: string[];
    label: string;
    labelAr: string;
  }>,
): Promise<ServiceResult<{ updated: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const field = fields.find(f => f.key === fieldKey && f.type === "approval");
  if (!field) return { error: "NOT_FOUND", message: `Approval step '${fieldKey}' not found` };

  if (!field.approvalConfig) field.approvalConfig = { actions: ["approve", "reject"] };

  if (updates.approver) {
    if (updates.approver.startsWith("$field.")) {
      field.approvalConfig.ownerFieldKey = updates.approver.slice(7);
      field.approvalConfig.ownerRole = undefined;
      field.approvalConfig.ownerUserId = undefined;
    } else if (updates.approver.startsWith("role:")) {
      field.approvalConfig.ownerRole = updates.approver.slice(5);
      field.approvalConfig.ownerFieldKey = undefined;
      field.approvalConfig.ownerUserId = undefined;
    } else {
      field.approvalConfig.ownerUserId = updates.approver;
      field.approvalConfig.ownerFieldKey = undefined;
      field.approvalConfig.ownerRole = undefined;
    }
  }
  if (updates.actionsAllowed) field.approvalConfig.actions = updates.actionsAllowed;
  if (updates.locksOnApprove) field.approvalConfig.locksSection = updates.locksOnApprove.join(",");
  if (updates.clearsOnReject) field.approvalConfig.clearsOnReject = updates.clearsOnReject;
  if (updates.label) field.label = updates.label;
  if (updates.labelAr) field.labelAr = updates.labelAr;

  await saveFormFields(prisma, formId, fields);
  return { data: { updated: true } };
}

export async function deleteApprovalStep(
  prisma: PrismaClient,
  formId: string,
  fieldKey: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const idx = fields.findIndex(f => f.key === fieldKey && f.type === "approval");
  if (idx === -1) return { error: "NOT_FOUND", message: `Approval step '${fieldKey}' not found` };

  fields.splice(idx, 1);
  await saveFormFields(prisma, formId, fields);
  return { data: { deleted: true } };
}

// ═══════════════════════════════════════════════════════════════
// §7 — Bilingual Translation Tools
// ═══════════════════════════════════════════════════════════════

export async function getTranslationCoverage(
  prisma: PrismaClient,
  formId: string,
): Promise<ServiceResult<{ total: number; translated: number; missing: { type: string; key: string; field: string }[] }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const layout = form.layout as LayoutBlock[];
  const missing: { type: string; key: string; field: string }[] = [];
  let total = 0;
  let translated = 0;

  for (const f of fields) {
    // Label
    total++;
    if (f.labelAr) translated++; else missing.push({ type: "field_label", key: f.key, field: "labelAr" });
    // Placeholder
    if (f.placeholder) {
      total++;
      if (f.placeholderAr) translated++; else missing.push({ type: "field_placeholder", key: f.key, field: "placeholderAr" });
    }
    // Helper text
    if (f.helperText) {
      total++;
      if (f.helperTextAr) translated++; else missing.push({ type: "field_helperText", key: f.key, field: "helperTextAr" });
    }
    // Table group subfield labels
    if (f.tableGroupConfig?.subFields) {
      for (const sf of f.tableGroupConfig.subFields) {
        total++;
        if (sf.labelAr) translated++; else missing.push({ type: "subfield_label", key: `${f.key}.${sf.key}`, field: "labelAr" });
      }
    }
    // Checklist item labels
    if (f.checklistConfig?.items) {
      for (let i = 0; i < f.checklistConfig.items.length; i++) {
        total++;
        if (f.checklistConfig.items[i]!.labelAr) translated++;
        else missing.push({ type: "checklist_item", key: `${f.key}[${i}]`, field: "labelAr" });
      }
    }
    // Static option labels (select / multi_select). Dynamic option-source
    // options are translated on the source itself, not here.
    if ((f.type === "select" || f.type === "multi_select") && !f.optionSourceId && f.options) {
      for (let i = 0; i < f.options.length; i++) {
        total++;
        if (f.optionsAr?.[i]) translated++;
        else missing.push({ type: "option_label", key: f.key, field: `optionsAr[${i}]` });
      }
    }
  }

  for (const b of layout) {
    if (b.label) {
      total++;
      if (b.labelAr) translated++; else missing.push({ type: "section_label", key: b.slug ?? b.id, field: "labelAr" });
    }
    if (b.description) {
      total++;
      if (b.descriptionAr) translated++; else missing.push({ type: "section_description", key: b.slug ?? b.id, field: "descriptionAr" });
    }
  }

  return { data: { total, translated, missing } };
}

export async function bulkImportTranslations(
  prisma: PrismaClient,
  formId: string,
  translations: { key: string; field: string; value: string }[],
): Promise<ServiceResult<{ imported: number }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const layout = form.layout as LayoutBlock[];
  let imported = 0;

  for (const t of translations) {
    // Check if it's a field translation
    const field = fields.find(f => f.key === t.key);
    if (field) {
      // Indexed array attributes like `optionsAr[2]` write into the array
      // element (index-aligned with `options`), padding earlier holes with "".
      const arr = t.field.match(/^([A-Za-z]+)\[(\d+)\]$/);
      if (arr) {
        const name = arr[1]!; const idx = Number(arr[2]);
        const list = Array.isArray((field as any)[name]) ? ((field as any)[name] as unknown[]) : [];
        while (list.length <= idx) list.push("");
        list[idx] = t.value;
        (field as any)[name] = list;
      } else {
        (field as any)[t.field] = t.value;
      }
      imported++;
      continue;
    }

    // Check subfield (key = "group.subfield")
    if (t.key.includes(".")) {
      const [groupKey, sfKey] = t.key.split(".");
      const group = fields.find(f => f.key === groupKey);
      if (group?.tableGroupConfig) {
        const sf = group.tableGroupConfig.subFields.find(s => s.key === sfKey);
        if (sf) { (sf as any)[t.field] = t.value; imported++; continue; }
      }
    }

    // Check checklist item (key = "field[index]")
    const checklistMatch = t.key.match(/^(.+)\[(\d+)\]$/);
    if (checklistMatch) {
      const [, clKey, idxStr] = checklistMatch;
      const cl = fields.find(f => f.key === clKey);
      if (cl?.checklistConfig?.items[Number(idxStr)]) {
        (cl.checklistConfig.items[Number(idxStr)] as any)[t.field] = t.value;
        imported++;
        continue;
      }
    }

    // Check layout block
    const block = layout.find(b => (b.slug ?? b.id) === t.key);
    if (block) {
      (block as any)[t.field] = t.value;
      imported++;
    }
  }

  await saveFormFields(prisma, formId, fields);
  await saveFormLayout(prisma, formId, layout);
  return { data: { imported } };
}

export async function exportTranslations(
  prisma: PrismaClient,
  formId: string,
): Promise<ServiceResult<{ translations: { key: string; field: string; en: string; ar: string }[] }>> {
  const form = await loadForm(prisma, formId);
  if (!form) return { error: "NOT_FOUND", message: "Form not found" };

  const fields = form.fields as FormField[];
  const layout = form.layout as LayoutBlock[];
  const translations: { key: string; field: string; en: string; ar: string }[] = [];

  for (const f of fields) {
    translations.push({ key: f.key, field: "label", en: f.label, ar: f.labelAr ?? "" });
    if (f.placeholder) translations.push({ key: f.key, field: "placeholder", en: f.placeholder, ar: f.placeholderAr ?? "" });
    if (f.helperText) translations.push({ key: f.key, field: "helperText", en: f.helperText, ar: f.helperTextAr ?? "" });
    if (f.tableGroupConfig?.subFields) {
      for (const sf of f.tableGroupConfig.subFields) {
        translations.push({ key: `${f.key}.${sf.key}`, field: "label", en: sf.label, ar: sf.labelAr ?? "" });
      }
    }
    if (f.checklistConfig?.items) {
      f.checklistConfig.items.forEach((item, i) => {
        translations.push({ key: `${f.key}[${i}]`, field: "label", en: item.label, ar: item.labelAr ?? "" });
      });
    }
    // Static option labels — one translatable unit per option, index-aligned.
    if ((f.type === "select" || f.type === "multi_select") && !f.optionSourceId && f.options) {
      f.options.forEach((opt, i) => {
        translations.push({ key: f.key, field: `optionsAr[${i}]`, en: opt, ar: f.optionsAr?.[i] ?? "" });
      });
    }
  }

  for (const b of layout) {
    if (b.label) translations.push({ key: b.slug ?? b.id, field: "label", en: b.label, ar: b.labelAr ?? "" });
    if (b.description) translations.push({ key: b.slug ?? b.id, field: "description", en: b.description, ar: b.descriptionAr ?? "" });
  }

  return { data: { translations } };
}
