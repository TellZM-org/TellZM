import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { CreatePageScheduleInput, UpdatePageScheduleInput } from "@axon/shared-types";
import { instantiateTemplate } from "./page-instantiate.service.js";
import { assertCapability } from "../../edition/entitlements.js";
import { getPageAccess, openProject, pageWhere } from "../project-access/index.js";
import { checkPageAccess } from "./page-permission.service.js";
import { openPlace } from "./page-place.js";
import { createNotification } from "../notification.service.js";
import { refuseNotMaker } from "../administrators.js";
import { nextCronRun, runsHourlyAtMost } from "../../lib/cron.js";

const NO_PLAN = {
  error: "VALIDATION",
  message: 'This plan has no next time, or runs more than once an hour. Use five fields and a time zone, such as "0 9 * * 1" and "Europe/London".',
} as const;

/** When a schedule runs next; null when its plan never comes or would make pages more than once an hour. */
export function nextRunOf(expression: string, timeZone: string, after: Date): Date | null {
  return runsHourlyAtMost(expression) ? nextCronRun(expression, timeZone, after) : null;
}

/** A schedule makes its pages with the rights of its maker. Without them it stops (spec 088). */
export async function makerIsHere(prisma: PrismaClient, { workspaceId, createdById }: { workspaceId: string; createdById: string }): Promise<boolean> {
  return (await prisma.workspaceMember.count({
    where: { workspaceId, userId: createdById, isActive: true, role: { not: "GUEST" }, user: { deletedAt: null } },
  })) > 0;
}

/** The newest version of a template, or the newest one that was there at a given time. */
async function versionOf(prisma: PrismaClient, templateId: string, until?: Date): Promise<string | null> {
  const version = await prisma.pageTemplateVersion.findFirst({
    where: { templateId, ...(until && { createdAt: { lte: until } }) },
    orderBy: { version: "desc" },
    select: { id: true },
  });
  return version?.id ?? null;
}

/**
 * belongs-rule for the schedule guard (spec 078 §2 item 4): the schedule's
 * template must live in the schedule's own workspace, or be a global library
 * template (workspaceId null) — the schedule instantiates it into its own
 * workspace either way. A soft-deleted template still belongs, so PATCH and
 * trigger keep their pre-guard behaviour (trigger itself 404s in
 * instantiateTemplate exactly as before). Lives here because routes must not
 * call Prisma.
 */
export async function scheduleTemplateBelongsToWorkspace(
  prisma: PrismaClient,
  templateId: string,
  workspaceId: string,
): Promise<boolean> {
  const template = await prisma.pageTemplate.findUnique({
    where: { id: templateId },
    select: { workspaceId: true },
  });
  if (template === null) return false;
  return template.workspaceId === null || template.workspaceId === workspaceId;
}

/** `opens` of the guard (spec 086 R15): a schedule that puts pages where this person cannot look answers like a missing one. */
export async function scheduleInUrlOpens(prisma: PrismaClient, params: Record<string, string | undefined>, userId: string): Promise<boolean> {
  const id = params["scheduleId"];
  if (id === undefined) return true;
  const schedule = await prisma.pageSchedule.findUnique({ where: { id }, select: { targetParentPageId: true, targetProjectId: true } });
  if (!schedule) return true;
  const { targetParentPageId, targetProjectId } = schedule;
  if (targetParentPageId !== null && !(await checkPageAccess(prisma, targetParentPageId, userId, "view", { allowDeleted: true }))) return false;
  return targetProjectId === null || "project" in (await openProject(prisma, targetProjectId, userId, "read", { withDeleted: true }));
}

export async function createSchedule(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  input: CreatePageScheduleInput,
): Promise<ServiceResult<{ id: string }>> {
  const template = await prisma.pageTemplate.findFirst({ where: { id: input.templateId, deletedAt: null } });
  if (!template) return { error: "NOT_FOUND", message: "Template not found" };

  // The body's templateId names what the schedule will instantiate — a
  // destination id the URL guard cannot see (spec 078 §2 behaviour 5), so the
  // template must live in the schedule's own workspace (a global library
  // template, workspaceId null, is allowed). Same NOT_FOUND as a missing
  // template, so a probe learns nothing.
  if (template.workspaceId !== null && template.workspaceId !== workspaceId) {
    return { error: "NOT_FOUND", message: "Template not found" };
  }

  // Spec 078 T165: page schedules are the pageAutomations plan capability.
  const capGate = await assertCapability(prisma, { workspaceId }, "pageAutomations", {
    actorUserId: userId,
  });
  if (!capGate.ok) return capGate.error;

  // Asked now, because the schedule runs without a person.
  const place = await openPlace(prisma, { workspaceId, userId, parentPageId: input.targetParentPageId, projectId: input.targetProjectId });
  if ("error" in place) return place;

  const versionId = await versionOf(prisma, template.id);
  if (versionId === null) return { error: "NOT_FOUND", message: "No published version" };
  const nextRunAt = nextRunOf(input.cronExpression, input.timezone, new Date());
  if (nextRunAt === null) return NO_PLAN;

  const schedule = await prisma.pageSchedule.create({
    data: {
      workspaceId,
      templateId: input.templateId,
      versionId,
      name: input.name,
      cronExpression: input.cronExpression,
      timezone: input.timezone,
      nextRunAt,
      variableExpressions: input.variableExpressions as object,
      targetParentPageId: input.targetParentPageId ?? null,
      targetProjectId: input.targetProjectId ?? null,
      createdById: userId,
    },
  });

  return { data: { id: schedule.id } };
}

export async function listSchedules(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<ServiceResult<unknown[]>> {
  const access = await getPageAccess(prisma, userId, workspaceId);
  const schedules = await prisma.pageSchedule.findMany({
    where: {
      workspaceId,
      ...(access.all
        ? {}
        : {
            AND: [
              { OR: [{ targetProjectId: null }, { targetProjectId: { in: access.projectIds } }] },
              { OR: [{ targetParentPageId: null }, { targetParent: pageWhere(access) }] },
            ],
          }),
    },
    orderBy: { createdAt: "desc" },
    include: { template: { select: { id: true, name: true, icon: true } } },
  });
  return { data: schedules };
}

/** Its maker, an owner or an admin changes a schedule. */
export async function updateSchedule(
  prisma: PrismaClient,
  scheduleId: string,
  userId: string,
  input: UpdatePageScheduleInput,
): Promise<ServiceResult<{ id: string }>> {
  const schedule = await prisma.pageSchedule.findUnique({ where: { id: scheduleId } });
  if (!schedule) return { error: "NOT_FOUND", message: "Schedule not found" };
  const { workspaceId, templateId, createdById } = schedule;
  const mayNot = await refuseNotMaker(prisma, { workspaceId, userId, makerId: createdById, what: "schedule" });
  if (mayNot) return mayNot;

  const { acceptVersionId } = input;
  if (acceptVersionId !== undefined) {
    if (createdById !== userId) return { error: "FORBIDDEN", message: "Only the person who made this schedule can accept a new version." };
    if ((await prisma.pageTemplateVersion.count({ where: { id: acceptVersionId, templateId } })) === 0) {
      return { error: "NOT_FOUND", message: "Version not found" };
    }
  }

  const switchOn = !schedule.isActive && (input.isActive === true || input.takeOver === true);
  let taken: { createdById: string; versionId: string; isActive: true } | null = null;
  if (input.takeOver === true) {
    if (await makerIsHere(prisma, schedule)) {
      return { error: "CONFLICT", message: "Its maker is still here. Only the schedule of somebody who left can be taken over." };
    }
    const place = await openPlace(prisma, { workspaceId, userId, parentPageId: schedule.targetParentPageId, projectId: schedule.targetProjectId });
    if ("error" in place) return place;
    const versionId = await versionOf(prisma, templateId);
    if (versionId === null) return { error: "NOT_FOUND", message: "No published version" };
    taken = { createdById: userId, versionId, isActive: true };
  } else if (switchOn && !(await makerIsHere(prisma, schedule))) {
    return { error: "CONFLICT", message: "Its maker has left. Take the schedule over to switch it on." };
  }

  const replan = switchOn || input.cronExpression !== undefined || input.timezone !== undefined;
  const nextRunAt = replan ? nextRunOf(input.cronExpression ?? schedule.cronExpression, input.timezone ?? schedule.timezone, new Date()) : schedule.nextRunAt;
  if (replan && nextRunAt === null) return NO_PLAN;

  await prisma.pageSchedule.update({
    where: { id: scheduleId },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.cronExpression !== undefined && { cronExpression: input.cronExpression }),
      ...(input.timezone !== undefined && { timezone: input.timezone }),
      ...(input.variableExpressions !== undefined && { variableExpressions: input.variableExpressions as object }),
      ...(input.isActive !== undefined && { isActive: input.isActive }),
      ...(acceptVersionId !== undefined && { versionId: acceptVersionId }),
      ...(replan && { nextRunAt }),
      ...(switchOn && { consecutiveFailures: 0 }),
      ...taken,
    },
  });

  return { data: { id: scheduleId } };
}

export async function deleteSchedule(
  prisma: PrismaClient,
  scheduleId: string,
  userId: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const schedule = await prisma.pageSchedule.findUnique({ where: { id: scheduleId } });
  if (!schedule) return { error: "NOT_FOUND", message: "Schedule not found" };
  const { workspaceId, createdById } = schedule;
  const mayNot = await refuseNotMaker(prisma, { workspaceId, userId, makerId: createdById, what: "schedule" });
  if (mayNot) return mayNot;

  await prisma.pageSchedule.delete({ where: { id: scheduleId } });
  return { data: { deleted: true } };
}

/** Makes the page of a schedule with the rights of `userId`: its maker when it runs by itself, or whoever presses "run now". */
export async function triggerSchedule(
  prisma: PrismaClient,
  scheduleId: string,
  userId: string,
): Promise<ServiceResult<{ pageId: string }>> {
  const schedule = await prisma.pageSchedule.findUnique({ where: { id: scheduleId } });
  if (!schedule) return { error: "NOT_FOUND", message: "Schedule not found" };

  const variableValues = resolveScheduleExpressions(schedule.variableExpressions as Record<string, unknown>);

  // The version its maker chose; a newer one waits until they accept it. A
  // schedule from before that stays with the newest one of the day it was made.
  const versionId = schedule.versionId ?? (await versionOf(prisma, schedule.templateId, schedule.createdAt));
  if (versionId === null) return { error: "NOT_FOUND", message: "No published version" };

  // Pass the schedule's own workspace as the instantiation destination so a
  // global template lands here rather than in whichever workspace the trigger
  // caller happens to belong to; instantiateTemplate verifies the caller's
  // membership of it, the place of the page and the right for every step.
  const result = await instantiateTemplate(prisma, schedule.templateId, userId, {
    variableValues,
    versionId,
    parentPageId: schedule.targetParentPageId ?? undefined,
    projectId: schedule.targetProjectId ?? undefined,
    workspaceId: schedule.workspaceId,
  });

  if ("error" in result) return result;

  await prisma.pageSchedule.update({
    where: { id: scheduleId },
    data: { lastRunAt: new Date(), consecutiveFailures: 0 },
  });

  const notDone = new Set(result.data.actions.flatMap(({ status, error }) => (status === "error" && error ? [error] : [])));
  await createNotification(prisma, {
    userIds: [schedule.createdById],
    type: "scheduled_page",
    title: `Scheduled page "${schedule.name}" created`,
    body: notDone.size === 0 ? "Page generated successfully" : `The page is there, but not every step was done. ${[...notDone].join(" ")}`,
    data: { scheduleId },
    about: { pageId: result.data.page.id },
  });

  return { data: { pageId: result.data.page.id } };
}

function resolveScheduleExpressions(expressions: Record<string, unknown>): Record<string, unknown> {
  const now = new Date();
  const result: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(expressions)) {
    if (typeof value !== "string") {
      result[key] = value;
      continue;
    }

    if (value === "{{today}}") {
      result[key] = now.toISOString().split("T")[0];
    } else if (value === "{{now}}") {
      result[key] = now.toISOString();
    } else if (value === "{{week_of}}") {
      const monday = new Date(now);
      monday.setDate(now.getDate() - ((now.getDay() + 6) % 7));
      const friday = new Date(monday);
      friday.setDate(monday.getDate() + 4);
      const fmt = (d: Date) => d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
      result[key] = `${fmt(monday)}–${fmt(friday)}, ${now.getFullYear()}`;
    } else {
      result[key] = value;
    }
  }

  return result;
}
