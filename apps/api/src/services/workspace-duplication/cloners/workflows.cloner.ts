import type { Prisma, Workflow } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import type { ClonerModule, DuplicateRequest, DuplicationReport, IdRegistry } from "../types.js";
import { cloners } from "../run.js";
import { writeWorkflowDefinition } from "../../workflow/definition.service.js";

// Workflow + WorkflowRule (spec 080, T018, delta 04a point 4).
//
// Each source workflow is copied on its own. Its rules are read, parsed, and every id
// they name is remapped through the duplication registry. Then the copy goes through
// `writeWorkflowDefinition`, so it is checked exactly as a save is.
//
// What the copy does:
//   - the copy is owned by the person duplicating, and it is off, with every rule off;
//   - a member the target workspace does not have is dropped from the rule (recorded
//     in the report); a member field left empty is saved empty, and if the catalogue
//     refuses that, the workflow is skipped with that reason;
//   - an id with no mapping (its kind was not copied, or it is in another workspace)
//     skips the workflow, with the reason recorded in the report;
//   - a workflow the save refuses after remapping is skipped the same way. Nothing is
//     half-copied: a refused copy is deleted before the next workflow starts.
//
// A skip never aborts the duplication. The report carries each skip as a droppedLinks
// entry with linkType "workflow", and each dropped member as "workflow_member".
//
// Order: this cloner runs after the cloners that map projects, sections, tables,
// fields, records and pages (register-cloners.ts). The tags, custom fields and forms
// it names are mapped only when a cloner that registers them has run.

type Rule = workflowV2.RuleInput;
type Step = workflowV2.Step;
type FieldDescriptor = workflowV2.FieldDescriptor;

/** A reference the copy cannot map. Caught per workflow: the workflow is skipped with this message. */
class Unmappable extends Error {}

type Remap = {
  registry: IdRegistry;
  /** The copy's active members among the user ids the rules name. Null while the ids are being gathered. */
  members: Set<string> | null;
  /** The user ids the rules name, collected by the gathering pass. */
  gathered: Set<string>;
  /** Members dropped from the rules, for the report. */
  dropped: string[];
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isActionType(value: string): value is workflowV2.ActionType {
  return (workflowV2.ACTION_TYPES as readonly string[]).includes(value);
}

/** Field kinds whose values are ids of rows this duplication copies. */
const ID_KINDS: ReadonlySet<string> = new Set([
  "project",
  "section",
  "space",
  "spaceField",
  "form",
  "table",
  "tableField",
  "record",
  "inboundEndpoint",
  "outboundEndpoint",
  "workflow",
  "subCalendar",
  "processTemplate",
  "projectTemplate",
  "page",
  "tag",
  "customField",
]);

const MEMBER_KEYWORDS: ReadonlySet<string> = new Set(["creator", "assignee"]);

function mapId(ctx: Remap, kind: string, id: string): string {
  const mapped = ctx.registry.get(id);
  if (mapped === undefined) throw new Unmappable(`refers to a ${kind} that was not copied`);
  return mapped;
}

/**
 * Whether a user id the rules name survives the copy: a keyword, a member of the copy, or
 * (while gathering) a user to look up. A user the copy does not have is recorded as dropped.
 */
function keepUser(ctx: Remap, userId: string): boolean {
  if (MEMBER_KEYWORDS.has(userId)) return true;
  if (ctx.members === null) {
    ctx.gathered.add(userId);
    return true;
  }
  if (ctx.members.has(userId)) return true;
  ctx.dropped.push(`${userId} is not a member of the copy`);
  return false;
}

/** A member value, bare or as a target object `{ kind: "user", userId }`. Undefined when the copy drops it. */
function remapMember(ctx: Remap, value: unknown): unknown {
  const userId = typeof value === "string" ? value : isRecord(value) && value["kind"] === "user" ? value["userId"] : undefined;
  if (typeof userId !== "string") return value;
  return keepUser(ctx, userId) ? value : undefined;
}

// ─── Placeholders and condition paths ────────────────────────────────

/** `{{ path }}` and `{{ path + 7d }}`: the path is the first run of word characters and dots. */
const PLACEHOLDER = /\{\{\s*([^{}]*?)\s*\}\}/g;

/**
 * A path whose segment after a fixed prefix is an id: a custom field of a task, a value of a
 * space entry (a space field) or of a record (a table field). `*` is the canvas wildcard, not an id.
 */
const ID_SEGMENT_PATH = /^((?:task|before|after)\.customFields|entry\.values|record\.values)\.([^.]+)$/;

function kindOfSegment(prefix: string): string {
  if (prefix === "entry.values") return "spaceField";
  if (prefix === "record.values") return "tableField";
  return "customField";
}

/** The path with its id segment mapped. A path that names no id is returned as it is. */
function remapPath(ctx: Remap, path: string): string {
  const match = ID_SEGMENT_PATH.exec(path);
  if (match === null) return path;
  const [, prefix = "", id = ""] = match;
  if (id === "*") return path;
  return `${prefix}.${mapId(ctx, kindOfSegment(prefix), id)}`;
}

/** Maps the paths inside `{{ }}` placeholders of a text; the rest of the text is kept as it is. */
function remapPlaceholders(ctx: Remap, text: string): string {
  return text.replace(PLACEHOLDER, (whole: string, inner: string) => {
    const path = /^[\w.*]+/.exec(inner)?.[0];
    if (path === undefined) return whole;
    const next = remapPath(ctx, path);
    return next === path ? whole : whole.replace(path, next);
  });
}

/** The kind of id a condition path's value holds, from the field's name, or null when it holds no id. */
function valueIdKindOf(path: string): "project" | "section" | "tag" | "person" | null {
  if (path === "actor.id") return "person";
  const rest = path.replace(/^(?:task|before|after)\./, "");
  if (rest === path) return null;
  if (rest === "projectId") return "project";
  if (rest === "sectionId") return "section";
  if (rest === "tags") return "tag";
  if (rest === "assigneeId" || rest === "creatorId") return "person";
  return null;
}

/** A condition on a person, whose value must be a user of the copy. Null when no value is left: the condition is dropped. */
function remapPersonValue(ctx: Remap, value: workflowV2.ConditionValue): workflowV2.ConditionValue | null {
  if (typeof value === "string") return keepUser(ctx, value) ? value : null;
  if (!Array.isArray(value)) return value;
  const kept = value.filter((item) => typeof item !== "string" || keepUser(ctx, item));
  return kept.length === 0 && value.length > 0 ? null : kept;
}

/**
 * One condition, with its path and its value mapped. Null when the condition names a person
 * the copy does not have: the condition is dropped (and the rule is off in the copy).
 */
function remapCondition(ctx: Remap, condition: workflowV2.Condition): workflowV2.Condition | null {
  const field = remapPath(ctx, condition.field);
  const kind = valueIdKindOf(condition.field);
  if (kind === null) return { ...condition, field };
  if (kind === "person") {
    const value = remapPersonValue(ctx, condition.value);
    return value === null ? null : { ...condition, field, value };
  }
  const value = Array.isArray(condition.value)
    ? condition.value.map((item) => (typeof item === "string" ? mapId(ctx, kind, item) : item))
    : typeof condition.value === "string"
      ? mapId(ctx, kind, condition.value)
      : condition.value;
  return { ...condition, field, value };
}

/** A condition group with its conditions mapped; a dropped condition leaves the rest of its group. */
function remapGroup(ctx: Remap, group: workflowV2.ConditionGroup): workflowV2.ConditionGroup {
  const items: (workflowV2.Condition | workflowV2.ConditionGroup)[] = [];
  for (const item of group.items) {
    if ("op" in item) {
      const kept = remapCondition(ctx, item);
      if (kept !== null) items.push(kept);
    } else {
      items.push(remapGroup(ctx, item));
    }
  }
  return { match: group.match, items };
}

function remapFieldValue(ctx: Remap, field: FieldDescriptor, raw: unknown): unknown {
  // Placeholders in a text are mapped first; an id the field holds is then mapped as usual.
  const value = typeof raw === "string" && workflowV2.isTemplatedField(field) ? remapPlaceholders(ctx, raw) : raw;
  if (field.kind === "keyValue" && isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [key, typeof item === "string" ? remapPlaceholders(ctx, item) : item]),
    );
  }
  if (field.kind === "member" || field.kind === "members") {
    if (Array.isArray(value)) return value.map((item) => remapMember(ctx, item)).filter((item) => item !== undefined);
    return remapMember(ctx, value);
  }
  if (field.kind === "pageTemplate") {
    // A public template is shared by every workspace: an id the copy did not map stays, and the save checks it.
    if (typeof value === "string" && ctx.registry.has(value)) return ctx.registry.get(value);
    return value;
  }
  if (!ID_KINDS.has(field.kind)) return value;
  const mapOne = (item: unknown): unknown => {
    if (typeof item !== "string" || item === "") return item;
    if (field.kind === "record" && item.includes("{{")) return item;
    return mapId(ctx, field.kind, item);
  };
  return Array.isArray(value) ? value.map((item) => mapOne(item)) : mapOne(value);
}

function countMembers(value: unknown): number {
  if (value === undefined) return 0;
  return Array.isArray(value) ? value.length : 1;
}

/** Remaps each configured field. A field the copy drops entirely is removed from the config. */
function remapConfig(ctx: Remap, fields: readonly FieldDescriptor[], config: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...config };
  for (const field of fields) {
    const value = config[field.key];
    if (value === undefined) continue;
    const next = remapFieldValue(ctx, field, value);
    if (next === undefined) delete out[field.key];
    else out[field.key] = next;
  }
  return out;
}

/** The keys of a values object are ids of fields (table fields, or the fields of a process's form). */
function remapValueKeys(ctx: Remap, config: Record<string, unknown>, kind: string): Record<string, unknown> {
  const values = config["values"];
  if (!isRecord(values)) return config;
  const next: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(values)) next[mapId(ctx, kind, key)] = value;
  return { ...config, values: next };
}

function remapStep(ctx: Remap, step: Step): Step {
  if (step.kind === "wait") return step;
  if (step.kind === "branch") {
    return {
      ...step,
      conditions: remapGroup(ctx, step.conditions),
      then: step.then.map((inner) => remapStep(ctx, inner)),
      else: step.else.map((inner) => remapStep(ctx, inner)),
    };
  }
  if (!isActionType(step.type)) return step; // the save refuses an unknown action type
  const action = workflowV2.ACTIONS[step.type];
  let config = remapConfig(ctx, action.configFields, step.config);
  if (step.type === "record.create" || step.type === "record.update") config = remapValueKeys(ctx, config, "tableField");
  if (step.type === "form_process.start") config = remapValueKeys(ctx, config, "formField");
  return { ...step, config };
}

function remapRule(ctx: Remap, rule: Rule): Rule {
  const trigger = workflowV2.TRIGGERS[rule.trigger.type];
  const config = remapConfig(ctx, trigger.configFields, rule.trigger.config);
  // The copy is off. A condition on a person the copy does not have is dropped, which can leave
  // a group with no conditions; the rule is off, and the drop is reported with the workflow.
  return {
    trigger: { type: rule.trigger.type, config },
    conditions: remapGroup(ctx, rule.conditions),
    steps: rule.steps.map((step) => remapStep(ctx, step)),
    layout: rule.layout,
    isActive: false,
    runOnWorkflowChanges: rule.runOnWorkflowChanges,
  };
}

/** The user ids the rules name, collected by running the remap in gathering mode (no member lookup yet). */
function gatherMembers(registry: IdRegistry, rules: readonly Rule[]): Set<string> {
  const ctx: Remap = { registry, members: null, gathered: new Set(), dropped: [] };
  for (const rule of rules) remapRule(ctx, rule);
  return ctx.gathered;
}

const mod: ClonerModule = {
  name: "workflows",
  async create(tx, req, registry, newWorkspaceId, report) {
    if (req.entities.workflows === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const sources = await t.workflow.findMany({
      where: { workspaceId: req.sourceWorkspaceId },
      orderBy: { createdAt: "asc" },
    });
    for (const source of sources) {
      await copyWorkflow(t, req, registry, newWorkspaceId, report, source);
    }
  },
};

async function copyWorkflow(
  t: Prisma.TransactionClient,
  req: DuplicateRequest,
  registry: IdRegistry,
  newWorkspaceId: string,
  report: DuplicationReport,
  source: Workflow,
): Promise<void> {
  const skip = (reason: string): void => {
    report.droppedLinks.push({ linkType: "workflow", sourceId: source.id, reason: `'${source.name}' was not copied: ${reason}` });
  };

  const rows = await t.workflowRule.findMany({ where: { workflowId: source.id }, orderBy: { sortOrder: "asc" } });
  const parsed: Rule[] = [];
  for (const [index, row] of rows.entries()) {
    if (row.schemaVersion !== 2) {
      skip(`rule ${index + 1} was saved before the workflow rebuild`);
      return;
    }
    const result = workflowV2.RuleInputSchema.safeParse({
      trigger: row.trigger,
      conditions: row.conditions,
      steps: row.steps,
      layout: row.layout,
      isActive: row.isActive,
      runOnWorkflowChanges: row.runOnWorkflowChanges,
    });
    if (!result.success) {
      skip(`rule ${index + 1} does not match the rule shape`);
      return;
    }
    parsed.push(result.data);
  }

  const newProjectId = source.projectId === null ? null : (registry.get(source.projectId) ?? null);
  if (source.projectId !== null && newProjectId === null) {
    skip("its project was not copied");
    return;
  }

  // A reference with no mapping skips this workflow only. The member lookup is one query
  // for every member the rules name: the copy keeps those who are active in the target.
  let rules: Rule[];
  let dropped: string[];
  try {
    const named = [...gatherMembers(registry, parsed)];
    const members = await t.workspaceMember.findMany({
      where: { workspaceId: newWorkspaceId, isActive: true, userId: { in: named } },
      select: { userId: true },
    });
    const ctx: Remap = {
      registry,
      members: new Set(members.map((row) => row.userId)),
      gathered: new Set(),
      dropped: [],
    };
    rules = parsed.map((rule) => remapRule(ctx, rule));
    dropped = ctx.dropped;
  } catch (err) {
    if (err instanceof Unmappable) {
      skip(err.message);
      return;
    }
    throw err;
  }

  const created = await t.workflow.create({
    data: {
      workspaceId: newWorkspaceId,
      projectId: newProjectId,
      name: source.name,
      description: source.description,
      isActive: false,
      createdById: req.actorId,
      ownerId: req.actorId,
    },
  });

  // T110/T111: the copy is written with no approval rows of its own, and that is safe. The copy is inactive and runs
  // nothing. Its hash has no approval row, so runnableDefinition analyses it on first sight, with its last editor (or
  // its owner, when none is recorded) as the saver, before any of its steps can run: elevated steps raise a request, and the source's approvals never cover
  // the copy (a different owner and rules make a different hash).
  const result = await writeWorkflowDefinition(t, {
    workflowId: created.id,
    save: {
      version: created.version,
      name: source.name,
      description: source.description ?? undefined,
      projectId: newProjectId,
      rules,
    },
    actorId: req.actorId,
  });
  if (!result.ok) {
    await t.workflow.delete({ where: { id: created.id } });
    skip(result.message);
    return;
  }

  registry.set(source.id, created.id);
  result.workflow.rules.forEach((copy, index) => {
    const row = rows[index];
    if (row !== undefined) registry.set(row.id, copy.id);
  });
  for (const reason of dropped) {
    report.droppedLinks.push({ linkType: "workflow_member", sourceId: source.id, reason });
  }
}

cloners.push(mod);
export default mod;
