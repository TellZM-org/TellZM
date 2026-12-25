import type { Prisma, PrismaClient, Workflow, WorkflowRule } from "@prisma/client";
import type { ZodError } from "zod";
import { workflowV2 } from "@axon/shared-types";
import { listProjectStatuses, STANDARD_TASK_STATUSES } from "../project.service.js";
import { canOpen, getPageAccess, getProjectAccess, pageWhere, type ProjectAccess } from "../project-access/index.js";
import { cancelWaitingRuns } from "./waiting-runs.js";
import { RULE_DELETED, RULE_OFF } from "./run-reasons.js";
import {
  HEADER_VALUE_MAX,
  hostOfAddress,
  isStoredSecret,
  maskHeaderSecrets,
  SAVED_HEADER_VALUE,
  sealHeaderValue,
} from "../../lib/workflow/header-secrets.js";

// The atomic definition save (spec 080, R2, R3, FR-007, FR-008, SC-002, SC-003).
//
// `writeWorkflowDefinition` takes a whole rule set and either writes all of it or
// none of it. Nothing is written until every check has passed:
//   1. the version guard (a stale save answers WORKFLOW_VERSION_CONFLICT first);
//   2. the shape of the save, parsed from the raw input, so a body that is not a
//      save is refused with the rule, step and field it names;
//   3. the rules that are not converted yet (WORKFLOW_NEEDS_CONVERSION);
//   4. the synchronous checks of each rule: trigger and action configs against
//      their catalogue schemas, conditions, step structure, placeholders;
//   5. the references: every id a rule names is collected, then checked with one
//      lookup per kind, scoped to the workspace (and to the project, table or
//      endpoint direction the field asks for). A project, and what lies in one,
//      must also be open to the workflow's owner and to the person who saves
//      (spec 086). A rule the save leaves as it is may keep what the saver cannot
//      open: they can change the rest of the workflow, not that rule.
// The configs written are the parsed ones, so keys the catalogue does not know are
// dropped rather than stored.
//
// The caller owns the transaction. Restore and workspace duplication pass their
// own; the route passes one and records the snapshot after it commits.

type Db = Prisma.TransactionClient;
type Rule = workflowV2.RuleInput;
type Step = workflowV2.Step;
type ActionStep = workflowV2.ActionStep;
type ConditionGroup = workflowV2.ConditionGroup;
type ConditionFieldDescriptor = workflowV2.ConditionFieldDescriptor;
type FieldDescriptor = workflowV2.FieldDescriptor;

export type WorkflowWithRules = Workflow & { rules: WorkflowRule[] };

/** The first problem a save breaks. `ruleIndex` is null when the problem is about the whole save. */
export type DefinitionProblem = {
  ruleIndex: number | null;
  ruleId?: string;
  stepId?: string;
  field: string;
  problem: string;
};

export type DefinitionRefusal =
  | { ok: false; code: "VALIDATION_ERROR"; message: string; details: DefinitionProblem }
  | { ok: false; code: "WORKFLOW_VERSION_CONFLICT"; message: string; details: { currentVersion: number } }
  | { ok: false; code: "WORKFLOW_NEEDS_CONVERSION"; message: string; details: { unconvertedRules: number } }
  | { ok: false; code: "PLAN_LIMIT_EXCEEDED"; message: string; details: unknown }
  | { ok: false; code: "NOT_FOUND"; message: string; details: Record<string, never> };

export type DefinitionWriteResult = { ok: true; workflow: WorkflowWithRules } | DefinitionRefusal;

export type DefinitionWriteInput = {
  workflowId: string;
  /** The save as received. Parsed here, so a body that is not a save is refused with its shape problem. */
  save: unknown;
  actorId: string;
  /**
   * The authority check a save runs on its rules (spec 080, R6, I1). The caller supplies it: it reads the
   * owner's and the saver's rights, which need a client outside the save's transaction. Runs after the
   * version guard and the shape, reference and conversion checks, so a stale save still reports its conflict.
   */
  authorityCheck?: SaveAuthorityCheck;
  /**
   * Internal, for the restore of a version only (spec 080, T126 round 36d). When the workflow named here is the
   * workflow being written, a header value that is already a sealed secret is kept as it is, provided it opens with
   * this key; a sealed value that does not open is refused. A REST save never sets it, so a ciphertext pasted from
   * another workflow is still sealed again.
   */
  trustSealedFrom?: { workflowId: string };
  /**
   * Runs inside the save's transaction once the rules are written (spec 080, T100, R6): the approval of the saved
   * definition is made here, with the rows as they now stand. Not called when the save is refused.
   */
  afterPersist?: (db: Prisma.TransactionClient, saved: WorkflowWithRules) => Promise<void>;
};

/** The first problem the authority check finds in a save's rules, or null when every step may be saved. */
export type SaveAuthorityCheck = (rules: readonly Rule[]) => Promise<DefinitionProblem | null>;

// ─── Small helpers ───────────────────────────────────────────────────

type Location = Omit<DefinitionProblem, "problem">;
type Issue = { stepId?: string; field: string; problem: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Stored JSON. The values here came through a Zod parse, so they are JSON-safe. */
function json(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

const ACTION_KEYS: ReadonlySet<string> = new Set<string>(workflowV2.ACTION_TYPES);

function isActionType(value: string): value is workflowV2.ActionType {
  return ACTION_KEYS.has(value);
}

/**
 * Values a member field may hold that resolve at run time, not to a user id. Only
 * these two words pass; any other text in a member field is a user id, looked up.
 */
const MEMBER_KEYWORDS: ReadonlySet<string> = new Set(["creator", "assignee"]);

const STEP_KINDS: ReadonlySet<string> = new Set(["action", "branch", "wait"]);

const COMMON_PATHS: readonly string[] = workflowV2.COMMON_PLACEHOLDER_PATHS;

function withStep(issue: Issue, stepId: string | undefined): Issue {
  return stepId === undefined ? issue : { ...issue, stepId };
}

function located(at: Location, issue: Issue): DefinitionProblem {
  const stepId = issue.stepId ?? at.stepId;
  return {
    ruleIndex: at.ruleIndex,
    ...(at.ruleId === undefined ? {} : { ruleId: at.ruleId }),
    ...(stepId === undefined ? {} : { stepId }),
    field: issue.field,
    problem: issue.problem,
  };
}

function zodIssue(field: string, error: ZodError): Issue {
  const issue = error.issues[0];
  const path = issue === undefined ? "" : issue.path.join(".");
  return {
    field: path === "" ? field : `${field}.${path}`,
    problem: issue?.message ?? "is not valid",
  };
}

/** Whether a descriptor path covers a field: exact, or `prefix.*` for anything under the prefix. */
function pathCovers(path: string, field: string): boolean {
  if (path.endsWith(".*")) {
    const prefix = path.slice(0, -1);
    return field.startsWith(prefix) && field.length > prefix.length;
  }
  return path === field;
}

function idsOf(value: unknown): string[] {
  if (typeof value === "string") return value.trim() === "" ? [] : [value];
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === "string" && item.trim() !== "");
  }
  return [];
}

/**
 * The user ids a member field names. A person field may hold a bare id, a list of
 * them, or a target object: `{ kind: "user", userId }` (task.set_assignee).
 */
function memberIdsOf(value: unknown): string[] {
  const userOf = (item: unknown): string[] => {
    if (!isRecord(item)) return idsOf(item);
    const userId = item["userId"];
    return item["kind"] === "user" && typeof userId === "string" && userId.trim() !== "" ? [userId] : [];
  };
  if (Array.isArray(value)) return value.flatMap((item) => userOf(item));
  return userOf(value);
}

function describe(problem: DefinitionProblem): string {
  const rule = problem.ruleIndex === null ? "" : `Rule ${problem.ruleIndex + 1}, `;
  const step = problem.stepId === undefined ? "" : `step '${problem.stepId}', `;
  return `${rule}${step}${problem.field}: ${problem.problem}`;
}

/** The save's message for a problem, as a save and a dry run both say it. */
export function describeProblem(problem: DefinitionProblem): string {
  return describe(problem);
}

function refuse(problem: DefinitionProblem): DefinitionRefusal {
  return { ok: false, code: "VALIDATION_ERROR", message: describe(problem), details: problem };
}

function versionConflict(currentVersion: number): DefinitionRefusal {
  return {
    ok: false,
    code: "WORKFLOW_VERSION_CONFLICT",
    message: "The workflow changed since it was opened. Reload it and save again.",
    details: { currentVersion },
  };
}

/**
 * The problem a save's shape breaks, named with its rule, step and field. Zod reports
 * a path such as `rules.0.steps.2.config.title`; the ids come from the raw input, so
 * the problem names the step the person wrote.
 */
function shapeProblem(raw: unknown, error: ZodError): DefinitionProblem {
  const issue = error.issues[0];
  const path = issue?.path ?? [];
  const problem = issue?.message ?? "is not valid";
  if (path[0] !== "rules" || typeof path[1] !== "number") {
    return { ruleIndex: null, field: path.join(".") || "definition", problem };
  }
  const ruleIndex = path[1];
  const rulesRaw = isRecord(raw) ? raw["rules"] : undefined;
  const ruleRaw: unknown = Array.isArray(rulesRaw) ? rulesRaw[ruleIndex] : undefined;
  const ruleId = isRecord(ruleRaw) && typeof ruleRaw["id"] === "string" ? ruleRaw["id"] : undefined;

  let cursor: unknown = ruleRaw;
  let stepId: string | undefined;
  let kind: unknown;
  let rest: PropertyKey[] = path.slice(2);
  for (;;) {
    const [key, index] = rest;
    if (typeof key !== "string" || typeof index !== "number") break;
    if (key !== "steps" && key !== "then" && key !== "else") break;
    const list: unknown = isRecord(cursor) ? cursor[key] : undefined;
    const step: unknown = Array.isArray(list) ? list[index] : undefined;
    if (!isRecord(step)) break;
    cursor = step;
    if (typeof step["id"] === "string") stepId = step["id"];
    kind = step["kind"];
    rest = rest.slice(2);
  }

  const ruleFields = ruleId === undefined ? {} : { ruleId };
  if (stepId !== undefined) {
    const field =
      rest.length > 0 ? rest.join(".") : typeof kind === "string" && STEP_KINDS.has(kind) ? "steps" : "kind";
    return { ruleIndex, ...ruleFields, stepId, field, problem };
  }
  return { ruleIndex, ...ruleFields, field: rest.join(".") || "rule", problem };
}

// ─── The write ───────────────────────────────────────────────────────

export async function writeWorkflowDefinition(db: Db, input: DefinitionWriteInput): Promise<DefinitionWriteResult> {
  const workflow = await db.workflow.findUnique({ where: { id: input.workflowId } });
  if (!workflow) {
    return { ok: false, code: "NOT_FOUND", message: "Workflow not found", details: {} };
  }
  // A stale version is reported whatever else the save holds.
  const claimed = isRecord(input.save) ? input.save["version"] : undefined;
  if (typeof claimed === "number" && claimed !== workflow.version) return versionConflict(workflow.version);

  const parsed = workflowV2.WorkflowDefinitionSaveSchema.safeParse(input.save);
  if (!parsed.success) return refuse(shapeProblem(input.save, parsed.error));
  const save = parsed.data;

  const unconverted = await db.workflowRule.count({
    where: { workflowId: workflow.id, schemaVersion: { not: 2 } },
  });
  if (unconverted > 0) {
    return {
      ok: false,
      code: "WORKFLOW_NEEDS_CONVERSION",
      message: `${unconverted} rule(s) were saved before the workflow rebuild and must be converted before this workflow can be saved`,
      details: { unconvertedRules: unconverted },
    };
  }

  // An omitted project keeps the current one; only an explicit null clears it.
  const projectId = save.projectId === undefined ? workflow.projectId : save.projectId;
  const problem = await firstProblem(
    db,
    {
      workspaceId: workflow.workspaceId,
      projectId,
      ownerId: workflow.ownerId,
      saverId: input.actorId,
      kept: await keptRules(db, workflow, save),
      sameProject: projectId === workflow.projectId,
    },
    save.rules,
  );
  if (problem !== null) return refuse(problem);

  if (input.authorityCheck !== undefined) {
    const authorityProblem = await input.authorityCheck(save.rules);
    if (authorityProblem !== null) return refuse(authorityProblem);
  }

  // Header values of web calls are sealed before anything is written; a masked value keeps the stored secret.
  const trusted = input.trustSealedFrom !== undefined && input.trustSealedFrom.workflowId === workflow.id;
  const sealed = await sealRules(db, workflow.id, save.rules.map((rule) => normaliseRule(rule)), trusted);
  if (!sealed.ok) return refuse(sealed.problem);

  const written = await persist(
    db,
    workflow,
    {
      name: save.name,
      description: save.description,
      projectId,
      rules: sealed.rules,
    },
    input.actorId,
  );
  if (written.ok && input.afterPersist !== undefined) await input.afterPersist(db, written.workflow);
  return written;
}

/**
 * The checks a save makes, without writing anything (spec 080, R16): the shape, then the
 * synchronous checks and the references, exactly as writeWorkflowDefinition makes them. A draft
 * has no version and is not written, so the version guard and the conversion check do not apply.
 * A draft that passes returns its rules, parsed and normalised as a save would store them.
 */
export async function checkDefinitionDraft(
  db: Db,
  input: { workspaceId: string; projectId: string | null; ownerId: string; saverId: string; save: unknown },
): Promise<{ ok: true; rules: Rule[] } | { ok: false; problem: DefinitionProblem }> {
  const parsed = workflowV2.WorkflowDefinitionSaveSchema.safeParse(input.save);
  if (!parsed.success) return { ok: false, problem: shapeProblem(input.save, parsed.error) };
  const { workspaceId, projectId, ownerId, saverId } = input;
  const problem = await firstProblem(db, { workspaceId, projectId, ownerId, saverId, kept: new Set(), sameProject: false }, parsed.data.rules);
  if (problem !== null) return { ok: false, problem };
  return { ok: true, rules: parsed.data.rules.map((rule) => normaliseRule(rule)) };
}

type RuleLogic = Pick<Rule, "trigger" | "conditions" | "steps" | "runOnWorkflowChanges">;

function logicOf(rule: RuleLogic): string {
  const { trigger, conditions, steps, runOnWorkflowChanges } = rule;
  return canonicalJson({ trigger, conditions, steps, runOnWorkflowChanges });
}

/**
 * The rules (by position) a save leaves as they are: the trigger, the conditions and the steps are the stored ones, in
 * the same project. The name, the switch and the places on the canvas may differ.
 */
export async function keptRules(
  db: PrismaClient | Db,
  workflow: Pick<Workflow, "id" | "projectId">,
  save: { projectId?: string | null; rules: readonly Rule[] },
): Promise<ReadonlySet<number>> {
  if (save.projectId !== undefined && save.projectId !== workflow.projectId) return new Set();
  const rows = await db.workflowRule.findMany({
    where: { workflowId: workflow.id, schemaVersion: 2 },
    select: { id: true, trigger: true, conditions: true, steps: true, layout: true, isActive: true, runOnWorkflowChanges: true },
  });
  const stored = new Map<string, string>();
  for (const { id, ...row } of rows) {
    // Read as the detail shows it, which is what comes back in a save.
    const parsed = workflowV2.RuleInputSchema.safeParse({ ...row, steps: maskHeaderSecrets(row.steps) });
    if (parsed.success) stored.set(id, logicOf(normaliseRule(parsed.data)));
  }
  return new Set(
    save.rules.flatMap((rule, index) =>
      rule.id !== undefined && stored.get(rule.id) === logicOf(normaliseRule(rule)) ? [index] : [],
    ),
  );
}

type ResolvedSave = {
  name: string;
  description: string | undefined;
  projectId: string | null;
  rules: Rule[];
};

/**
 * The first occurrence of a schedule rule after `now`, or null for any other trigger (R9). The
 * tick reads nextRunAt, so a schedule is due from its next occurrence. Takes the stored trigger
 * JSON, so the save, the rule switch and the workflow switch all use it.
 */
export function nextScheduledRunFor(trigger: unknown, now: Date): Date | null {
  if (typeof trigger !== "object" || trigger === null || !("type" in trigger)) return null;
  if (trigger.type !== "schedule") return null;
  const config = "config" in trigger ? trigger.config : undefined;
  const parsed = workflowV2.ScheduleConfigSchema.safeParse(config);
  return parsed.success ? workflowV2.nextOccurrence(parsed.data, now) : null;
}

/**
 * Recomputes nextRunAt of the workflow's active schedule rules, from `now`. Called when a
 * workflow or one of its rules is switched on, so a schedule does not fire for an occurrence
 * from before it was switched on.
 */
export async function refreshScheduledRuns(prisma: PrismaClient, workflowId: string, now: Date): Promise<void> {
  const rules = await prisma.workflowRule.findMany({
    where: { workflowId, triggerType: "schedule", isActive: true },
    select: { id: true, trigger: true },
  });
  for (const rule of rules) {
    await prisma.workflowRule.update({
      where: { id: rule.id },
      data: { nextRunAt: nextScheduledRunFor(rule.trigger, now) },
    });
  }
}

/**
 * A JSON value with its object keys sorted, so two equal triggers compare equal whatever order their
 * keys came back in (Postgres jsonb does not keep the key order it was given).
 */
function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const record = value as Record<string, unknown>;
    const entries = Object.keys(record)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * The nextRunAt a save writes. A schedule keeps the occurrence it already has, so an unrelated save
 * does not skip a due one. It is recomputed when the rule is new, its trigger changed, or it has none.
 */
function nextRunAtOnSave(
  previous: { trigger: unknown; nextRunAt: Date | null } | undefined,
  trigger: unknown,
  now: Date,
): Date | null {
  if (previous === undefined || previous.nextRunAt === null) return nextScheduledRunFor(trigger, now);
  if (canonicalJson(previous.trigger) !== canonicalJson(trigger)) return nextScheduledRunFor(trigger, now);
  return previous.nextRunAt;
}

async function persist(db: Db, workflow: Workflow, save: ResolvedSave, actorId: string): Promise<DefinitionWriteResult> {
  const now = new Date();
  // The version guard comes first. A concurrent save that got in since the read
  // above makes this match nothing, and nothing else has been written.
  const guard = await db.workflow.updateMany({
    where: { id: workflow.id, version: workflow.version },
    data: {
      name: save.name,
      description: save.description === undefined ? workflow.description : save.description,
      projectId: save.projectId,
      version: { increment: 1 },
      lastEditedById: actorId,
      lastEditedAt: new Date(),
    },
  });
  if (guard.count !== 1) {
    const current = await db.workflow.findUnique({ where: { id: workflow.id }, select: { version: true } });
    return versionConflict(current?.version ?? workflow.version);
  }

  const existing = await db.workflowRule.findMany({
    where: { workflowId: workflow.id },
    select: { id: true, trigger: true, nextRunAt: true, isActive: true, turnedOnAt: true },
  });
  const existingIds = new Set(existing.map((row) => row.id));
  const previousById = new Map(existing.map((row) => [row.id, row]));
  const incomingIds = new Set(save.rules.flatMap((rule) => (rule.id === undefined ? [] : [rule.id])));
  const removed = existing.filter((row) => !incomingIds.has(row.id)).map((row) => row.id);
  if (removed.length > 0) {
    // Before the delete: a deleted rule's runs lose their rule id, so they are cancelled while they still name it (T121).
    await cancelWaitingRuns(db, { ruleId: { in: removed } }, RULE_DELETED);
    await db.workflowRule.deleteMany({ where: { workflowId: workflow.id, id: { in: removed } } });
  }

  for (const [index, rule] of save.rules.entries()) {
    const previous = rule.id === undefined ? undefined : previousById.get(rule.id);
    // A rule saved switched on from off starts its failure count again (R13), as a switch does.
    const switchedOn = rule.isActive && previous !== undefined && !previous.isActive;
    const data = {
      sortOrder: index,
      triggerType: rule.trigger.type,
      trigger: json(rule.trigger),
      conditions: json(rule.conditions),
      steps: json(rule.steps),
      layout: json(rule.layout),
      isActive: rule.isActive,
      runOnWorkflowChanges: rule.runOnWorkflowChanges,
      schemaVersion: 2,
      nextRunAt: nextRunAtOnSave(previous, rule.trigger, now),
      ...(switchedOn ? { consecutiveFailures: 0 } : {}),
      // A rule that is on keeps the time it was turned on; one turned on by this write is turned on now (fix round 30a, I6).
      ...(rule.isActive ? { turnedOnAt: previous?.isActive ? previous.turnedOnAt : now } : {}),
    };
    // Saved switched off: its waiting runs are cancelled with the reason (T121).
    if (rule.id !== undefined && previous?.isActive === true && !rule.isActive) {
      await cancelWaitingRuns(db, { ruleId: rule.id }, RULE_OFF);
    }
    if (rule.id !== undefined && existingIds.has(rule.id)) {
      await db.workflowRule.update({ where: { id: rule.id }, data });
    } else {
      await db.workflowRule.create({ data: { ...data, workflowId: workflow.id } });
    }
  }

  const fresh = await db.workflow.findUniqueOrThrow({
    where: { id: workflow.id },
    include: { rules: { orderBy: { sortOrder: "asc" } } },
  });
  return { ok: true, workflow: fresh };
}

/**
 * The parsed form of a rule: each trigger and action config as its catalogue schema
 * returns it. Keys the schema does not know are dropped, so only what the catalogue
 * defines is stored.
 */
function isConfigRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normaliseRule(rule: Rule): Rule {
  const trigger = workflowV2.TRIGGERS[rule.trigger.type].configSchema.safeParse(rule.trigger.config);
  return {
    ...rule,
    trigger: { type: rule.trigger.type, config: trigger.success && isConfigRecord(trigger.data) ? trigger.data : rule.trigger.config },
    steps: normaliseSteps(rule.steps),
  };
}

function normaliseSteps(steps: readonly Step[]): Step[] {
  return steps.map((step): Step => {
    if (step.kind === "branch") {
      return { ...step, then: normaliseSteps(step.then), else: normaliseSteps(step.else) };
    }
    if (step.kind === "wait" || !isActionType(step.type)) return step;
    const parsed = workflowV2.ACTIONS[step.type].configSchema.safeParse(step.config);
    return parsed.success && isConfigRecord(parsed.data) ? { ...step, config: parsed.data } : step;
  });
}

// ─── Header secrets (spec 080, T119, R17) ────────────────────────────

type SealedWebCall = { ok: true; config: Record<string, unknown> } | { ok: false; problem: string };
type SealedSteps = { ok: true; steps: Step[] } | { ok: false; stepId: string; problem: string };
type SealResult = { ok: true; rules: Rule[] } | { ok: false; problem: DefinitionProblem };

const HTTP_REQUEST = "http.request";

/** The marker lib/workflow/header-secrets.ts puts on a sealed header value (its MARK, kept in step with it). */
const SEALED_PREFIX = "enc:";

/** A stored header value, with the host its step called when it was saved (a masked value is kept for that host only). */
type StoredHeader = { value: string; host: string | null };

function isList(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

/** The stored header values of a step list, keyed by step id and header name (JSON of the pair). */
function storedHeaderValues(steps: unknown, into: Map<string, StoredHeader>): void {
  if (!isList(steps)) return;
  for (const step of steps) {
    if (!isRecord(step)) continue;
    if (step["kind"] === "branch") {
      storedHeaderValues(step["then"], into);
      storedHeaderValues(step["else"], into);
      continue;
    }
    const config = step["config"];
    if (step["kind"] !== "action" || step["type"] !== HTTP_REQUEST || !isRecord(config)) continue;
    const headers = config["headers"];
    if (!isList(headers)) continue;
    for (const header of headers) {
      if (isRecord(header) && typeof header["name"] === "string" && typeof header["value"] === "string") {
        into.set(JSON.stringify([step["id"], header["name"]]), {
          value: header["value"],
          host: hostOfAddress(config["url"]),
        });
      }
    }
  }
}

/**
 * An http.request config with its header values sealed. The masked word keeps the stored secret of the same rule,
 * step and header, and only when the request still goes to the host it went to when it was saved. A sealed value is
 * kept only when it is that stored secret; any other text, sealed or not, is sealed now (so a pasted ciphertext never
 * decrypts to its original).
 */
function sealWebCall(
  config: Record<string, unknown>,
  stepId: string,
  stored: ReadonlyMap<string, StoredHeader>,
  trusted: boolean,
): SealedWebCall {
  const headers = config["headers"];
  if (!isList(headers)) return { ok: true, config };
  const host = hostOfAddress(config["url"]);
  const sealed: unknown[] = [];
  for (const header of headers) {
    if (!isRecord(header) || typeof header["name"] !== "string" || typeof header["value"] !== "string") {
      sealed.push(header);
      continue;
    }
    const name = header["name"];
    const value = header["value"];
    const kept = stored.get(JSON.stringify([stepId, name]));
    if (value === SAVED_HEADER_VALUE) {
      if (kept === undefined || !isStoredSecret(kept.value)) {
        return { ok: false, problem: `the value of header ${name} was not saved before; enter it again` };
      }
      // A restore has no host to compare: the snapshot already carries the value its request was saved with.
      if (!trusted && (host === null || kept.host === null || host !== kept.host)) {
        return { ok: false, problem: "Re-enter the header value: the request now goes to another host" };
      }
      sealed.push({ ...header, value: kept.value });
      continue;
    }
    if (trusted && value.startsWith(SEALED_PREFIX)) {
      // A sealed value from the snapshot being restored. It must open with this key, or it is refused, not re-sealed.
      if (!isStoredSecret(value)) {
        return { ok: false, problem: `the sealed value of header ${name} does not open with this key; enter it again` };
      }
      if (value.length > HEADER_VALUE_MAX) {
        return { ok: false, problem: `the value of header ${name} is too long to keep as a secret` };
      }
      sealed.push({ ...header, value });
      continue;
    }
    const isStoredText = kept !== undefined && kept.value === value && isStoredSecret(value);
    const secret = isStoredText ? value : sealHeaderValue(value);
    if (secret.length > HEADER_VALUE_MAX) {
      return { ok: false, problem: `the value of header ${name} is too long to keep as a secret` };
    }
    sealed.push({ ...header, value: secret });
  }
  return { ok: true, config: { ...config, headers: sealed } };
}

function sealSteps(steps: readonly Step[], stored: ReadonlyMap<string, StoredHeader>, trusted: boolean): SealedSteps {
  const out: Step[] = [];
  for (const step of steps) {
    if (step.kind === "branch") {
      const then = sealSteps(step.then, stored, trusted);
      if (!then.ok) return then;
      const otherwise = sealSteps(step.else, stored, trusted);
      if (!otherwise.ok) return otherwise;
      out.push({ ...step, then: then.steps, else: otherwise.steps });
      continue;
    }
    if (step.kind === "wait" || step.type !== HTTP_REQUEST) {
      out.push(step);
      continue;
    }
    const sealed = sealWebCall(step.config, step.id, stored, trusted);
    if (!sealed.ok) return { ok: false, stepId: step.id, problem: sealed.problem };
    out.push({ ...step, config: sealed.config });
  }
  return { ok: true, steps: out };
}

/**
 * Seals the header values of every rule of a save. The stored steps of each rule (read here, inside the save's
 * transaction) supply the values a masked word keeps. Refused with the step named when a value cannot be kept.
 */
async function sealRules(db: Db, workflowId: string, rules: readonly Rule[], trusted: boolean): Promise<SealResult> {
  const existing = await db.workflowRule.findMany({ where: { workflowId }, select: { id: true, steps: true } });
  const storedByRule = new Map<string, Map<string, StoredHeader>>();
  for (const row of existing) {
    const values = new Map<string, StoredHeader>();
    storedHeaderValues(row.steps, values);
    storedByRule.set(row.id, values);
  }
  const out: Rule[] = [];
  for (const [ruleIndex, rule] of rules.entries()) {
    const stored = (rule.id === undefined ? undefined : storedByRule.get(rule.id)) ?? new Map<string, StoredHeader>();
    const sealed = sealSteps(rule.steps, stored, trusted);
    if (!sealed.ok) {
      return {
        ok: false,
        problem: {
          ruleIndex,
          ...(rule.id === undefined ? {} : { ruleId: rule.id }),
          stepId: sealed.stepId,
          field: "headers",
          problem: sealed.problem,
        },
      };
    }
    out.push({ ...rule, steps: sealed.steps });
  }
  return { ok: true, rules: out };
}

// ─── Synchronous checks and reference collection ─────────────────────

type Ctx = {
  workspaceId: string;
  /** The workflow's project after this save: the scope of a section, status or custom field that names none. */
  projectId: string | null;
  ownerId: string;
  saverId: string;
  /** The rules the save leaves as they are: what they name is asked for the owner only. */
  kept: ReadonlySet<number>;
  /** The save leaves the workflow in its project. */
  sameProject: boolean;
};

/**
 * The kinds whose ids are looked up. `member` is looked up as a member of the
 * workspace, `status` as a status of the scope project; the rest are rows.
 */
type RefKind =
  | "project"
  | "section"
  | "status"
  | "member"
  | "space"
  | "spaceField"
  | "form"
  | "table"
  | "tableField"
  | "record"
  | "inboundEndpoint"
  | "outboundEndpoint"
  | "workflow"
  | "subCalendar"
  | "processTemplate"
  | "projectTemplate"
  | "page"
  | "pageTemplate"
  | "tag"
  | "customField"
  | "formProcessKeys";

const REF_KINDS: ReadonlySet<string> = new Set<string>([
  "project",
  "section",
  "status",
  "member",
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
  "pageTemplate",
  "tag",
  "customField",
]);

function isRefKind(kind: string): kind is RefKind {
  return REF_KINDS.has(kind);
}

type Ref = {
  kind: RefKind;
  id: string;
  /** The scope the id must sit in: a project (section, status, custom field), a table (table field, record) or null. */
  scope: string | null;
  at: Location;
  notFound: string;
  wrong: string;
  /** For endpoints: whether the endpoint must be inbound (true) or outbound (false). */
  inbound?: boolean;
  /** For a process start: the value keys to check against the process's trigger form's table. */
  keys?: string[];
  /**
   * For a space field the step writes (space_entry.set_field): the space the field must sit in.
   * The field's table must be that space's table; the space is looked up in the same pass.
   */
  spaceId?: string;
};

/** Fields a reference's scope comes from. A section, status or custom field defaults to the workflow's project. */
function scopeOf(
  field: FieldDescriptor,
  kind: RefKind,
  config: Record<string, unknown>,
  ctx: Ctx,
): { value: string | null; fromConfig: string | null } {
  const named = field.dependsOn === undefined ? null : config[field.dependsOn];
  const fromConfig = typeof named === "string" && named !== "" ? named : null;
  if (kind === "section" || kind === "status" || kind === "customField") {
    return { value: fromConfig ?? ctx.projectId, fromConfig };
  }
  // A space field's scope is the space's table, not the space: the reference carries the space id instead (spaceId).
  if (kind === "spaceField") return { value: null, fromConfig: null };
  return { value: fromConfig, fromConfig: null };
}

function messagesFor(kind: RefKind): { notFound: string; wrong: string } {
  switch (kind) {
    case "project":
      return { notFound: "the project is not in this workspace", wrong: "the project is not in this workspace" };
    case "section":
      return { notFound: "the section is not in this workspace", wrong: "the section is not in the chosen project" };
    case "status":
      return { notFound: "is not a status of this project", wrong: "is not a status of this project" };
    case "member":
      return { notFound: "is not an active member of this workspace", wrong: "is not an active member of this workspace" };
    case "tableField":
      return { notFound: "the field is not in this workspace", wrong: "the field is not in the chosen table" };
    case "spaceField":
      return { notFound: "the field is not in this workspace", wrong: "the field is not in the chosen space" };
    case "record":
      return { notFound: "the record is not in this workspace", wrong: "the record is not in the chosen table" };
    case "customField":
      return { notFound: "the custom field is not in this workspace", wrong: "the custom field is not in the chosen project" };
    case "pageTemplate":
      return { notFound: "the page template is not available to this workspace", wrong: "" };
    case "inboundEndpoint":
      return { notFound: "the endpoint is not in this workspace", wrong: "is not an inbound endpoint" };
    case "outboundEndpoint":
      return { notFound: "the endpoint is not in this workspace", wrong: "is not an outbound endpoint" };
    default:
      return { notFound: `the ${kind} is not in this workspace`, wrong: `the ${kind} is not in the chosen scope` };
  }
}

/** The first condition in the group tree that a trigger does not offer, or that its kind cannot hold. */
function conditionIssue(
  group: ConditionGroup,
  offered: readonly ConditionFieldDescriptor[],
  stepId: string | undefined,
): Issue | null {
  for (const item of group.items) {
    if ("op" in item) {
      const match = offered.find((descriptor) => pathCovers(descriptor.path, item.field));
      if (match === undefined) {
        return withStep({ field: item.field, problem: "this trigger does not offer this field for conditions" }, stepId);
      }
      const problem = workflowV2.conditionProblem(match.kind, item.op, item.value);
      if (problem !== null) return withStep({ field: item.field, problem }, stepId);
    } else {
      const nested = conditionIssue(item, offered, stepId);
      if (nested !== null) return nested;
    }
  }
  return null;
}

/** A condition that compares a project or a section: the ids it names. */
const PLACE_CONDITION = /^(?:task|before|after)\.(project|section)Id$/;

function collectConditionRefs(refs: Ref[], at: Location, group: ConditionGroup): void {
  for (const item of group.items) {
    if (!("op" in item)) {
      collectConditionRefs(refs, at, item);
      continue;
    }
    const kind = PLACE_CONDITION.exec(item.field)?.[1];
    if (kind !== "project" && kind !== "section") continue;
    for (const id of idsOf(item.value)) {
      refs.push({ kind, id, scope: null, at: { ...at, field: item.field }, ...messagesFor(kind) });
    }
  }
}

function templateProblem(
  fields: readonly FieldDescriptor[],
  config: Record<string, unknown>,
  paths: readonly string[],
): Issue | null {
  for (const field of fields) {
    const value = config[field.key];
    const texts: string[] = [];
    if (workflowV2.isTemplatedField(field) && typeof value === "string") texts.push(value);
    if (field.kind === "keyValue" && isRecord(value)) {
      for (const item of Object.values(value)) {
        if (typeof item === "string") texts.push(item);
      }
    }
    for (const text of texts) {
      const result = workflowV2.validateTemplate(text, paths);
      if (!result.ok) {
        const problem =
          result.unknown.length > 0
            ? `unknown placeholder ${result.unknown.join(", ")}`
            : `not a valid date expression: ${result.badDates.join(", ")}`;
        return { field: field.key, problem };
      }
    }
  }
  return null;
}

/**
 * Records every id a set of fields names, with its scope and the message for a
 * refusal. A record id that holds a placeholder is not looked up: the executor
 * resolves it and scopes the lookup by the table.
 */
function collectFieldRefs(
  refs: Ref[],
  ctx: Ctx,
  at: Location,
  fields: readonly FieldDescriptor[],
  config: Record<string, unknown>,
  inSpace: string | null = null,
): void {
  for (const field of fields) {
    const value = config[field.key];
    if (value === undefined) continue;
    const where: Location = { ...at, field: field.key };
    if (field.kind === "member" || field.kind === "members") {
      for (const userId of memberIdsOf(value)) {
        if (MEMBER_KEYWORDS.has(userId)) continue;
        refs.push({ kind: "member", id: userId, scope: null, at: where, ...messagesFor("member") });
      }
      continue;
    }
    if (!isRefKind(field.kind)) continue;
    const kind: RefKind = field.kind;
    const scope = scopeOf(field, kind, config, ctx);
    const messages = messagesFor(kind);
    if (scope.fromConfig !== null && (kind === "section" || kind === "status" || kind === "customField")) {
      refs.push({
        kind: "project",
        id: scope.fromConfig,
        scope: null,
        at: where,
        ...messagesFor("project"),
      });
    }
    // A space field names its space: the field's dependsOn key (the trigger's fieldIds), or the step's space.
    const named = field.dependsOn === undefined ? undefined : config[field.dependsOn];
    const spaceOf =
      kind !== "spaceField" ? null : typeof named === "string" && named !== "" ? named : inSpace;
    for (const id of idsOf(value)) {
      if (kind === "record" && id.includes("{{")) continue;
      const inbound = kind === "inboundEndpoint" ? true : kind === "outboundEndpoint" ? false : undefined;
      refs.push({
        kind,
        id,
        scope: scope.value,
        at: where,
        notFound: messages.notFound,
        wrong: messages.wrong,
        ...(inbound === undefined ? {} : { inbound }),
        // No space at all (a space field with neither) is refused by checkReferences: spaceId is then set to "".
        ...(kind === "spaceField" ? { spaceId: spaceOf ?? "" } : {}),
      });
    }
  }
}

/** Refs an action names beyond its plain fields: the values of a record, and the values of a process start. */
function collectSpecialRefs(refs: Ref[], at: Location, type: string, config: Record<string, unknown>): void {
  const values = isRecord(config["values"]) ? config["values"] : undefined;
  if (type === "record.create" || type === "record.update") {
    const tableId = config["tableId"];
    if (typeof tableId !== "string" || values === undefined) return;
    for (const key of Object.keys(values)) {
      refs.push({
        kind: "tableField",
        id: key,
        scope: tableId,
        at: { ...at, field: "values" },
        notFound: "is not a field of this table",
        wrong: "is not a field of this table",
      });
    }
    return;
  }
  if (type === "form_process.start" && typeof config["templateId"] === "string" && values !== undefined) {
    refs.push({
      kind: "formProcessKeys",
      id: config["templateId"],
      scope: null,
      at: { ...at, field: "values" },
      notFound: "",
      wrong: "",
      keys: Object.keys(values),
    });
  }
}

type Sync = { ctx: Ctx; refs: Ref[] };

/** The synchronous checks of one rule. Returns the first problem, or null; references go into `sync.refs`. */
function syncRule(sync: Sync, ruleIndex: number, rule: Rule): DefinitionProblem | null {
  const at: Location = { ruleIndex, ...(rule.id === undefined ? {} : { ruleId: rule.id }), field: "" };
  const trigger = workflowV2.TRIGGERS[rule.trigger.type];
  const triggerParsed = trigger.configSchema.safeParse(rule.trigger.config);
  if (!triggerParsed.success) return located(at, zodIssue("trigger.config", triggerParsed.error));
  const triggerConfig = triggerParsed.data;
  const triggerRecord: Record<string, unknown> = isRecord(triggerConfig) ? triggerConfig : {};
  collectFieldRefs(sync.refs, sync.ctx, at, trigger.configFields, triggerRecord);

  const offered = trigger.conditionFields(triggerConfig);
  const placeholders = trigger.placeholders(triggerConfig);

  const groupIssue = workflowV2.groupProblems(rule.conditions)[0];
  if (groupIssue !== undefined) return located(at, { field: "conditions", problem: groupIssue.problem });
  const conditionsIssue = conditionIssue(rule.conditions, offered, undefined);
  if (conditionsIssue !== null) return located(at, conditionsIssue);
  collectConditionRefs(sync.refs, at, rule.conditions);

  const stepIssue = workflowV2.stepProblems(rule.steps)[0];
  if (stepIssue !== undefined) {
    return located(at, {
      ...(stepIssue.stepId === null ? {} : { stepId: stepIssue.stepId }),
      field: "steps",
      problem: stepIssue.problem,
    });
  }

  // The space a space-entry trigger watches. Only the trigger of a space_entry.* rule sets it.
  const rawSpaceId = triggerRecord["spaceId"];
  const triggerSpaceId =
    rule.trigger.type.startsWith("space_entry.") && typeof rawSpaceId === "string" ? rawSpaceId : null;

  const walkIssue = walkSteps(sync, at, rule.steps, { offered, placeholders, triggerSpaceId }, []);
  return walkIssue === null ? null : located(at, walkIssue);
}

type StepScope = {
  offered: readonly ConditionFieldDescriptor[];
  placeholders: readonly string[];
  /** The trigger's space when the trigger is a space_entry.* trigger; null for every other trigger. */
  triggerSpaceId: string | null;
};

/**
 * Walks a step list. `inherited` holds the action ids that always ran before this
 * list on its path: the earlier steps of this list and of every list it sits in. A
 * step reads `steps.<id>.*` only for those. A branch's `then` and `else` lists start
 * from the ids known at the branch, so a step in one never reads the other's steps,
 * and a step after the branch never reads either.
 */
function walkSteps(
  sync: Sync,
  at: Location,
  steps: readonly Step[],
  scope: StepScope,
  inherited: readonly string[],
): Issue | null {
  const known = [...inherited];
  for (const step of steps) {
    if (step.kind === "wait") continue;
    if (step.kind === "branch") {
      const groupIssue = conditionIssue(step.conditions, scope.offered, step.id);
      if (groupIssue !== null) return groupIssue;
      collectConditionRefs(sync.refs, { ...at, stepId: step.id }, step.conditions);
      const thenIssue = walkSteps(sync, at, step.then, scope, known);
      if (thenIssue !== null) return thenIssue;
      const elseIssue = walkSteps(sync, at, step.else, scope, known);
      if (elseIssue !== null) return elseIssue;
      continue;
    }
    const actionIssue = actionSync(sync, at, step, scope, known);
    if (actionIssue !== null) return actionIssue;
    known.push(step.id);
  }
  return null;
}

function actionSync(sync: Sync, at: Location, step: ActionStep, scope: StepScope, known: readonly string[]): Issue | null {
  if (!isActionType(step.type)) {
    return { stepId: step.id, field: "type", problem: `'${step.type}' is not an action` };
  }
  const action = workflowV2.ACTIONS[step.type];
  const parsed = action.configSchema.safeParse(step.config);
  if (!parsed.success) return withStep(zodIssue("config", parsed.error), step.id);
  const config: Record<string, unknown> = isRecord(parsed.data) ? parsed.data : {};

  const stepAt: Location = { ...at, stepId: step.id, field: "" };
  // A set-field step writes a space entry, so it needs a space-entry trigger; its field must
  // then be a field of the trigger's space (checked with the references).
  const setsSpaceField = step.type === "space_entry.set_field";
  if (setsSpaceField && scope.triggerSpaceId === null) {
    return withStep({ field: "fieldId", problem: "Set entry field needs a space-entry trigger" }, step.id);
  }
  collectFieldRefs(
    sync.refs,
    sync.ctx,
    stepAt,
    action.configFields,
    config,
    setsSpaceField ? scope.triggerSpaceId : null,
  );
  collectSpecialRefs(sync.refs, stepAt, step.type, config);

  const templateIssue = templateProblem(action.configFields, config, [
    ...scope.placeholders,
    ...COMMON_PATHS,
    ...known.map((id) => `steps.${id}.*`),
  ]);
  return templateIssue === null ? null : withStep(templateIssue, step.id);
}

/** Every id a definition names, or the first problem of the synchronous checks. */
function collectRefs(ctx: Ctx, rules: readonly Rule[]): { refs: Ref[]; problem: DefinitionProblem | null } {
  const refs: Ref[] = [];
  if (ctx.projectId !== null) {
    refs.push({
      kind: "project",
      id: ctx.projectId,
      scope: null,
      at: { ruleIndex: null, field: "projectId" },
      ...messagesFor("project"),
    });
  }

  const seenRuleIds = new Set<string>();
  for (const [ruleIndex, rule] of rules.entries()) {
    if (rule.id !== undefined) {
      if (seenRuleIds.has(rule.id)) {
        return { refs, problem: { ruleIndex, ruleId: rule.id, field: "id", problem: "this rule id is used by another rule" } };
      }
      seenRuleIds.add(rule.id);
    }
    const problem = syncRule({ ctx, refs }, ruleIndex, rule);
    if (problem !== null) return { refs, problem };
  }
  return { refs, problem: null };
}

/** The first problem of the synchronous checks, then of the references. */
async function firstProblem(db: Db, ctx: Ctx, rules: readonly Rule[]): Promise<DefinitionProblem | null> {
  const { refs, problem } = collectRefs(ctx, rules);
  return problem ?? checkReferences(db, ctx, refs, rules.length);
}

// ─── What the owner and the saver can open (spec 086) ────────────────

/** The kinds that are a project or lie in one. */
const PLACE_KINDS: readonly RefKind[] = ["project", "section", "customField", "page"];

type Opens = { projects: ProjectAccess; pageIds: ReadonlySet<string> };

async function opensOf(db: PrismaClient | Db, workspaceId: string, userId: string, pageIds: readonly string[]): Promise<Opens> {
  const projects = await getProjectAccess(db, userId, workspaceId);
  if (pageIds.length === 0) return { projects, pageIds: new Set() };
  const pages = await db.page.findMany({
    where: pageWhere(await getPageAccess(db, userId, workspaceId), { id: { in: [...pageIds] } }),
    select: { id: true },
  });
  return { projects, pageIds: new Set(pages.map((page) => page.id)) };
}

/** Finds the first person a named row is closed to: the saver counts first, so they learn nothing about it. */
type ClosedTo = (ref: Ref, row: Row) => "saver" | "owner" | null;

async function closedToFor(
  db: PrismaClient | Db,
  ctx: Ctx,
  refs: readonly Ref[],
  ruleCount: number,
): Promise<ClosedTo> {
  if (!refs.some((ref) => PLACE_KINDS.includes(ref.kind))) return () => null;
  const pageIds = uniqueIds(refs, "page");
  const owner = await opensOf(db, ctx.workspaceId, ctx.ownerId, pageIds);
  const saver = ctx.saverId === ctx.ownerId ? owner : await opensOf(db, ctx.workspaceId, ctx.saverId, pageIds);
  const opens = (person: Opens, ref: Ref, row: Row): boolean =>
    ref.kind === "page" ? person.pageIds.has(ref.id) : canOpen(person.projects, { projectId: ref.kind === "project" ? ref.id : row.scope });
  return (ref, row) => {
    if (!PLACE_KINDS.includes(ref.kind)) return null;
    // The workflow's own project is part of every rule: it stays unasked only when it and every rule stay as they are.
    const kept = ref.at.ruleIndex === null ? ctx.sameProject && ctx.kept.size === ruleCount : ctx.kept.has(ref.at.ruleIndex);
    if (!kept && !opens(saver, ref, row)) return "saver";
    return opens(owner, ref, row) ? null : "owner";
  };
}

function ownerCannotOpen(kind: RefKind): string {
  return `the workflow's owner cannot open this ${kind === "page" ? "page" : "project"}`;
}

/**
 * The first thing a stored definition names that is closed to its owner or to the person who copies it or hands it
 * over. Only that is asked: something deleted since the last save does not stand in the way of a new owner.
 */
export async function closedReference(
  prisma: PrismaClient,
  input: { workspaceId: string; projectId: string | null; ownerId: string; saverId: string; rules: readonly Rule[] },
): Promise<{ to: "saver" | "owner"; problem: DefinitionProblem } | null> {
  const { rules, ...who } = input;
  const ctx: Ctx = { ...who, kept: new Set(), sameProject: false };
  const { refs } = collectRefs(ctx, rules);
  const closedTo = await closedToFor(prisma, ctx, refs, rules.length);
  for (const kind of PLACE_KINDS) {
    const rows = await loadKind(prisma, kind, ctx.workspaceId, uniqueIds(refs, kind));
    for (const ref of refs) {
      const row = ref.kind === kind ? rows.get(ref.id) : undefined;
      const to = row === undefined ? null : closedTo(ref, row);
      if (to !== null) return { to, problem: { ...ref.at, problem: to === "saver" ? ref.notFound : ownerCannotOpen(kind) } };
    }
  }
  return null;
}

// ─── Reference lookups: one query per kind ───────────────────────────

/** What a looked-up row says about its own scope and flags. */
type Row = {
  scope: string | null;
  inbound: boolean;
  /** Set when the row exists but may not be used by a rule (a disabled endpoint, an archived template). */
  unusable?: string;
};

function uniqueIds(refs: readonly Ref[], kind: RefKind): string[] {
  return [...new Set(refs.filter((ref) => ref.kind === kind).map((ref) => ref.id))];
}

async function loadKind(db: PrismaClient | Db, kind: RefKind, workspaceId: string, ids: readonly string[]): Promise<Map<string, Row>> {
  const out = new Map<string, Row>();
  if (ids.length === 0) return out;
  const inIds = { in: [...ids] };
  const live = { workspaceId, deletedAt: null };
  switch (kind) {
    case "project":
      for (const row of await db.project.findMany({ where: { id: inIds, ...live }, select: { id: true } })) {
        out.set(row.id, { scope: null, inbound: true });
      }
      return out;
    case "section":
      for (const row of await db.section.findMany({
        where: { id: inIds, deletedAt: null, project: { workspaceId, deletedAt: null } },
        select: { id: true, projectId: true },
      })) {
        out.set(row.id, { scope: row.projectId, inbound: true });
      }
      return out;
    case "space":
      // The scope of a space is its table: a space field must sit in that table.
      for (const row of await db.space.findMany({ where: { id: inIds, ...live }, select: { id: true, tableId: true } })) {
        out.set(row.id, { scope: row.tableId, inbound: true });
      }
      return out;
    case "spaceField":
    case "tableField":
      for (const row of await db.baseField.findMany({
        where: { id: inIds, deletedAt: null, table: { workspaceId, deletedAt: null } },
        select: { id: true, tableId: true },
      })) {
        out.set(row.id, { scope: row.tableId, inbound: true });
      }
      return out;
    case "record":
      for (const row of await db.baseRecord.findMany({
        where: { id: inIds, deletedAt: null, table: { workspaceId, deletedAt: null } },
        select: { id: true, tableId: true },
      })) {
        out.set(row.id, { scope: row.tableId, inbound: true });
      }
      return out;
    case "form":
      for (const row of await db.form.findMany({ where: { id: inIds, ...live }, select: { id: true } })) {
        out.set(row.id, { scope: null, inbound: true });
      }
      return out;
    case "table":
      for (const row of await db.baseTable.findMany({ where: { id: inIds, ...live }, select: { id: true } })) {
        out.set(row.id, { scope: null, inbound: true });
      }
      return out;
    case "inboundEndpoint":
    case "outboundEndpoint":
      for (const row of await db.webhookEndpoint.findMany({
        where: { id: inIds, workspaceId },
        select: { id: true, isInbound: true, disabledAt: true },
      })) {
        out.set(row.id, {
          scope: null,
          inbound: row.isInbound,
          ...(row.disabledAt === null ? {} : { unusable: "is disabled" }),
        });
      }
      return out;
    case "workflow":
      for (const row of await db.workflow.findMany({ where: { id: inIds, workspaceId }, select: { id: true } })) {
        out.set(row.id, { scope: null, inbound: true });
      }
      return out;
    case "subCalendar":
      for (const row of await db.subCalendar.findMany({ where: { id: inIds, ...live }, select: { id: true } })) {
        out.set(row.id, { scope: null, inbound: true });
      }
      return out;
    case "processTemplate": {
      const templates = await db.formProcessTemplate.findMany({
        where: { id: inIds, workspaceId },
        select: { id: true, triggerFormId: true, status: true, archivedAt: true },
      });
      const formIds = [...new Set(templates.map((row) => row.triggerFormId))];
      const forms = await db.form.findMany({
        where: { id: { in: formIds }, workspaceId, deletedAt: null },
        select: { id: true, tableId: true },
      });
      const tableOf = new Map(forms.map((form) => [form.id, form.tableId]));
      for (const row of templates) {
        const archived = row.status === "ARCHIVED" || row.archivedAt !== null;
        out.set(row.id, {
          scope: tableOf.get(row.triggerFormId) ?? null,
          inbound: true,
          ...(archived ? { unusable: "is archived" } : {}),
        });
      }
      return out;
    }
    case "projectTemplate":
      for (const row of await db.template.findMany({ where: { id: inIds, workspaceId }, select: { id: true } })) {
        out.set(row.id, { scope: null, inbound: true });
      }
      return out;
    case "page":
      for (const row of await db.page.findMany({ where: { id: inIds, ...live }, select: { id: true } })) {
        out.set(row.id, { scope: null, inbound: true });
      }
      return out;
    case "pageTemplate":
      // A template is usable here when it is this workspace's, or public and published:
      // the rule the template list applies (services/page/page-template.service.ts).
      for (const row of await db.pageTemplate.findMany({
        where: {
          id: inIds,
          deletedAt: null,
          OR: [{ workspaceId }, { visibility: "public", status: "published" }],
        },
        select: { id: true },
      })) {
        out.set(row.id, { scope: null, inbound: true });
      }
      return out;
    case "tag":
      for (const row of await db.tag.findMany({ where: { id: inIds, workspaceId }, select: { id: true } })) {
        out.set(row.id, { scope: null, inbound: true });
      }
      return out;
    case "customField":
      // The custom field has no deletedAt of its own: a field of a deleted project is refused.
      for (const row of await db.customField.findMany({
        where: { id: inIds, project: { workspaceId, deletedAt: null } },
        select: { id: true, projectId: true },
      })) {
        out.set(row.id, { scope: row.projectId, inbound: true });
      }
      return out;
    default:
      return out;
  }
}

/**
 * Checks every reference with one lookup per kind (members and statuses have their
 * own). The first failing reference, in document order, is the problem reported.
 */
async function checkReferences(db: Db, ctx: Ctx, refs: Ref[], ruleCount: number): Promise<DefinitionProblem | null> {
  if (refs.length === 0) return null;

  const loaded = new Map<RefKind, Map<string, Row>>();
  for (const kind of new Set(refs.map((ref) => ref.kind))) {
    if (kind === "member" || kind === "status" || kind === "tableField" || kind === "formProcessKeys") continue;
    loaded.set(kind, await loadKind(db, kind, ctx.workspaceId, uniqueIds(refs, kind)));
  }

  // The keys of a process start are fields of the template's trigger form's table.
  const derived: Ref[] = [];
  for (const ref of refs) {
    if (ref.kind !== "formProcessKeys") continue;
    const row = loaded.get("processTemplate")?.get(ref.id);
    if (row === undefined || row.scope === null) continue;
    for (const key of ref.keys ?? []) {
      derived.push({
        kind: "tableField",
        id: key,
        scope: row.scope,
        at: ref.at,
        notFound: "is not a field of this process's form",
        wrong: "is not a field of this process's form",
      });
    }
  }

  const tableFieldIds = [...new Set([...uniqueIds(refs, "tableField"), ...derived.map((ref) => ref.id)])];
  loaded.set("tableField", await loadKind(db, "tableField", ctx.workspaceId, tableFieldIds));

  const members = await loadMembers(db, ctx.workspaceId, uniqueIds(refs, "member"));
  const statuses = new StatusCache(db);
  const closedTo = await closedToFor(db, ctx, refs, ruleCount);

  for (const ref of [...refs, ...derived]) {
    const row = loaded.get(ref.kind)?.get(ref.id);
    const closed = row === undefined ? null : closedTo(ref, row);
    if (closed === "saver") return { ...ref.at, problem: ref.notFound };
    const message = await refMessage(ref, loaded, members, statuses) ?? (closed === "owner" ? ownerCannotOpen(ref.kind) : null);
    if (message !== null) {
      return { ...ref.at, problem: message };
    }
  }
  return null;
}

async function loadMembers(db: Db, workspaceId: string, userIds: readonly string[]): Promise<Set<string>> {
  if (userIds.length === 0) return new Set();
  const rows = await db.workspaceMember.findMany({
    where: { workspaceId, userId: { in: [...userIds] }, isActive: true, workspace: { deletedAt: null } },
    select: { userId: true },
  });
  return new Set(rows.map((row) => row.userId));
}

/** The statuses a project has, looked up once per project. No project means the standard statuses. */
class StatusCache {
  private readonly byProject = new Map<string, Set<string>>();
  private standard: Set<string> | null = null;

  constructor(private readonly db: Db) {}

  async allowed(projectId: string | null): Promise<Set<string>> {
    if (projectId === null) {
      this.standard ??= new Set(STANDARD_TASK_STATUSES.map((status) => status.value));
      return this.standard;
    }
    const cached = this.byProject.get(projectId);
    if (cached !== undefined) return cached;
    const values = new Set((await listProjectStatuses(this.db, projectId)).map((status) => status.value));
    this.byProject.set(projectId, values);
    return values;
  }
}

async function refMessage(
  ref: Ref,
  loaded: ReadonlyMap<RefKind, Map<string, Row>>,
  members: ReadonlySet<string>,
  statuses: StatusCache,
): Promise<string | null> {
  switch (ref.kind) {
    case "formProcessKeys": {
      const row = loaded.get("processTemplate")?.get(ref.id);
      return row !== undefined && row.scope === null
        ? "the process template has no trigger form to take values from"
        : null;
    }
    case "member":
      if (MEMBER_KEYWORDS.has(ref.id)) return null;
      return members.has(ref.id) ? null : ref.notFound;
    case "status": {
      const allowed = await statuses.allowed(ref.scope);
      return allowed.has(ref.id) ? null : `'${ref.id}' is not a status of this project`;
    }
    default: {
      const row = loaded.get(ref.kind)?.get(ref.id);
      if (row === undefined) return ref.notFound;
      if (row.unusable !== undefined) return row.unusable;
      if (ref.spaceId !== undefined) {
        // Fail closed: a space that is not live, or has no table, holds no field this step may write.
        const space = loaded.get("space")?.get(ref.spaceId);
        if (space === undefined || space.scope === null || row.scope !== space.scope) return ref.wrong;
        return null;
      }
      if (ref.scope !== null && row.scope !== null && row.scope !== ref.scope) return ref.wrong;
      if (ref.inbound !== undefined && row.inbound !== ref.inbound) return ref.wrong;
      return null;
    }
  }
}
