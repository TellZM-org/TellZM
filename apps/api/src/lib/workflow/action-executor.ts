import type { PrismaClient } from "@prisma/client";
import type { Prisma } from "@prisma/client";
import type { Queue } from "bullmq";
import type {
  WorkflowAction,
  StandardAction,
  BranchAction,
  ActionResult,
  WorkflowContext,
  FieldValue,
} from "@axon/shared-types";
import { evaluateConditions } from "./condition-evaluator.js";
import { resolveDateExpression } from "./date-expression.js";
import { assertCanCreate } from "../../edition/entitlements.js";
import { isDemoWorkspace, isDemoUser } from "../../edition/demo.js";
import { isActiveWorkspaceMember } from "../workspace-guard.js";
import { resolveEmailRecipients } from "./email-recipients.js";
import { isMailAvailable } from "../../services/mail/transport.js";
import { endDateFromTrigger, startDateFromTrigger, titleFromTrigger } from "./trigger-answers.js";
import { createProjectWithOwner } from "../../services/project-create.js";
import { publishProjectsCreated } from "../../services/project-events.js";
import { openPlace } from "../../services/page/page-place.js";
import { openProject, openTask } from "../../services/project-access/index.js";
import { assigneeRefusal } from "../../services/task.service.js";
import { whoMayBeTold, type NotificationAbout } from "../../services/notification-about.js";
import { createNotification } from "../../services/notification.service.js";

/** `about`: the item of the run. Messages about it go to people who can open it (spec 086). */
export type ExecutorContext = WorkflowContext & { about: NonNullable<NotificationAbout> };

type Queues = {
  emails: Queue;
  webhooks: Queue;
  workflowRules: Queue;
};

function isBranchAction(action: WorkflowAction): action is BranchAction {
  return action.type === "conditional_branch";
}

/**
 * Spec 078 T067 — the outbound-reach actions (email.send, webhook.deliver)
 * must not run for work executed on behalf of a demo sandbox workspace. The
 * acting workspace decides (the workflow lives in the sandbox) and the actor
 * is checked too: the action executor is shared code, and keeping both
 * predicates here means a caller that wires a demo user into a non-sandbox
 * context is caught as well.
 */
async function demoSandboxBlocked(
  prisma: PrismaClient,
  context: ExecutorContext,
  actionLabel: string,
): Promise<boolean> {
  if (await isDemoWorkspace(prisma, context.workspace.id)) {
    // eslint-disable-next-line no-console
    console.info(
      `[workflow-action] ${actionLabel} skipped: demo sandbox workspace=${context.workspace.id} actor=${context.actor.id}`,
    );
    return true;
  }
  if (await isDemoUser(prisma, context.actor.id)) {
    // eslint-disable-next-line no-console
    console.info(
      `[workflow-action] ${actionLabel} skipped: actor is a demo user actor=${context.actor.id}`,
    );
    return true;
  }
  return false;
}

/**
 * Spec 078 (review round) — an action's config is written by whoever may edit
 * the rule. Every id in it (a user, a project, a section, a workspace, another
 * workflow, a calendar, a parent page) must belong to the workspace the rule
 * runs in; none is used on its own word. A refused action is an error result,
 * never a throw, so the rest of the rule still runs and the run log says why.
 */
function notInWorkspace(type: string, what: string): ActionResult {
  return {
    type,
    status: "error",
    details: { error: `${what} is not in this workspace`, code: "NOT_IN_WORKSPACE" },
  };
}

/** A project the config names: of the rule's workspace, and one the actor may add tasks to (specs 086 and 088). */
async function mayAddTasksTo(prisma: PrismaClient, projectId: string, context: ExecutorContext): Promise<boolean> {
  const opened = await openProject(prisma, projectId, context.actor.id, "create_tasks");
  return !("error" in opened) && opened.project.workspaceId === context.workspace.id;
}

async function sectionInProject(prisma: PrismaClient, sectionId: string, projectId: string): Promise<boolean> {
  const row = await prisma.section.findFirst({
    where: { id: sectionId, projectId, deletedAt: null },
    select: { id: true },
  });
  return row !== null;
}

async function executeStandardAction(
  prisma: PrismaClient,
  action: StandardAction,
  context: ExecutorContext,
  dryRun: boolean,
  queues: Queues,
): Promise<ActionResult> {
  const taskId = context.task["id"] as string;
  const config = action.config;
  const ruleWorkspaceId = context.workspace.id;

  // The task the rule acts on must be the rule's own workspace's task.
  const taskWorkspaceId = context.task["workspaceId"];
  if (typeof taskWorkspaceId === "string" && taskWorkspaceId !== ruleWorkspaceId) {
    return notInWorkspace(action.type, "The task");
  }
  // Every task action but a plain create writes the task itself: the actor must have the right for it, and see its project
  // when the task is moved (an assigned task of a closed project stays where it is).
  if (action.type.startsWith("task.") && action.type !== "task.create" && taskId) {
    const opened = await openTask(prisma, taskId, context.actor.id, action.type === "task.create_subtask" ? "create_tasks" : "edit_tasks");
    const moves = action.type === "task.move_section" || action.type === "task.move_project";
    if ("error" in opened || (moves && opened.via !== "project")) return notInWorkspace(action.type, "The task");
  }

  switch (action.type) {
    case "task.set_status": {
      const status = config["status"] as string;
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { taskId, status } };
      }
      await prisma.task.update({ where: { id: taskId }, data: { status } });
      return { type: action.type, status: "executed", details: { taskId, status } };
    }

    case "task.set_assignee": {
      const to: unknown = config["to"];
      let assigneeId: string | null;
      if (to === "creator") {
        assigneeId = (context.task["creatorId"] as string) ?? null;
      } else if (to === "assignee") {
        assigneeId = (context.task["assigneeId"] as string) ?? null;
      } else if (to === null || to === "") {
        // "No one": the rule clears the assignee.
        assigneeId = null;
      } else if (typeof to === "string") {
        assigneeId = to;
      } else {
        return { type: action.type, status: "error", details: { error: "`to` must be a user id, \"creator\", \"assignee\" or empty" } };
      }
      // Whoever it resolves to — a user named in the config, or the task's
      // creator or current assignee (who may have left since) — must be an
      // active member of the rule's workspace. "No one" (null) stays allowed.
      if (assigneeId && !(await isActiveWorkspaceMember(prisma, ruleWorkspaceId, assigneeId))) {
        return notInWorkspace(action.type, "The assignee");
      }
      const refusal = assigneeId ? await assigneeRefusal(prisma, ruleWorkspaceId, assigneeId) : null;
      if (refusal) return { type: action.type, status: "error", details: { error: refusal.message, code: refusal.error } };
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { taskId, assigneeId } };
      }
      await prisma.task.update({ where: { id: taskId }, data: { assigneeId } });
      return { type: action.type, status: "executed", details: { taskId, assigneeId } };
    }

    case "task.set_priority": {
      const priority = config["priority"] as string;
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { taskId, priority } };
      }
      await prisma.task.update({ where: { id: taskId }, data: { priority: priority as "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE" } });
      return { type: action.type, status: "executed", details: { taskId, priority } };
    }

    case "task.set_due_date": {
      const expression = config["expression"] as string;
      const dueDate = resolveDateExpression(expression);
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { taskId, expression, dueDate: dueDate.toISOString() } };
      }
      await prisma.task.update({ where: { id: taskId }, data: { dueDate } });
      return { type: action.type, status: "executed", details: { taskId, dueDate: dueDate.toISOString() } };
    }

    case "task.move_section": {
      const sectionId = config["sectionId"] as string;
      // The section must belong to the task's own project.
      const taskProjectId = context.task["projectId"];
      if (
        !sectionId ||
        typeof taskProjectId !== "string" ||
        !(await sectionInProject(prisma, sectionId, taskProjectId))
      ) {
        return notInWorkspace(action.type, "The section");
      }
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { taskId, sectionId } };
      }
      await prisma.task.update({ where: { id: taskId }, data: { sectionId } });
      return { type: action.type, status: "executed", details: { taskId, sectionId } };
    }

    case "task.move_project": {
      const projectId = config["projectId"] as string;
      const workspaceId = config["workspaceId"] as string | undefined;
      // A task never leaves the rule's workspace: a workspace id in the config
      // may only name that workspace, and the project must be one of its own.
      if (workspaceId && workspaceId !== ruleWorkspaceId) {
        return notInWorkspace(action.type, "The target workspace");
      }
      if (!projectId || !(await mayAddTasksTo(prisma, projectId, context))) {
        return notInWorkspace(action.type, "The project");
      }
      const updateData: Record<string, unknown> = { projectId };
      if (workspaceId) {
        updateData["workspaceId"] = workspaceId;
      }
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { taskId, projectId, workspaceId } };
      }
      await prisma.task.update({ where: { id: taskId }, data: updateData });
      return { type: action.type, status: "executed", details: { taskId, projectId } };
    }

    case "task.create": {
      const title = (config["title"] as string) ?? "Untitled Task";
      const projectId = (config["projectId"] as string) ?? (context.task["projectId"] as string);
      const configWorkspaceId = config["workspaceId"] as string | undefined;
      // The new task is always created in the rule's workspace, in one of its
      // projects, and (when a section is named) in a section of that project.
      if (configWorkspaceId && configWorkspaceId !== ruleWorkspaceId) {
        return notInWorkspace(action.type, "The target workspace");
      }
      const workspaceId = ruleWorkspaceId;
      if (!projectId || !(await mayAddTasksTo(prisma, projectId, context))) {
        return notInWorkspace(action.type, "The project");
      }
      const newTaskSectionId = config["sectionId"] as string | undefined;
      if (newTaskSectionId && !(await sectionInProject(prisma, newTaskSectionId, projectId))) {
        return notInWorkspace(action.type, "The section");
      }
      const creatorId = context.actor.id;
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { title, projectId, workspaceId } };
      }
      const newTask = await prisma.task.create({
        data: {
          title,
          projectId,
          workspaceId,
          creatorId,
          status: (config["status"] as string) ?? "todo",
          priority: (config["priority"] as "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE") ?? "MEDIUM",
          sectionId: newTaskSectionId,
        },
      });
      return { type: action.type, status: "executed", details: { createdTaskId: newTask.id, title } };
    }

    case "task.create_subtask": {
      const title = (config["title"] as string) ?? "Subtask";
      const projectId = context.task["projectId"] as string;
      const workspaceId = context.task["workspaceId"] as string;
      const creatorId = context.actor.id;
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { parentTaskId: taskId, title } };
      }
      const subtask = await prisma.task.create({
        data: {
          title,
          projectId,
          workspaceId,
          creatorId,
          parentTaskId: taskId,
          status: (config["status"] as string) ?? "todo",
          priority: (config["priority"] as "URGENT" | "HIGH" | "MEDIUM" | "LOW" | "NONE") ?? "MEDIUM",
        },
      });
      return { type: action.type, status: "executed", details: { createdTaskId: subtask.id, parentTaskId: taskId } };
    }

    case "notification.send": {
      const message = (config["message"] as string) ?? "Workflow notification";
      const toConfig = config["to"] as string | string[];
      const requestedUserIds: string[] = [];

      if (toConfig === "assignee") {
        if (context.task["assigneeId"]) requestedUserIds.push(context.task["assigneeId"] as string);
      } else if (toConfig === "creator") {
        if (context.task["creatorId"]) requestedUserIds.push(context.task["creatorId"] as string);
      } else if (Array.isArray(toConfig)) {
        requestedUserIds.push(...toConfig.filter((id): id is string => typeof id === "string"));
      } else if (typeof toConfig === "string") {
        requestedUserIds.push(toConfig);
      }

      // Only members of the workspace who can open the item; anyone else named in the config (or a former member on
      // the task) is left out.
      const requested = [...new Set(requestedUserIds)];
      if (dryRun) {
        const targetUserIds = [...(await whoMayBeTold(prisma, requested, context.about))];
        return { type: action.type, status: "dry_run", details: { targetUserIds, message } };
      }
      const told = await createNotification(prisma, {
        userIds: requested,
        type: "workflow",
        title: "Workflow Notification",
        body: message,
        data: { taskId, workflowTrigger: context.trigger.type },
        about: context.about,
      });
      const leftOut = requested.length - told.size;
      return { type: action.type, status: "executed", details: { notifiedUsers: told.size, ...(leftOut > 0 ? { leftOut } : {}) } };
    }

    case "email.send": {
      // Spec 078 T067 — a workflow in a demo sandbox cannot send an email to
      // anyone. The action is skipped (recorded as a skipped result row, not
      // an error) and one info line says so.
      if (await demoSandboxBlocked(prisma, context, "email.send")) {
        return { type: action.type, status: "skipped", details: { reason: "demo_sandbox_restricted" } };
      }
      // The job is built here, never taken from the config: the config is
      // written by whoever may edit workflows, and a job passed through as
      // stored could carry any template, any address and any button link.
      const { members, refused } = await resolveEmailRecipients(prisma, context.about, config["to"], context.task);
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { recipientUserIds: members.map((m) => m.userId) } };
      }
      if (members.length === 0) {
        return { type: action.type, status: "skipped", details: { reason: "no_member_recipient" } };
      }
      if (!isMailAvailable()) return { type: action.type, status: "error", details: { reason: "no_mail" } };
      const subject = typeof config["subject"] === "string" ? config["subject"].trim() : "";
      const text = typeof config["body"] === "string" ? config["body"] : "";
      for (const member of members) {
        await queues.emails.add("send-email", {
          type: "workflow_email",
          to: member.email,
          userId: member.userId,
          about: context.about,
          title: subject || "A message from a workflow",
          body: text,
        });
      }
      return {
        type: action.type,
        status: "executed",
        details: { queued: members.length, ...(refused.length > 0 ? { leftOut: refused.length } : {}) },
      };
    }

    case "webhook.deliver": {
      // Spec 078 T067 — no outbound delivery from a demo sandbox workflow.
      if (await demoSandboxBlocked(prisma, context, "webhook.deliver")) {
        return { type: action.type, status: "skipped", details: { reason: "demo_sandbox_restricted" } };
      }
      // Only an endpoint of the rule's own workspace can be delivered to: the
      // worker signs the body with that endpoint's secret, so a foreign id
      // here would send a request signed as another workspace.
      const endpointId = config["endpointId"];
      const ownEndpoint =
        typeof endpointId === "string" && endpointId
          ? await prisma.webhookEndpoint.findFirst({
              where: { id: endpointId, workspaceId: ruleWorkspaceId },
              select: { id: true, isInbound: true, disabledAt: true },
            })
          : null;
      if (!ownEndpoint) {
        return notInWorkspace(action.type, "The webhook endpoint");
      }
      // Only an OUTBOUND endpoint that has not been switched off after
      // repeated failures is delivered to. An inbound endpoint is an address
      // others call; it is never a target.
      if (ownEndpoint.isInbound || ownEndpoint.disabledAt !== null) {
        return {
          type: action.type,
          status: "skipped",
          details: { reason: ownEndpoint.isInbound ? "endpoint_is_inbound" : "endpoint_disabled" },
        };
      }
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { ...config } };
      }
      // The job names the workspace so the worker can check it again.
      await queues.webhooks.add("deliver-webhook", { ...config, workspaceId: ruleWorkspaceId });
      return { type: action.type, status: "executed", details: { queued: true } };
    }

    case "integration.push": {
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { ...config } };
      }
      // Integration push is a Phase 3 feature — queue for future processing
      return { type: action.type, status: "skipped", details: { reason: "integration.push not yet implemented" } };
    }

    case "workflow.run": {
      const workflowId = config["workflowId"] as string;
      if (context.depth >= 5) {
        return { type: action.type, status: "skipped", details: { reason: "Max workflow depth (5) reached", workflowId } };
      }
      // The chain that would loop is refused at the FIRST repeat, not left to
      // the depth limit: with per-rule fan-out, A->B->A multiplied by the
      // chained workflows' rule counts — 3 chained rules make hundreds of
      // jobs, 10 make over 100,000, and any workflow editor could set that
      // up. The workflows already in the chain travel in the execution
      // context; a target among them (including the running rule's own
      // workflow) is a FAILED action result and queues nothing. The depth
      // limit above stays as the second guard.
      const priorChain = context.workflowChain ?? [];
      if (workflowId && priorChain.includes(workflowId)) {
        return {
          type: action.type,
          status: "error",
          details: {
            error: `Workflow ${workflowId} is already in this chain — running it again would loop`,
            code: "WORKFLOW_CHAIN_LOOP",
            workflowId,
          },
        };
      }
      // Only a workflow of the rule's own workspace can be chained.
      const chained = workflowId
        ? await prisma.workflow.findFirst({
            where: { id: workflowId, workspaceId: ruleWorkspaceId },
            select: { id: true },
          })
        : null;
      if (!chained) {
        return notInWorkspace(action.type, "The workflow");
      }
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { workflowId, depth: context.depth + 1 } };
      }
      // Spec 078 T226 — the rule worker runs ONE RULE per job
      // (runWorkflowRuleJob loads data.ruleId), so a bare workflowId queued a
      // job that could never run: chaining a workflow has never actually
      // worked. Enqueue one runnable job per ACTIVE rule of the chained
      // workflow — the same shape the publisher (services/workflow/events.ts) queues — carrying the
      // workspace, the triggering event/payload, depth + 1, and the chain
      // grown by this workflow so the next hop refuses a repeat.
      const chainedRules = await prisma.workflowRule.findMany({
        where: { workflowId, isActive: true },
        select: { id: true },
      });
      const nextChain = [...priorChain, workflowId];
      for (const rule of chainedRules) {
        await queues.workflowRules.add("evaluate-workflow-rule", {
          kind: "workflow",
          ruleId: rule.id,
          workflowId,
          workspaceId: ruleWorkspaceId,
          taskId,
          actorId: context.actor.id,
          triggerEvent: context.trigger.type,
          triggerPayload: context.trigger.payload,
          depth: context.depth + 1,
          chain: nextChain,
        });
      }
      return {
        type: action.type,
        status: "executed",
        details: { workflowId, queued: chainedRules.length },
      };
    }

    // ─── Cross-feature actions (feature 056-app-builder) ───────────────────
    // These are the runner implementations for the action vocabulary AppWires
    // use. Each returns `details.recordId` so the worker's pointer-fan-in
    // hook can write the new primitive's id back to the AppInstanceRecord.

    case "project.create_from_template": {
      const workspaceId = context.workspace.id;
      const templateId = (config["projectTemplateId"] ?? null) as string | null;
      const name = ((config["name"] as string | undefined) ?? titleFromTrigger(context.trigger.payload, config) ?? "New project").slice(0, 200);
      const color = (config["color"] as string | undefined) ?? null;

      // A template named in the config must be one of this workspace's.
      if (templateId) {
        const template = await prisma.template.findFirst({
          where: { id: templateId, workspaceId },
          select: { id: true },
        });
        if (!template) return notInWorkspace(action.type, "The project template");
      }

      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { workspaceId, name, templateId } };
      }

      const gate = await assertCanCreate(prisma, { workspaceId }, "project", {
        actorUserId: context.actor.id,
      });
      if (!gate.ok) {
        return {
          type: action.type,
          status: "error",
          details: { error: gate.error.message, code: gate.error.error, details: gate.error.details },
        };
      }

      const slug = await generateProjectSlug(prisma, name);
      const project = await createProjectWithOwner(prisma, context.actor.id, {
        workspaceId,
        name,
        slug,
        color,
        defaultView: "BOARD",
        templateId,
      });
      await publishProjectsCreated(prisma, workspaceId, [project.id]);
      return {
        type: action.type,
        status: "executed",
        details: { recordId: project.id, projectId: project.id, slug: project.slug },
      };
    }

    case "form_process.start": {
      const workspaceId = context.workspace.id;
      const templateId = config["templateId"] as string | undefined;
      if (!templateId) {
        return { type: action.type, status: "error", details: { error: "templateId required" } };
      }
      // Derive masterRecordId from the trigger payload (typically the form
      // submission's resultRecordId). Fall back to config.masterRecordId.
      const masterRecordId: unknown =
        context.trigger.payload["resultRecordId"] ??
        context.trigger.payload["masterRecordId"] ??
        config["masterRecordId"];
      if (typeof masterRecordId !== "string" || masterRecordId === "") {
        return { type: action.type, status: "error", details: { error: "masterRecordId required (from trigger payload or config)" } };
      }

      // The master record must be a record of this workspace, whether it came
      // from the trigger payload or from the action config.
      const ownRecord = await prisma.baseRecord.findFirst({
        where: { id: masterRecordId, deletedAt: null, table: { workspaceId, deletedAt: null } },
        select: { id: true },
      });
      if (!ownRecord) {
        return notInWorkspace(action.type, "The master record");
      }

      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { workspaceId, templateId, masterRecordId } };
      }

      const template = await prisma.formProcessTemplate.findUnique({
        where: { id: templateId },
        select: { id: true, workspaceId: true, nodes: true, edges: true, version: true },
      });
      if (!template || template.workspaceId !== workspaceId) {
        return { type: action.type, status: "error", details: { error: "process template not found in workspace" } };
      }

      const instance = await prisma.formProcessInstance.create({
        data: {
          templateId,
          workspaceId,
          templateVersion: template.version,
          nodesSnapshot: template.nodes as Prisma.InputJsonValue,
          edgesSnapshot: template.edges as Prisma.InputJsonValue,
          masterRecordId,
          triggeredById: context.actor.id,
          status: "ACTIVE",
        },
      });
      return {
        type: action.type,
        status: "executed",
        details: { recordId: instance.id, processInstanceId: instance.id },
      };
    }

    case "calendar.create_event": {
      const subCalendarId = config["subCalendarId"] as string | undefined;
      if (!subCalendarId) {
        return { type: action.type, status: "error", details: { error: "subCalendarId required" } };
      }
      const title = ((config["title"] as string | undefined) ?? titleFromTrigger(context.trigger.payload, config) ?? "Untitled").slice(0, 200);
      const payload = context.trigger.payload;
      const startDateRaw =
        (config["startDate"] as string | undefined) ??
        startDateFromTrigger(payload, config) ??
        new Date().toISOString().slice(0, 10);
      const endDateRaw = (config["endDate"] as string | undefined) ?? endDateFromTrigger(payload, config);
      const colorOverride = (config["colorOverride"] as string | undefined) ?? null;

      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { subCalendarId, title, startDate: startDateRaw } };
      }

      // Validate the sub-calendar exists in the rule's workspace. A calendar of
      // another workspace gets the same answer as a missing one.
      const sub = await prisma.subCalendar.findFirst({
        where: { id: subCalendarId, workspaceId: ruleWorkspaceId, deletedAt: null },
        select: { id: true },
      });
      if (!sub) {
        return { type: action.type, status: "error", details: { error: "sub-calendar not found" } };
      }

      const event = await prisma.calendarEvent.create({
        data: {
          subCalendarId,
          createdById: context.actor.id,
          title,
          allDay: true,
          startDate: parseDateOrToday(startDateRaw),
          endDate: endDateRaw ? parseDateOrToday(endDateRaw) : null,
          colorOverride,
          recurrenceType: "NONE",
        },
      });
      return {
        type: action.type,
        status: "executed",
        details: { recordId: event.id, calendarEventId: event.id },
      };
    }

    case "space_entry.set_field": {
      // Targets the entry that fired the rule. Space triggers put entryId on
      // the payload; without it there is nothing to write to, and guessing
      // would risk writing to the wrong record.
      const payload = context.trigger.payload as Record<string, unknown>;
      const entryId = payload["entryId"] as string | undefined;
      const fieldId = config["fieldId"] as string | undefined;
      const value = config["value"] as FieldValue | undefined;

      if (!entryId) {
        return {
          type: action.type,
          status: "skipped",
          details: {
            reason: "no_entry_in_trigger",
            message:
              "This action only runs on a space entry trigger — the trigger that fired carries no entry to write to.",
          },
        };
      }
      if (!fieldId) {
        return {
          type: action.type,
          status: "error",
          details: { reason: "no_field", message: "No field selected on the action." },
        };
      }
      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { entryId, fieldId, value } };
      }

      // The stored config value is always a plain string — simple, and it
      // survives JSON round-trips. Shaping it for the field happens here,
      // where the field's type is known: a user field wants {userId}, and a
      // date may be a relative expression the author typed rather than a
      // fixed instant.
      // T239 item 4 — the field is looked up THROUGH its table's workspace:
      // a bare id lookup would read a field of another workspace's table
      // (the write below is already workspace-scoped via the entry check).
      const field = await prisma.baseField.findFirst({
        where: { id: fieldId, deletedAt: null, table: { workspaceId: ruleWorkspaceId } },
        select: { type: true },
      });
      if (!field) {
        return {
          type: action.type,
          status: "error",
          details: { reason: "unknown_field", message: `Field ${fieldId} does not exist.`, entryId },
        };
      }

      let coerced: FieldValue = (value ?? null) as FieldValue;
      const raw = typeof value === "string" ? value.trim() : "";
      if (raw === "") {
        coerced = null; // an empty value clears the field
      } else if (field.type === "user") {
        // A bare id fails validation ("expected {userId}"), which would have
        // surfaced as a confusing type error rather than a working rule.
        coerced = { userId: raw } as unknown as FieldValue;
      } else if (field.type === "date" || field.type === "datetime") {
        // "today", "today+7d" — resolved when the rule RUNS, which is the
        // whole point of a relative date in automation. A fixed date passes
        // through unchanged.
        coerced = (/^today/i.test(raw)
          ? resolveDateExpression(raw).toISOString()
          : raw) as unknown as FieldValue;
      } else if (field.type === "number") {
        const n = Number(raw);
        coerced = (Number.isFinite(n) ? n : raw) as unknown as FieldValue;
      } else if (field.type === "checkbox") {
        coerced = (raw === "true") as unknown as FieldValue;
      }

      // The entry comes from the trigger payload; it must still be a record of
      // the rule's workspace.
      const entryRow = await prisma.baseRecord.findFirst({
        where: { id: entryId, table: { workspaceId: ruleWorkspaceId } },
        select: { id: true },
      });
      if (!entryRow) {
        return notInWorkspace(action.type, "The entry");
      }

      const { patchRecord } = await import("../../services/base/base-record.service.js");
      // emitEvents:false — an automated write must not re-fire the trigger that
      // caused it, or the rule patches its own entry forever.
      const result = await patchRecord(
        prisma,
        entryId,
        { [fieldId]: coerced },
        { emitEvents: false },
      );
      if ("error" in result) {
        // Content-type and type validation still apply; a rule cannot write a
        // field the entry's content type does not permit.
        return {
          type: action.type,
          status: "error",
          details: { reason: result.error, message: result.message, entryId, fieldId },
        };
      }
      return { type: action.type, status: "executed", details: { entryId, fieldId, value: coerced } };
    }

    case "page.create": {
      const workspaceId = context.workspace.id;
      const title = ((config["title"] as string | undefined) ?? titleFromTrigger(context.trigger.payload, config) ?? "Untitled").slice(0, 200);
      const parentPageId = (config["parentPageId"] as string | undefined) ?? null;
      const projectId = (config["projectId"] as string | undefined) ?? null;

      // A parent page or a project named in the config must be this workspace's, and open to the actor.
      const place = await openPlace(prisma, { workspaceId, userId: context.actor.id, parentPageId, projectId });
      if ("error" in place) return notInWorkspace(action.type, parentPageId ? "The parent page" : "The project");

      if (dryRun) {
        return { type: action.type, status: "dry_run", details: { workspaceId, title } };
      }

      const gate = await assertCanCreate(prisma, { workspaceId }, "page", {
        actorUserId: context.actor.id,
      });
      if (!gate.ok) {
        return {
          type: action.type,
          status: "error",
          details: { error: gate.error.message, code: gate.error.error, details: gate.error.details },
        };
      }

      const page = await prisma.page.create({
        data: {
          workspaceId,
          title,
          parentPageId,
          projectId: place.projectId,
          ownerId: context.actor.id,
        },
      });
      return {
        type: action.type,
        status: "executed",
        details: { recordId: page.id, pageId: page.id },
      };
    }

    default: {
      return { type: action.type, status: "skipped", details: { reason: "Unknown action type" } };
    }
  }
}

// ─── Helpers for cross-feature actions (feature 056) ─────────────────────────

/** Derive a sensible title for a new primitive from the trigger payload. */
function parseDateOrToday(iso: string): Date {
  const d = new Date(iso.length === 10 ? `${iso}T00:00:00.000Z` : iso);
  return Number.isNaN(d.getTime()) ? new Date() : d;
}

async function generateProjectSlug(prisma: PrismaClient, name: string): Promise<string> {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 50) || "project";
  let slug = base;
  let counter = 1;
  while (await prisma.project.findUnique({ where: { slug } })) {
    slug = `${base}-${counter++}`;
    if (counter > 999) {
      slug = `${base}-${Date.now()}`;
      break;
    }
  }
  return slug;
}


export async function executeAction(
  prisma: PrismaClient,
  action: WorkflowAction,
  context: ExecutorContext,
  dryRun: boolean,
  queues: Queues,
): Promise<ActionResult> {
  try {
    if (isBranchAction(action)) {
      const { passed } = evaluateConditions(action.condition, context, "AND");
      const branchActions = passed ? action.ifTrue : action.ifFalse;
      const branchResults: ActionResult[] = [];

      for (const branchAction of branchActions) {
        const result = await executeAction(prisma, branchAction, context, dryRun, queues);
        branchResults.push(result);
      }

      return {
        type: "conditional_branch",
        status: dryRun ? "dry_run" : "executed",
        details: {
          conditionPassed: passed,
          branch: passed ? "ifTrue" : "ifFalse",
          results: branchResults as unknown as Record<string, unknown>,
        },
      };
    }

    return await executeStandardAction(prisma, action, context, dryRun, queues);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { type: action.type, status: "error", details: { error: message } };
  }
}
