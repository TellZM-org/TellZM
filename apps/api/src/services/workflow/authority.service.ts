import type { PrismaClient } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { z } from "zod";
import {
  getActionModule,
  type ActionModule,
  type OwnerContext,
  type RefusalKind,
} from "../../lib/workflow/actions/registry.js";
import { ownerCanCreateInProject, ownerSeesProject } from "../../lib/workflow/actions/task-common.js";
// The action modules register themselves on import. The worker imports them; the API process (where saves and
// dry runs run this analysis) does not, so without this every step would find no module and pass unchecked.
import "../../lib/workflow/actions/index.js";
import { isAdministrator } from "../administrators.js";
import { callerMayEditSubCalendar } from "../calendar/calendar-event.service.js";
import { openPlace } from "../page/page-place.js";
import { canOpen, getProjectAccess, openTask } from "../project-access/index.js";
import { getCapabilityScope } from "../permission-resolver.service.js";

type TaskRight = "create_tasks" | "edit_tasks";

// The authority service (spec 080, T088, R6). Three jobs:
//
// - `analyseDefinition` runs at save. Every action step is checked against the owner and, when the
//   person saving is someone else, against them too. A refusal the admin could lift (`capability`) makes
//   the step elevated: it needs an approval. A refusal no approval can lift (`boundary`: the target is
//   not in the workspace, the settings do not parse, the owner cannot see the project) is listed apart.
// - `checkStep` runs before each step, at run time and in a dry run. A step the owner may do is allowed;
//   any other step is refused with the owner's reason.
// - `approvedStepFor` finds the approval that would let an elevated step run: the latest APPROVED approval of the
//   same definition hash that lists the step (T102). Its switch, APPROVED_AUTHORITY_ENABLED, is on.

/** One action step an admin has to approve: which rule and step, what it does, and why the owner cannot. */
export type ElevatedStep = workflowV2.ElevatedStep;

/** The save-time answer: steps an approval can cover, and steps no approval can cover. */
export type DefinitionAnalysis = { elevated: ElevatedStep[]; boundary: ElevatedStep[] };

/** What the runner does with a step. */
export type StepCheck =
  | { kind: "allowed" }
  | { kind: "approved"; approvalId: string }
  | { kind: "refused"; reason: string; refusal: RefusalKind };

/** The rules of a definition, with the id each one is known by. Ids are the stored rule ids. */
export type AnalysableDefinition = {
  rules: readonly { id: string; steps: readonly workflowV2.Step[]; trigger?: workflowV2.RuleTrigger }[];
};

/** The workflow fields the analysis reads. */
export type AnalysedWorkflow = { id: string; workspaceId: string; ownerId: string; projectId?: string | null };

const ElevatedStepSchema = z.object({
  ruleId: z.string(),
  stepId: z.string(),
  actionType: z.string(),
  reason: z.string(),
});

/** The stored `elevatedSteps` of an approval. A value that does not parse is no approval. */
export const ElevatedStepsSchema = z.array(ElevatedStepSchema);

function isActionType(value: string): value is workflowV2.ActionType {
  return (workflowV2.ACTION_TYPES as readonly string[]).includes(value);
}

/** The catalogue entry for an action type, or undefined for a type the catalogue does not know. */
function actionDefinition(type: string): workflowV2.ActionDefinition | undefined {
  return isActionType(type) ? workflowV2.ACTIONS[type] : undefined;
}

/** Every action step of a step tree, in order, branch arms included. */
export function actionStepsOf(steps: readonly workflowV2.Step[]): workflowV2.ActionStep[] {
  const found: workflowV2.ActionStep[] = [];
  for (const step of steps) {
    if (step.kind === "action") found.push(step);
    else if (step.kind === "branch") found.push(...actionStepsOf(step.then), ...actionStepsOf(step.else));
  }
  return found;
}

type Refused = { reason: string; kind: RefusalKind };

/** The refusal for an owner or saver, or null when they may do it. */
async function refusalFor(owner: OwnerContext, module: ActionModule, config: unknown): Promise<Refused | null> {
  const result = await module.authority(owner, config);
  return result.allowed ? null : { reason: result.reason, kind: result.kind };
}

const OWNER_SEES_MORE: Refused = {
  reason: "The person who changed this rule sees fewer projects than the workflow's owner",
  kind: "capability",
};

/**
 * Whether the workflow meets things that its owner can open and the saver cannot. Such a saver could have the values of
 * a closed project written to a place they can read, so an admin decides (spec 086). A workflow of one project meets
 * nothing outside it.
 */
async function ownerSeesMore(prisma: PrismaClient, workflow: AnalysedWorkflow, saverId: string): Promise<boolean> {
  const { workspaceId, ownerId, projectId } = workflow;
  const saver = await getProjectAccess(prisma, saverId, workspaceId);
  if (saver.all || (projectId && canOpen(saver, { projectId }))) return false;
  const owner = await getProjectAccess(prisma, ownerId, workspaceId);
  return (
    owner.all ||
    owner.projectIds.some((id) => !canOpen(saver, { projectId: id })) ||
    owner.taskIds.some((id) => !canOpen(saver, { taskId: id }))
  );
}

/**
 * The steps of a definition the save cannot accept as they are (R6). A step is classed by its refusals:
 * a `boundary` refusal from the owner or the saver makes it boundary (no approval can cover it); otherwise
 * a `capability` refusal makes it elevated. A step whose type has no module, or whose config does not
 * parse, is left out: it fails at run time with its own reason.
 */
export async function analyseDefinition(
  prisma: PrismaClient,
  workflow: AnalysedWorkflow,
  definition: AnalysableDefinition,
  saverId?: string,
): Promise<DefinitionAnalysis> {
  const analysis: DefinitionAnalysis = { elevated: [], boundary: [] };
  const borrows = saverId !== undefined && saverId !== workflow.ownerId && (await ownerSeesMore(prisma, workflow, saverId));
  for (const rule of definition.rules) {
    // The rule's trigger is part of each context: a step whose permission depends on the item the trigger names reads it.
    const trigger = rule.trigger === undefined ? {} : { trigger: rule.trigger };
    const owner: OwnerContext = { prisma, ownerId: workflow.ownerId, workspaceId: workflow.workspaceId, ...trigger };
    const saver: OwnerContext | null =
      saverId === undefined || saverId === workflow.ownerId
        ? null
        : { prisma, ownerId: saverId, workspaceId: workflow.workspaceId, ...trigger };

    for (const step of actionStepsOf(rule.steps)) {
      const module = getActionModule(step.type);
      const catalogue = actionDefinition(step.type);
      if (module === undefined || catalogue === undefined) continue;
      const parsed = catalogue.configSchema.safeParse(step.config);
      if (!parsed.success) continue;

      const ownerRefusal = await refusalFor(owner, module, parsed.data);
      const saverRefusal = saver === null ? null : ((await refusalFor(saver, module, parsed.data)) ?? (borrows ? OWNER_SEES_MORE : null));
      const refusals = [ownerRefusal, saverRefusal].filter((refusal): refusal is Refused => refusal !== null);
      const boundary = refusals.find((refusal) => refusal.kind === "boundary");
      const capability = refusals.find((refusal) => refusal.kind === "capability");
      const entry = { ruleId: rule.id, stepId: step.id, actionType: step.type };
      if (boundary !== undefined) analysis.boundary.push({ ...entry, reason: boundary.reason });
      // An approval cannot help a step the owner may never take. One that is closed only to the saver may stand in a
      // rule they left as it is, and what the owner lacks for it still needs the decision.
      if (capability !== undefined && ownerRefusal?.kind !== "boundary") analysis.elevated.push({ ...entry, reason: capability.reason });
    }
  }
  return analysis;
}

// T102: approved authority is on. A step the owner cannot do runs only when the approval in force lists it
// (approvedStepFor: same definition hash, same rule, step and action type). Every other refused step fails with
// the owner's reason.
const APPROVED_AUTHORITY_ENABLED = true;

/**
 * The id of the workflow's latest APPROVED approval that covers one step (T102). It must be the approval
 * of the definition being run (same content hash), and the approval's stored elevated step must match the
 * step's rule, step id and action type. Anything that does not match is no approval.
 */
export async function approvedStepFor(
  prisma: PrismaClient,
  input: { workflowId: string; ruleId: string; stepId: string; actionType: string; definitionHash: string },
): Promise<string | null> {
  const latest = await prisma.workflowApproval.findFirst({
    where: { workflowId: input.workflowId, status: "APPROVED", contentHash: input.definitionHash },
    orderBy: [{ decidedAt: "desc" }, { requestedAt: "desc" }],
    select: { id: true, elevatedSteps: true },
  });
  if (latest === null) return null;
  const parsed = ElevatedStepsSchema.safeParse(latest.elevatedSteps);
  if (!parsed.success) return null;
  const covered = parsed.data.some(
    (entry) => entry.ruleId === input.ruleId && entry.stepId === input.stepId && entry.actionType === input.actionType,
  );
  return covered ? latest.id : null;
}

// ─── A wire's authority (T088, I3, I4) ─────────────────────────────────
//
// A wire has no approval, and its settings are the legacy shape the executor reads, not the v2 config. So the
// wire's authority reads three things and never parses the settings for its capability:
//   (a) the capability the action needs of its doer (a table below, keyed by action type);
//   (b) for an action that changes the event's task, the doer's scope over that task (the check
//       itemTaskFor makes at run time), and for an action that creates a task in a project, the doer's
//       right to create there (ownerCanCreateInProject);
//   (c) each id the legacy settings name must be a row of the wire's workspace (one lookup each).

/**
 * What an action needs of its doer. `capability: null` means no workspace capability: the doer needs only active
 * membership (and whatever the row's own checks name). `refusal` refuses the action outright, for everyone.
 */
/**
 * The action types a wire may use (fix round 24f). These are the legacy wire action types wire.service accepts
 * (its VALID_ACTION_TYPES), which include `integration.push`, a type workflowV2 does not have. A test reads the
 * wire.service list and fails when the two differ.
 */
const WIRE_ACTION_TYPES = [
  "task.set_status",
  "task.set_assignee",
  "task.set_priority",
  "task.set_due_date",
  "task.move_section",
  "task.move_project",
  "task.create",
  "task.create_subtask",
  "notification.send",
  "email.send",
  "webhook.deliver",
  "integration.push",
  "workflow.run",
  "conditional_branch",
  "project.create_from_template",
  "form_process.start",
  "calendar.create_event",
  "page.create",
] as const;

type WireActionType = (typeof WIRE_ACTION_TYPES)[number];

function isWireActionType(value: string): value is WireActionType {
  return (WIRE_ACTION_TYPES as readonly string[]).includes(value);
}

/**
 * What an action needs of its doer. A row with `capability: null` needs no workspace capability: the doer needs only
 * active membership (and whatever the row's own checks name); it may carry `refusal`, which refuses the action outright
 * for everyone. A row with a capability may say the step acts on the event's task (`onItem`).
 */
type WireRequirement =
  | { capability: null; onItem: false; refusal?: string }
  | { capability: string; onItem: false; refusal?: undefined }
  | { capability: TaskRight; onItem: true; refusal?: undefined };

/** A branch's nested actions would run through the legacy executor with no check, so a wire may not hold one. */
const WIRE_BRANCH_REFUSED = "Branches cannot be used in an app wire";

/**
 * Per action type: the capability the doer needs, and whether the action acts on the event's task. DEFAULT DENY
 * (fix round 24d): a wire whose action has no row here is refused, at save and at run. The table is exhaustive over
 * WIRE_ACTION_TYPES, so a type with no row does not compile. The run-time checks of each row are in wireAuthority.
 */
const WIRE_REQUIREMENTS: Record<WireActionType, WireRequirement> = {
  "task.set_status": { capability: "edit_tasks", onItem: true },
  "task.set_priority": { capability: "edit_tasks", onItem: true },
  "task.set_assignee": { capability: "edit_tasks", onItem: true },
  "task.set_due_date": { capability: "edit_tasks", onItem: true },
  "task.move_section": { capability: "edit_tasks", onItem: true },
  "task.move_project": { capability: "edit_tasks", onItem: true },
  "task.create": { capability: "create_tasks", onItem: false },
  "task.create_subtask": { capability: "create_tasks", onItem: true },
  "project.create_from_template": { capability: "create_projects", onItem: false },
  "form_process.start": { capability: "trigger_processes", onItem: false },
  "workflow.run": { capability: "manage_workflows", onItem: false },
  "webhook.deliver": { capability: "manage_integrations", onItem: false },
  "integration.push": { capability: "manage_integrations", onItem: false },
  // Notifications and email reach the people the step names; the executor keeps its demo sandbox guard for email.
  "notification.send": { capability: null, onItem: false },
  "email.send": { capability: null, onItem: false },
  // A page is created by any active member, as the REST create allows (its parent and project must be in the workspace).
  "page.create": { capability: null, onItem: false },
  // The sub-calendar the settings name must be one the creator may edit (checked at save and at run). When the settings
  // name none, the check passes: the executor then fails the step with "subCalendarId required".
  "calendar.create_event": { capability: null, onItem: false },
  "conditional_branch": { capability: null, onItem: false, refusal: WIRE_BRANCH_REFUSED },
};

/** The item a wire acts on: the event's task and its project. */
export type WireItem = { id: string; projectId?: string };

export const WIRE_ACTION_UNSUPPORTED = "This action cannot be used in an app wire yet";
export const WIRE_NO_TASK = "This wire acts on a task, and the event has none";
export const WIRE_CANNOT_CHANGE_TASK = "The app's creator cannot change this task";
export const WIRE_CANNOT_CREATE_IN_PROJECT = "The app's creator cannot create tasks in that project";
export const WIRE_CANNOT_MOVE_TO_PROJECT = "The app's creator cannot move tasks to that project";
export const WIRE_OTHER_OWNER = "This workflow can only run workflows with the same owner";
export const WIRE_NAME_OUTSIDE_WORKSPACE = "A name in this wire's settings is not in this workspace";
export const WIRE_NOT_MEMBER = "The app's creator is not an active member of this workspace";
export const WIRE_CANNOT_EDIT_CALENDAR = "The app's creator cannot add events to that calendar";
export const WIRE_YOU_CANNOT_EDIT_CALENDAR = "You cannot add events to that calendar";

/** The saver's refusal for a capability they lack (I4): the person saving, not the creator. */
function youDoNotHold(capability: string): string {
  return `You do not hold ${capability.replace(/_/g, " ")}`;
}

/** The creator's refusal for a capability the run lacks. */
function creatorDoesNotHold(capability: string): string {
  return `The app's creator does not hold ${capability.replace(/_/g, " ")}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** A string id the legacy settings name, or undefined. The settings are read for ids only, never parsed. */
function idIn(config: Record<string, unknown>, key: string): string | undefined {
  const value = config[key];
  return typeof value === "string" && value.trim() !== "" ? value : undefined;
}

function isFound(row: unknown): boolean {
  return row !== null;
}

/**
 * Whether the person can open the project and the page above that the settings name (spec 086). The answer for something
 * closed is the one for a name outside the workspace.
 */
async function opensTargets(person: OwnerContext, action: string, config: Record<string, unknown>): Promise<boolean> {
  const projectId = idIn(config, "projectId");
  if (action === "page.create") {
    const place = await openPlace(person.prisma, {
      workspaceId: person.workspaceId,
      userId: person.ownerId,
      parentPageId: idIn(config, "parentPageId"),
      projectId,
    });
    return !("error" in place);
  }
  if (projectId === undefined || !["task.create", "task.move_project"].includes(action)) return true;
  return ownerSeesProject(person, projectId);
}

/**
 * One lookup per other legacy id the action reads (action-executor.ts), each scoped to the wire's workspace.
 * An action names the keys it reads; a key it does not read is not looked at.
 */
function workspaceNameLookups(prisma: PrismaClient, workspaceId: string, action: string, config: Record<string, unknown>): Promise<boolean>[] {
  const lookups: Promise<boolean>[] = [];
  const integrationId = idIn(config, "integrationId");
  if (integrationId !== undefined && action === "integration.push") {
    lookups.push(prisma.integration.findFirst({ where: { id: integrationId, workspaceId }, select: { id: true } }).then(isFound));
  }
  const endpointId = idIn(config, "endpointId");
  if (endpointId !== undefined && action === "webhook.deliver") {
    lookups.push(prisma.webhookEndpoint.findFirst({ where: { id: endpointId, workspaceId }, select: { id: true } }).then(isFound));
  }
  const projectTemplateId = idIn(config, "projectTemplateId");
  if (projectTemplateId !== undefined && action === "project.create_from_template") {
    lookups.push(prisma.template.findFirst({ where: { id: projectTemplateId, workspaceId }, select: { id: true } }).then(isFound));
  }
  const templateId = idIn(config, "templateId");
  if (templateId !== undefined && action === "form_process.start") {
    lookups.push(prisma.formProcessTemplate.findFirst({ where: { id: templateId, workspaceId }, select: { id: true } }).then(isFound));
  }
  return lookups;
}

/**
 * The part of a wire's authority that needs no item: the reason the person has no right the action needs, or cannot
 * open what the settings name, or null. Asked for whoever saves the wire.
 */
export async function wireCapabilityRefusal(
  person: OwnerContext,
  targetAction: string,
  actionConfig?: unknown,
): Promise<string | null> {
  const requirement = rowOf(targetAction);
  // Default deny: an action with no row cannot be saved in a wire by anyone.
  if (requirement === undefined) return WIRE_ACTION_UNSUPPORTED;
  if (requirement.refusal !== undefined) return requirement.refusal;
  if (requirement.capability !== null) {
    const scope = await getCapabilityScope(person.prisma, person.ownerId, person.workspaceId, requirement.capability);
    if (scope === "none") return youDoNotHold(requirement.capability);
  }
  const config = isRecord(actionConfig) ? actionConfig : {};
  // The wire later acts as the app's creator: nobody lets it write where they cannot look themselves.
  if (!(await opensTargets(person, targetAction, config))) return WIRE_NAME_OUTSIDE_WORKSPACE;
  // The sub-calendar check at save, when the settings already name one (the same check as at run).
  if (targetAction === "calendar.create_event") {
    const subId = idIn(config, "subCalendarId");
    if (subId !== undefined) return calendarRefusal(person, subId, "you");
  }
  return null;
}

/** The row of an action type, or undefined for a type with no row (default deny). */
function rowOf(action: string): WireRequirement | undefined {
  return isWireActionType(action) ? WIRE_REQUIREMENTS[action] : undefined;
}

/**
 * Whether the person may add events to the sub-calendar: it is in the workspace, the person is an active member,
 * and their edit right on it holds (callerMayEditSubCalendar). `who` picks the wording: the saver's or the creator's.
 */
async function calendarRefusal(person: OwnerContext, subId: string, who: "you" | "creator"): Promise<string | null> {
  const { prisma, ownerId, workspaceId } = person;
  const sub = await prisma.subCalendar.findFirst({
    where: { id: subId, workspaceId, deletedAt: null },
    select: { id: true, workspaceId: true, scope: true, createdById: true },
  });
  if (sub === null) return WIRE_NAME_OUTSIDE_WORKSPACE;
  const member = await prisma.workspaceMember.findFirst({
    where: { workspaceId, userId: ownerId, isActive: true },
    select: { role: true },
  });
  if (member === null) return who === "you" ? "You are not an active member of this workspace" : WIRE_NOT_MEMBER;
  if (!(await callerMayEditSubCalendar(prisma, sub, { userId: ownerId, role: member.role }))) {
    return who === "you" ? WIRE_YOU_CANNOT_EDIT_CALENDAR : WIRE_CANNOT_EDIT_CALENDAR;
  }
  return null;
}

/** Whose rights a wire needs at every run: the app's creator, in whose name it acts, and the person who saved it last. */
export type WireActor = "creator" | "saver";
const CREATOR = "The app's creator";
const SAVER = "The person who last changed this step";

/** What a wire's authority reads of the wire: its action and its settings. */
export type WireSubject = {
  targetAction: string;
  actionConfig: unknown;
};

/**
 * The reason a wire's action may not run for this person, or null when it may. Asked at each run, for the app's creator
 * and for whoever saved the wire last (the worker calls it before the pre-action hook, so a refusal writes nothing).
 * With "any" item the question is asked before a run, for the builder: what depends on the task is left out.
 */
export async function wireAuthority(
  person: OwnerContext,
  wire: WireSubject,
  item: WireItem | "any" | undefined,
  who: WireActor = "creator",
): Promise<string | null> {
  const refusal = await wireRefusal(person, wire, item, who);
  return who === "saver" && refusal !== null ? refusal.replace(CREATOR, SAVER) : refusal;
}

async function wireRefusal(
  creator: OwnerContext,
  wire: WireSubject,
  item: WireItem | "any" | undefined,
  who: WireActor,
): Promise<string | null> {
  const { prisma, ownerId, workspaceId } = creator;
  const action = wire.targetAction;
  const requirement = rowOf(action);
  // Default deny (fix round 24d): an action with no row is refused for every creator, before any lookup.
  if (requirement === undefined) return WIRE_ACTION_UNSUPPORTED;
  if (requirement.refusal !== undefined) return requirement.refusal;

  // (a) and (b): the capability, then the item scope when the action changes the event's task. An action with no
  // capability needs only active membership.
  if (requirement.capability === null) {
    const member = await prisma.workspaceMember.findFirst({
      where: { workspaceId, userId: ownerId, isActive: true },
      select: { id: true },
    });
    if (member === null) return WIRE_NOT_MEMBER;
  } else {
    const scope = await getCapabilityScope(prisma, ownerId, workspaceId, requirement.capability);
    if (scope === "none") return creatorDoesNotHold(requirement.capability);
    if (requirement.onItem && item !== "any") {
      if (item === undefined) return WIRE_NO_TASK;
      const opened = await openTask(prisma, item.id, ownerId, requirement.capability);
      if ("error" in opened || opened.task.workspaceId !== workspaceId) return WIRE_CANNOT_CHANGE_TASK;
    }
  }

  const config = isRecord(wire.actionConfig) ? wire.actionConfig : {};

  // (c): every id the legacy settings name is a row of the workspace, and a project or page is open to the creator.
  const found = await Promise.all([
    opensTargets(creator, action, config),
    ...workspaceNameLookups(prisma, workspaceId, action, config),
  ]);
  if (!found.every(Boolean)) return WIRE_NAME_OUTSIDE_WORKSPACE;

  // (b): creating a task needs the right to create in its project: the settings' project, or the event task's
  // project when the settings name none (the legacy executor's fallback).
  if (action === "task.create") {
    const target = idIn(config, "projectId") ?? (item === "any" ? undefined : item?.projectId);
    if (target !== undefined && !(await ownerCanCreateInProject(creator, target))) return WIRE_CANNOT_CREATE_IN_PROJECT;
  }

  // To the project it moves to, the task is a new one (spec 088).
  if (action === "task.move_project") {
    const target = idIn(config, "projectId");
    if (target === undefined || !(await ownerCanCreateInProject(creator, target))) return WIRE_CANNOT_MOVE_TO_PROJECT;
  }

  // (c) and (b): a sub-calendar the settings name must be in the workspace and one the creator may edit. Naming none
  // passes here: the executor fails that step itself ("subCalendarId required").
  if (action === "calendar.create_event") {
    const subId = idIn(config, "subCalendarId");
    if (subId !== undefined) {
      const refusal = await calendarRefusal(creator, subId, "creator");
      if (refusal !== null) return refusal;
    }
  }

  // (c) and the rule of the workflow: a workflow run only runs a workflow this creator owns. An administrator may change
  // the step of somebody else's app without stopping it.
  if (action === "workflow.run") {
    const workflowId = idIn(config, "workflowId");
    const target = workflowId === undefined
      ? null
      : await prisma.workflow.findFirst({ where: { id: workflowId, workspaceId }, select: { ownerId: true } });
    if (target === null) return WIRE_NAME_OUTSIDE_WORKSPACE;
    if (target.ownerId !== ownerId && !(who === "saver" && (await isAdministrator(prisma, { workspaceId, userId: ownerId })))) return WIRE_OTHER_OWNER;
  }

  return null;
}

/**
 * Whether one step may run now. The owner's own authority decides. A step the owner cannot do is refused
 * with the owner's reason. An approval lifts a missing right only, never a boundary: nobody approves a way into a
 * project the owner cannot open (spec 086, R16).
 */
export async function checkStep(
  prisma: PrismaClient,
  input: {
    workflowId: string;
    ruleId: string;
    owner: OwnerContext;
    stepId: string;
    actionType: string;
    /** The hash of the definition being run. A dry run has none, so no approval can cover its steps. */
    definitionHash?: string;
    module: ActionModule;
    config: unknown;
  },
): Promise<StepCheck> {
  const own = await input.module.authority(input.owner, input.config);
  if (own.allowed) return { kind: "allowed" };

  // T102: the approved path, for a run of a definition (a dry run has no hash, so no approval covers it).
  if (own.kind === "capability" && APPROVED_AUTHORITY_ENABLED && input.definitionHash !== undefined) {
    const approvalId = await approvedStepFor(prisma, {
      workflowId: input.workflowId,
      ruleId: input.ruleId,
      stepId: input.stepId,
      actionType: input.actionType,
      definitionHash: input.definitionHash,
    });
    if (approvalId !== null) return { kind: "approved", approvalId };
  }

  return { kind: "refused", reason: own.reason, refusal: own.kind };
}
