/**
 * Harness for the release-gate trigger suite (spec 080, T030, SC-001).
 *
 * The suite drives real services (REST, MCP, bulk, workflow actions) and then checks
 * what the workflow engine did. Three pieces make that possible without Redis:
 *
 *   1. Capture. `workflow-triggers.capture.ts` takes the place of the `workflow-rules`
 *      queue, so every job the publisher enqueues is held in memory.
 *   2. Run. `runCaptured()` drains those jobs and runs each one through the real
 *      `runRule` with an in-memory lease. A job that the runner enqueues in turn (a
 *      workflow action changing a task) is drained in the next round.
 *   3. Record. A test-only action module, registered under `task.add_checklist_item`
 *      (its real module is not written yet, T117), records each step that ran, with
 *      the rule that ran it. Rules use it as their only step, so "the rule's step ran"
 *      is a recording, not a side effect that a test has to guess at.
 *
 * Rules are seeded directly with `schemaVersion: 2`, which is the shape the save path
 * (`writeWorkflowDefinition`) produces. The seeded owner is the workspace OWNER, who
 * holds `manage_workflows` by role; see the report for why it is not a granted member.
 */
import { expect } from "vitest";
import type { Prisma } from "@prisma/client";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "./setup.js";
import { drainCaptured, takeInFlight } from "./workflow-triggers.capture.js";
import { runRule, type RunRuleResult } from "../lib/workflow/runner.js";
import {
  getActionModule,
  registerActionModule,
  unregisterActionModule,
  type ActionModule,
} from "../lib/workflow/actions/registry.js";
import type { RunLease } from "../lib/workflow/run-lease.js";
import { seedTwoWorkspaces } from "../routes/__tests__/authz-harness.js";
import { instantiateTemplate } from "../services/template-instantiation.service.js";

// ─── Capture and run ────────────────────────────────────────────────────────

/** The recording action's type. Its real module is T117 and not registered yet, so this one is free. */
export const RECORDER_ACTION = "task.add_checklist_item";

/** Rounds of "run what was captured". More means a chain that never stops. */
const MAX_ROUNDS = 6;
/** The longest a publish may take before the case fails instead of hanging. */
const PUBLISH_TIMEOUT_MS = 5000;

/**
 * Waits for every workflow publish that has started to finish, then returns.
 *
 * The task services publish in the background when a change has no workflow source
 * (`deferSinks`). The test file wraps `publishWorkflowEvents` so each call registers its
 * promise (`trackPublish`). Awaiting those promises is exact: a publish cannot finish
 * after this returns. A publish that never finishes fails the case after 5 s.
 */
export async function settle(): Promise<void> {
  for (;;) {
    const batch = takeInFlight();
    if (batch.length === 0) return;
    await withTimeout(Promise.allSettled(batch), PUBLISH_TIMEOUT_MS);
  }
}

async function withTimeout<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`a workflow publish did not finish within ${ms} ms`)), ms);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

/** A lease that is always free: the suite runs one job at a time. */
const freeLease: RunLease = {
  acquire: async () => "acquired",
  renew: async () => true,
  release: async () => true,
};

/** One runner result, with the rule it belongs to, so a failing assertion can say why. */
export type Outcome = { ruleId: string; result: RunRuleResult };

/**
 * Runs every captured job through the runner until nothing new is captured. Returns each
 * job's result, so an assertion that fails can show the skip reason the runner gave.
 */
export async function runCaptured(): Promise<Outcome[]> {
  const outcomes: Outcome[] = [];
  for (let round = 0; round < MAX_ROUNDS; round += 1) {
    await settle();
    const jobs = drainCaptured();
    if (jobs.length === 0) return outcomes;
    for (const job of jobs) {
      const result = await runRule(prisma, job.data, { lease: freeLease });
      outcomes.push({ ruleId: job.data.ruleId, result });
    }
  }
  throw new Error(`workflow jobs were still being published after ${MAX_ROUNDS} rounds`);
}

/** Clears captured jobs and recordings. Called before each test. */
export async function resetCapture(): Promise<void> {
  await settle();
  drainCaptured();
  recordings.length = 0;
}

// ─── The recording action ───────────────────────────────────────────────────

export type Recording = { ruleId: string; eventId: string; itemId: string };
const recordings: Recording[] = [];

/**
 * The module that was registered under the recorder's type before `installRecorder`, if any.
 * `uninstallRecorder` puts it back, so a real module is never lost to a test.
 */
let savedModule: ActionModule | undefined;

/**
 * Registers the recorder under RECORDER_ACTION, saving whatever was there. Pair with
 * `uninstallRecorder` in afterEach.
 */
export function installRecorder(): void {
  savedModule = getActionModule(RECORDER_ACTION);
  unregisterActionModule(RECORDER_ACTION);
  const recorder: ActionModule = {
    type: RECORDER_ACTION,
    authority: async () => ({ allowed: true }),
    plan: async () => ({ status: "succeeded" }),
    run: async (ctx) => {
      recordings.push({
        ruleId: ctx.source.ruleId,
        eventId: ctx.event.eventId,
        itemId: ctx.event.item.id ?? "",
      });
      return { status: "succeeded" };
    },
  };
  registerActionModule(recorder);
}

/** Removes the recorder and restores the module that was registered before it, if there was one. */
export function uninstallRecorder(): void {
  unregisterActionModule(RECORDER_ACTION);
  if (savedModule !== undefined) registerActionModule(savedModule);
  savedModule = undefined;
}

/** The recorded steps of one rule. */
export function recordingsOf(ruleId: string): Recording[] {
  return recordings.filter((recording) => recording.ruleId === ruleId);
}

// ─── Fixtures ───────────────────────────────────────────────────────────────

let sequence = 0;

/** A value unique within the test run, for slugs. */
export function uniq(prefix: string): string {
  sequence += 1;
  return `${prefix}-${Date.now().toString(36)}-${sequence}-${Math.random().toString(36).slice(2, 7)}`;
}

export type Fixture = {
  workspaceId: string;
  /** The workspace OWNER: acts in the REST and MCP cases, and owns the seeded rules. */
  ownerId: string;
  /** A plain active member: the assignee in assignment cases. */
  memberId: string;
  /** Two projects, so a project-scoped rule can see a change in the other one. */
  alpha: string;
  beta: string;
  /** Two sections of `alpha`: a task moves from `sectionA` to `sectionB`. */
  sectionA: string;
  sectionB: string;
};

export async function buildFixture(): Promise<Fixture> {
  const world = await seedTwoWorkspaces();
  const workspaceId = world.a.workspace.id;
  const alpha = await prisma.project.create({
    data: { workspaceId, name: "Alpha", slug: uniq("alpha") },
  });
  const beta = await prisma.project.create({
    data: { workspaceId, name: "Beta", slug: uniq("beta") },
  });
  const sectionA = await prisma.section.create({ data: { projectId: alpha.id, name: "Doing" } });
  const sectionB = await prisma.section.create({ data: { projectId: alpha.id, name: "Review" } });
  return {
    workspaceId,
    ownerId: world.a.owner.id,
    memberId: world.a.member.id,
    alpha: alpha.id,
    beta: beta.id,
    sectionA: sectionA.id,
    sectionB: sectionB.id,
  };
}

/**
 * A task row made directly (no publish), for the starting state of a case. The case
 * itself then makes the change through the path under test.
 */
export async function makeTask(
  fx: Fixture,
  overrides: Partial<Prisma.TaskUncheckedCreateInput> = {},
): Promise<{ id: string; projectId: string; sectionId: string | null }> {
  const task = await prisma.task.create({
    data: {
      workspaceId: fx.workspaceId,
      projectId: fx.alpha,
      title: "Task under test",
      status: "todo",
      creatorId: fx.ownerId,
      sectionId: fx.sectionA,
      ...overrides,
    },
  });
  return { id: task.id, projectId: task.projectId, sectionId: task.sectionId };
}

/** An open or completed checklist item on a task. */
export async function makeChecklistItem(taskId: string, title: string, isCompleted = false): Promise<string> {
  const item = await prisma.checklistItem.create({
    data: { taskId, title, isCompleted, completedAt: isCompleted ? new Date() : null, sortOrder: 0 },
  });
  return item.id;
}

/**
 * A space with its base table, primary field and one entry, built the way the spaces authz
 * suite builds them (`spaces.authz.route.test.ts`). The entry's primary value is `entryTitle`.
 */
export async function seedSpaceEntry(fx: Fixture, entryTitle: string): Promise<{ spaceId: string; entryId: string }> {
  const table = await prisma.baseTable.create({
    data: { workspaceId: fx.workspaceId, name: uniq("space-table"), createdById: fx.ownerId, updatedAt: new Date() },
  });
  const field = await prisma.baseField.create({
    data: { tableId: table.id, name: "Name", type: "text", config: asJson({}), position: 0, isPrimary: true },
  });
  await prisma.baseTable.update({ where: { id: table.id }, data: { primaryFieldId: field.id } });
  const space = await prisma.space.create({
    data: {
      workspaceId: fx.workspaceId,
      tableId: table.id,
      name: uniq("space"),
      slug: uniq("sp"),
      createdById: fx.ownerId,
    },
  });
  const entry = await prisma.baseRecord.create({
    data: { tableId: table.id, createdById: fx.ownerId, values: asJson({ [field.id]: entryTitle }) },
  });
  return { spaceId: space.id, entryId: entry.id };
}

/**
 * Instantiates a template whose structure is one section with one task titled `taskTitle`,
 * through the real instantiation service (the path `project-owner.t221.test.ts` uses). The
 * task lands in the project the template creates, so a rule that watches it must be
 * workspace-wide.
 */
export async function instantiateOneTaskTemplate(fx: Fixture, taskTitle: string): Promise<void> {
  const template = await prisma.template.create({
    data: {
      workspaceId: fx.workspaceId,
      name: uniq("tpl"),
      structure: asJson({
        sections: [{ key: "s1", name: "Work", sortOrder: 0, tasks: [{ key: "t1", title: taskTitle, sortOrder: 0 }] }],
      }),
      variables: asJson([]),
    },
  });
  const res = await instantiateTemplate(prisma, template.id, fx.ownerId, {
    workspaceId: fx.workspaceId,
    name: uniq("from-template"),
    variables: {},
    componentChoices: {},
    assignRandomly: false,
  });
  expect("data" in res, `template instantiation failed: ${JSON.stringify(res)}`).toBe(true);
}

// ─── Rules ──────────────────────────────────────────────────────────────────

/** A trigger as a rule stores it. Config values are the plain kinds the schemas take. */
export type TriggerSpec = {
  type: workflowV2.TriggerType;
  config?: Record<string, string | number | boolean>;
};

/** A step as a rule stores it (`{ id, kind, type, config, stopOnError }`). */
export type StepSpec = Record<string, unknown>;

export function recorderStep(id = "record"): StepSpec {
  return { id, kind: "action", type: RECORDER_ACTION, config: { text: "recorded" }, stopOnError: false };
}

export function actionStep(
  id: string,
  type: string,
  config: Record<string, string | number | boolean>,
): StepSpec {
  return { id, kind: "action", type, config, stopOnError: false };
}

export type SeededRule = { workflowId: string; ruleId: string };

/** The stored JSON columns take any JSON value; the typed callers below pass plain objects. */
function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

/**
 * One active v2 rule with one step, in a new active workflow owned by `fx.ownerId`.
 * `projectId: null` makes the workflow workspace-wide.
 */
export async function seedRule(
  fx: Fixture,
  opts: {
    name?: string;
    projectId: string | null;
    trigger: TriggerSpec;
    runOnWorkflowChanges?: boolean;
    steps?: StepSpec[];
  },
): Promise<SeededRule> {
  const workflow = await prisma.workflow.create({
    data: {
      workspaceId: fx.workspaceId,
      projectId: opts.projectId,
      name: opts.name ?? `Rule on ${opts.trigger.type}`,
      createdById: fx.ownerId,
      ownerId: fx.ownerId,
      isActive: true,
    },
  });
  const rule = await prisma.workflowRule.create({
    data: {
      workflowId: workflow.id,
      sortOrder: 0,
      trigger: asJson({ type: opts.trigger.type, config: opts.trigger.config ?? {} }),
      triggerType: opts.trigger.type,
      conditions: asJson({ match: "all", items: [] }),
      steps: asJson(opts.steps ?? [recorderStep()]),
      layout: asJson({}),
      isActive: true,
      runOnWorkflowChanges: opts.runOnWorkflowChanges ?? false,
      schemaVersion: 2,
    },
  });
  return { workflowId: workflow.id, ruleId: rule.id };
}

// ─── Assertions ─────────────────────────────────────────────────────────────

async function runsOf(ruleId: string): Promise<Array<{ status: string; eventType: string | null }>> {
  return prisma.workflowRun.findMany({
    where: { ruleId },
    select: { status: true, eventType: true },
  });
}

function resultsOf(rule: SeededRule, outcomes: Outcome[]): string {
  return JSON.stringify(outcomes.filter((outcome) => outcome.ruleId === rule.ruleId).map((o) => o.result));
}

/**
 * Exactly one run for the rule, that ran its step once and finished SUCCESS. The runner's
 * results are in the failure message, so a skip reason ("owner left", "outside the
 * project") shows up without a second run.
 */
export async function expectRunOnce(rule: SeededRule, outcomes: Outcome[]): Promise<void> {
  const runs = await runsOf(rule.ruleId);
  const ran = recordingsOf(rule.ruleId);
  const context = `runner results for the rule: ${resultsOf(rule, outcomes)}`;
  expect(runs, `one run for the rule; ${context}`).toHaveLength(1);
  expect(ran, `the rule's step ran once; ${context}`).toHaveLength(1);
  expect(runs[0]?.status, `the run finished; ${context}`).toBe("SUCCESS");
}

/**
 * Exactly one run for an UPSTREAM rule (a rule whose step is a real action, such as a
 * `task.set_priority` that makes a change). Its step is not the recorder, so only the run is
 * checked: one run, finished SUCCESS. Use `expectRunOnce` for the rule under test.
 */
export async function expectUpstreamRunOnce(rule: SeededRule, outcomes: Outcome[]): Promise<void> {
  const runs = await runsOf(rule.ruleId);
  const context = `runner results for the upstream rule: ${resultsOf(rule, outcomes)}`;
  expect(runs, `one upstream run; ${context}`).toHaveLength(1);
  expect(runs[0]?.status, `the upstream run finished; ${context}`).toBe("SUCCESS");
}

/** No run and no step for the rule: the change did not match it. */
export async function expectNoRun(rule: SeededRule, outcomes: Outcome[]): Promise<void> {
  const runs = await runsOf(rule.ruleId);
  const ran = recordingsOf(rule.ruleId);
  const context = `runner results for the rule: ${resultsOf(rule, outcomes)}`;
  expect(runs, `no run for the rule; ${context}`).toHaveLength(0);
  expect(ran, `no step ran for the rule; ${context}`).toHaveLength(0);
}
