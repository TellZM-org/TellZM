import type { Task } from "@prisma/client";
import { prisma } from "../../../../__tests__/setup.js";
import type { TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import type { RunContext } from "../../context.js";
import type { ActionRunContext } from "../registry.js";
import type { EventOrigin, WorkflowJobEvent } from "../../../../services/workflow/events.js";
import type { ApprovedAuthority } from "../../../../services/workflow/approved-authority.js";

// Fixtures for the action-module tests (spec 080, T039, T040). Each test seeds its own rows (the
// global setup wipes the database before every test). A run row is seeded too, because
// WorkflowStepEffect points at one.

export const sfx = (): string => Math.random().toString(36).slice(2, 9);

export type Seeded = {
  workspaceId: string;
  ownerId: string;
  projectId: string;
  taskId: string;
  workflowId: string;
  ruleId: string;
  runId: string;
};

/** A workspace with an owner (an OWNER member), a project, one task created by the owner, and a run. */
export async function seedWork(world: TwoWorkspaceWorld): Promise<Seeded> {
  const workspaceId = world.b.workspace.id;
  const ownerId = world.b.owner.id;
  const project = await prisma.project.create({
    data: { workspaceId, name: "Action project", slug: `act-${sfx()}` },
  });
  const task = await prisma.task.create({
    data: {
      projectId: project.id,
      workspaceId,
      title: "Item task",
      status: "todo",
      priority: "MEDIUM",
      creatorId: ownerId,
    },
  });
  const workflow = await prisma.workflow.create({
    data: { workspaceId, name: "Under test", createdById: ownerId, ownerId },
  });
  const rule = await prisma.workflowRule.create({
    data: {
      workflowId: workflow.id,
      trigger: { type: "task.created", config: {} },
      triggerType: "task.created",
      conditions: { match: "all", items: [] },
      steps: [],
    },
  });
  const run = await prisma.workflowRun.create({
    data: {
      workflowId: workflow.id,
      ruleId: rule.id,
      eventId: `evt-${sfx()}`,
      eventType: "task.created",
      itemKind: "task",
      itemId: task.id,
    },
  });
  return {
    workspaceId,
    ownerId,
    projectId: project.id,
    taskId: task.id,
    workflowId: workflow.id,
    ruleId: rule.id,
    runId: run.id,
  };
}

/** The item task as the run loads it (fresh from the database). */
export async function itemTask(taskId: string): Promise<Task> {
  return prisma.task.findUniqueOrThrow({ where: { id: taskId } });
}

export type ContextOptions = {
  stepId?: string;
  /** Set when an admin approved the step (T088): the module skips the owner's scope checks. */
  approvedAuthority?: ApprovedAuthority;
  actorId?: string | null;
  /** The owner, when a test acts as someone else. Defaults to the seeded owner. */
  ownerId?: string;
  /** The item task. Defaults to the seeded task; pass null for a trigger with no item task. */
  task?: "item" | null;
  /** The origin of the change that started the run (`causedBy`); the run's own origin is derived from it. */
  origin?: EventOrigin | null;
  event?: WorkflowJobEvent;
  /** The workspace's time zone (the run context's). Defaults to UTC. */
  timeZone?: string;
};

/** The event a task.created job would carry for the seeded task. Tests pass `event` to replace it. */
function defaultEvent(seed: Seeded, actorId: string | null): WorkflowJobEvent {
  return {
    eventId: "evt-default",
    type: "task.created",
    workspaceId: seed.workspaceId,
    projectId: seed.projectId,
    actorId,
    item: { kind: "task", id: seed.taskId },
    data: {},
  };
}

/** The context a step runs with, as the runner builds it (the config is already parsed by the runner). */
export async function contextFor(seed: Seeded, config: unknown, options: ContextOptions = {}): Promise<ActionRunContext> {
  const actorId = options.actorId === undefined ? seed.ownerId : options.actorId;
  const task = options.task === null ? undefined : await itemTask(seed.taskId);
  const runContext: RunContext = {
    values: {},
    fields: [],
    timeZone: options.timeZone ?? "UTC",
    actorId,
    item: { kind: "task", id: seed.taskId },
    itemMissing: false,
    ...(task === undefined ? {} : { task }),
  };
  // As the runner builds it: `source.origin` is this run's own origin, and the origin that
  // started the run (the option here) is `causedBy`.
  const causing = options.origin ?? null;
  return {
    prisma,
    context: runContext,
    config,
    rawConfig: {},
    source: {
      kind: "workflow",
      workflowId: seed.workflowId,
      workflowName: "Under test",
      runId: seed.runId,
      ruleId: seed.ruleId,
      origin: {
        workflowId: seed.workflowId,
        ruleId: seed.ruleId,
        runId: seed.runId,
        chain: [...(causing?.chain ?? []), seed.workflowId],
        depth: (causing?.depth ?? 0) + 1,
      },
    },
    causedBy: causing,
    event: options.event ?? defaultEvent(seed, actorId),
    ownerId: options.ownerId ?? seed.ownerId,
    workspaceId: seed.workspaceId,
    stepId: options.stepId ?? "step-1",
    ...(options.approvedAuthority === undefined ? {} : { approvedAuthority: options.approvedAuthority }),
  };
}

/** The origin the runner gives a top-level run's own changes (contracts/events.md: depth 1). */
export function topLevelOrigin(seed: Seeded): EventOrigin {
  return { workflowId: seed.workflowId, ruleId: seed.ruleId, runId: seed.runId, chain: [seed.workflowId], depth: 1 };
}

/** Another active MEMBER of the workspace (someone other than the seed's owner). */
export async function addMember(workspaceId: string): Promise<string> {
  const s = sfx();
  const user = await prisma.user.create({ data: { clerkId: `x_${s}`, email: `other-${s}@local`, name: `Other ${s}` } });
  await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role: "MEMBER", isActive: true } });
  return user.id;
}
