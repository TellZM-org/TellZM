/**
 * Tenancy guards for the MCP tool modules (spec 078, T071).
 *
 * An MCP connection is bound to ONE workspace (`ctx.connection.workspaceId`),
 * but the generic MCP gate (`assertMcpAccess`) only checks the CALLER — the
 * workspace switch, the user's role capability, revoked tools, scope. It never
 * asks whether the row a tool was handed (task id, report id, calendar id,
 * form id, template id, app id …) belongs to that workspace. Many underlying
 * services look rows up by id alone (or by id + a permission model that never
 * compares workspaces), so a handler that forwards a caller-supplied id lets
 * one workspace read, edit or delete another's data.
 *
 * Every helper here is fail-closed: one query, one message, and the message
 * contains "not found" so mcp-server.ts maps it to NOT_FOUND — indistinguishable
 * from a genuinely missing id, so existence never leaks across tenants.
 *
 * Call the helper FIRST in a handler, before any service call, and pass the
 * caller-supplied id to the service only after the guard accepted it.
 */
import { checkPageAccess } from "../../page/page-permission.service.js";
import { tableOpens } from "../../base/table-access.js";
import { openProject, openTask, type ProjectPurpose, type TaskPurpose } from "../../project-access/index.js";
import { mayChangeWorkspace } from "../../../lib/workspace-guard.js";
import { McpServiceError } from "../errors.js";
import type { ToolContext } from "./types.js";

// ─── Projects, tasks and pages (spec 086) ────────────────────────────────────
// Being in the connection's workspace is not enough for them: the person who connected the assistant must be able to
// open them ("View Projects"). A closed one is "not found", like a missing id. A tool that writes is refused to guests.

/**
 * What the running tool does. Not set (outside the server): the stricter one. The right for a change is asked by the
 * service that makes it (spec 088); a tool that writes by itself names the right instead.
 */
function purposeOf(ctx: ToolContext): "read" | "take_part" {
  return ctx.purpose === "read" ? "read" : "take_part";
}

async function projectOpens(ctx: ToolContext, projectId: string | null | undefined, missing: string, purpose: ProjectPurpose = purposeOf(ctx)): Promise<void> {
  if (!projectId) throw new Error(missing);
  const opened = await openProject(ctx.prisma, projectId, ctx.connection.userId, purpose);
  if ("project" in opened) {
    if (opened.project.workspaceId === ctx.connection.workspaceId) return;
  } else if (opened.error === "FORBIDDEN") throw new Error(`Forbidden: ${opened.message}`);
  throw new Error(missing);
}

async function taskOpens(ctx: ToolContext, taskId: string | null | undefined, missing: string, purpose: TaskPurpose = purposeOf(ctx)): Promise<void> {
  if (!taskId) throw new Error(missing);
  const opened = await openTask(ctx.prisma, taskId, ctx.connection.userId, purpose);
  if ("task" in opened) {
    if (opened.task.workspaceId === ctx.connection.workspaceId) return;
  } else if (opened.error === "FORBIDDEN") throw new Error(`Forbidden: ${opened.message}`);
  throw new Error(missing);
}

/** A page of the connection's workspace that the person may read. `allowDeleted` is for tools that bring one back. */
export async function assertPageOpens(
  ctx: ToolContext,
  pageId: string | null | undefined,
  missing = "Page not found",
  options: { allowDeleted?: boolean } = {},
): Promise<void> {
  const page = pageId
    ? await ctx.prisma.page.findFirst({
        where: { id: pageId, workspaceId: ctx.connection.workspaceId, ...(options.allowDeleted ? {} : { deletedAt: null }) },
        select: { id: true },
      })
    : null;
  if (!page || !(await checkPageAccess(ctx.prisma, page.id, ctx.connection.userId, "view", options))) throw new Error(missing);
}

export type PageNeed = "view" | "comment" | "edit";

/**
 * The same for a tool that does something with the page, as the route of the app decides it: a page the person cannot
 * read is "not found", one they can only read is refused. Without a level a tool that writes asks for "edit", so that a
 * new one cannot forget it.
 */
export async function assertPageAllows(
  ctx: ToolContext,
  pageId: string | null | undefined,
  missing = "Page not found",
  need: PageNeed = purposeOf(ctx) === "read" ? "view" : "edit",
): Promise<void> {
  await assertPageOpens(ctx, pageId, missing, { allowDeleted: true });
  if (need === "view" || !pageId) return;
  if (!(await checkPageAccess(ctx.prisma, pageId, ctx.connection.userId, need, { allowDeleted: true }))) {
    throw new McpServiceError("FORBIDDEN", need === "edit" ? "You can read this page but not change it" : "You can read this page but not comment on it");
  }
}

/** For what guests may not do in the app either: wikis and page templates (`minRole: "MEMBER"` in the access manifest). */
export async function assertNotGuest(ctx: ToolContext): Promise<void> {
  if (!(await mayChangeWorkspace(ctx.prisma, ctx.connection.workspaceId, ctx.connection.userId))) {
    throw new McpServiceError("FORBIDDEN", "Guests cannot do this");
  }
}

/** Projects that are open to the person. */
export async function assertProjectInWorkspace(ctx: ToolContext, projectId: string): Promise<void> {
  await projectOpens(ctx, projectId, "Project not found");
}

/** Sections of an open project. */
export async function assertSectionInWorkspace(ctx: ToolContext, sectionId: string): Promise<void> {
  const row = await ctx.prisma.section.findFirst({ where: { id: sectionId, deletedAt: null }, select: { projectId: true } });
  await projectOpens(ctx, row?.projectId, "Section not found");
}

/** Tasks of an open project, or open by an assignment. */
export async function assertTaskInWorkspace(ctx: ToolContext, taskId: string): Promise<void> {
  await taskOpens(ctx, taskId, "Task not found");
}

/** Reports of the connection's workspace. */
export async function assertReportInWorkspace(ctx: ToolContext, reportId: string): Promise<void> {
  const row = await ctx.prisma.report.findFirst({
    where: { id: reportId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
    select: { id: true },
  });
  if (!row) throw new Error("Report not found");
}

/** Widgets of this report, which is one of the connection's workspace. */
export async function assertReportWidgetInWorkspace(ctx: ToolContext, reportId: string, widgetId: string): Promise<void> {
  const row = await ctx.prisma.reportWidget.findFirst({
    where: { id: widgetId, reportId, deletedAt: null, report: { workspaceId: ctx.connection.workspaceId, deletedAt: null } },
    select: { id: true },
  });
  if (!row) throw new Error("Report widget not found");
}

/** Sub-calendars of the connection's workspace. */
export async function assertSubCalendarInWorkspace(ctx: ToolContext, subCalendarId: string): Promise<void> {
  const row = await ctx.prisma.subCalendar.findFirst({
    where: { id: subCalendarId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
    select: { id: true },
  });
  if (!row) throw new Error("Sub-calendar not found");
}

/** Calendar events of the connection's workspace (event → sub-calendar → workspace). */
export async function assertCalendarEventInWorkspace(ctx: ToolContext, eventId: string): Promise<void> {
  const row = await ctx.prisma.calendarEvent.findFirst({
    where: { id: eventId, deletedAt: null, subCalendar: { workspaceId: ctx.connection.workspaceId, deletedAt: null } },
    select: { id: true },
  });
  if (!row) throw new Error("Event not found");
}

const CALENDAR_ENTITY_TYPES = ["PROJECT", "PROCESS_INSTANCE", "GTD_ITEM", "ROUTINE"] as const;
export type CalendarEntityType = (typeof CALENDAR_ENTITY_TYPES)[number];

/**
 * The entity a calendar-membership tool was handed must live in the
 * connection's workspace. The entity id is polymorphic (no FK), so each kind
 * resolves through its own relation.
 */
export async function assertCalendarEntityInWorkspace(
  ctx: ToolContext,
  entityType: string,
  entityId: string,
): Promise<void> {
  const ws = ctx.connection.workspaceId;
  let found = false;
  if (entityType === "PROJECT") {
    return projectOpens(ctx, entityId, "Entity not found");
  } else if (entityType === "PROCESS_INSTANCE") {
    found = (await ctx.prisma.formProcessInstance.count({ where: { id: entityId, workspaceId: ws } })) > 0;
  } else if (entityType === "GTD_ITEM") {
    found =
      (await ctx.prisma.baseRecord.count({
        where: { id: entityId, deletedAt: null, table: { workspaceId: ws, isSystemGtd: true } },
      })) > 0;
  } else if (entityType === "ROUTINE") {
    found = (await ctx.prisma.routine.count({ where: { id: entityId, workspaceId: ws, deletedAt: null } })) > 0;
  }
  if (!found) throw new Error("Entity not found");
}

/** Apps of the connection's workspace. */
export async function assertAppInWorkspace(ctx: ToolContext, appId: string): Promise<void> {
  const row = await ctx.prisma.app.findFirst({
    where: { id: appId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
    select: { id: true },
  });
  if (!row) throw new Error("App not found");
}

/** Wikis of the connection's workspace. */
export async function assertWikiInWorkspace(ctx: ToolContext, wikiId: string): Promise<void> {
  const row = await ctx.prisma.wiki.findFirst({
    where: { id: wikiId, workspaceId: ctx.connection.workspaceId },
    select: { id: true },
  });
  if (!row) throw new Error("Wiki not found");
}

/** WikiPage join rows of the connection's workspace (wikiPage → wiki → workspace). */
export async function assertWikiPageInWorkspace(ctx: ToolContext, wikiPageId: string): Promise<void> {
  const row = await ctx.prisma.wikiPage.findFirst({
    where: { id: wikiPageId, wiki: { workspaceId: ctx.connection.workspaceId } },
    select: { pageId: true },
  });
  await assertPageOpens(ctx, row?.pageId, "Wiki page not found");
}

/** Forms of the connection's workspace. */
export async function assertFormInWorkspace(ctx: ToolContext, formId: string): Promise<void> {
  const row = await ctx.prisma.form.findFirst({
    where: { id: formId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
    select: { id: true },
  });
  if (!row) throw new Error("Form not found");
}

/** Option sources of the connection's workspace. */
export async function assertOptionSourceInWorkspace(ctx: ToolContext, sourceId: string): Promise<void> {
  const row = await ctx.prisma.optionSource.findFirst({
    where: { id: sourceId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
    select: { id: true },
  });
  if (!row) throw new Error("Option source not found");
}

/** Form submissions of the connection's workspace (submission → form → workspace). */
export async function assertFormSubmissionInWorkspace(ctx: ToolContext, submissionId: string): Promise<void> {
  const row = await ctx.prisma.formSubmission.findFirst({
    where: { id: submissionId, form: { workspaceId: ctx.connection.workspaceId } },
    select: { id: true },
  });
  if (!row) throw new Error("Submission not found");
}

/** Form automations of the connection's workspace (automation → form → workspace). */
export async function assertFormAutomationInWorkspace(ctx: ToolContext, automationId: string): Promise<void> {
  const row = await ctx.prisma.formAutomation.findFirst({
    where: { id: automationId, form: { workspaceId: ctx.connection.workspaceId } },
    select: { id: true },
  });
  if (!row) throw new Error("Automation not found");
}

/** Form-process templates of the connection's workspace. */
export async function assertProcessTemplateInWorkspace(ctx: ToolContext, templateId: string): Promise<void> {
  const row = await ctx.prisma.formProcessTemplate.findFirst({
    where: { id: templateId, workspaceId: ctx.connection.workspaceId },
    select: { id: true },
  });
  if (!row) throw new Error("Template not found");
}

/** Form-process instances of the connection's workspace. */
export async function assertProcessInstanceInWorkspace(ctx: ToolContext, instanceId: string): Promise<void> {
  const row = await ctx.prisma.formProcessInstance.findFirst({
    where: { id: instanceId, workspaceId: ctx.connection.workspaceId },
    select: { id: true },
  });
  if (!row) throw new Error("Instance not found");
}

/** Process drafts of the connection's workspace. */
export async function assertProcessDraftInWorkspace(ctx: ToolContext, draftId: string): Promise<void> {
  const row = await ctx.prisma.processInstanceDraft.findFirst({
    where: { id: draftId, workspaceId: ctx.connection.workspaceId },
    select: { id: true },
  });
  if (!row) throw new Error("Draft not found");
}

/** Checklist items of the connection's workspace (item → task → workspace). */
export async function assertChecklistItemInWorkspace(ctx: ToolContext, itemId: string): Promise<void> {
  const row = await ctx.prisma.checklistItem.findFirst({ where: { id: itemId, deletedAt: null }, select: { taskId: true } });
  await taskOpens(ctx, row?.taskId, "Checklist item not found");
}

/**
 * Base records of the connection's workspace (record → table → workspace), in a table that is open to the person.
 * Used wherever a tool hands a record id to a service that looks it up by id
 * alone.
 */
export async function assertBaseRecordInWorkspace(ctx: ToolContext, recordId: string): Promise<void> {
  const row = await ctx.prisma.baseRecord.findFirst({
    where: { id: recordId, deletedAt: null, table: { workspaceId: ctx.connection.workspaceId } },
    select: { tableId: true },
  });
  if (!row || !(await tableOpens(ctx.prisma, ctx.connection.userId, row.tableId))) throw new Error("Record not found");
}

/** Notifications of the caller in the connection's workspace. */
export async function assertNotificationOwned(ctx: ToolContext, notificationId: string): Promise<void> {
  const row = await ctx.prisma.notification.findFirst({
    where: { id: notificationId, userId: ctx.connection.userId, workspaceId: ctx.connection.workspaceId },
    select: { id: true },
  });
  if (!row) throw new Error("Notification not found");
}

/** Teams of the connection's workspace. */
export async function assertTeamInWorkspace(ctx: ToolContext, teamId: string): Promise<void> {
  const row = await ctx.prisma.team.findFirst({
    where: { id: teamId, workspaceId: ctx.connection.workspaceId },
    select: { id: true },
  });
  if (!row) throw new Error("Team not found");
}

/**
 * A user who is an ACTIVE member of the connection's workspace — for tools
 * that write a user id into a row (project member, wiki expert owner). A user
 * who is not an active member is refused with the same not-found as a missing
 * id.
 */
export async function assertWorkspaceMemberUser(ctx: ToolContext, userId: string): Promise<void> {
  const row = await ctx.prisma.workspaceMember.findFirst({
    where: {
      workspaceId: ctx.connection.workspaceId,
      userId,
      isActive: true,
      workspace: { deletedAt: null },
    },
    select: { userId: true },
  });
  if (!row) throw new Error("User not found");
}

/**
 * The source entity a programmatic submission references must live in the
 * connection's workspace. `source_entity_type` selects the model; types
 * without a backing row ("direct", unknown) are not dereferenced and pass.
 */
export async function assertFormSourceEntityInWorkspace(
  ctx: ToolContext,
  sourceType: string,
  entityId: string,
): Promise<void> {
  const ws = ctx.connection.workspaceId;
  let found = false;
  if (sourceType === "page") {
    return assertPageOpens(ctx, entityId, "Source entity not found");
  } else if (sourceType === "project") {
    return projectOpens(ctx, entityId, "Source entity not found", "read");
  } else if (sourceType === "routine") {
    found = (await ctx.prisma.routine.count({ where: { id: entityId, workspaceId: ws, deletedAt: null } })) > 0;
  } else if (sourceType === "process") {
    found = (await ctx.prisma.formProcessInstance.count({ where: { id: entityId, workspaceId: ws } })) > 0;
  } else if (sourceType === "space") {
    found = (await ctx.prisma.space.count({ where: { id: entityId, workspaceId: ws, deletedAt: null } })) > 0;
  } else {
    return; // no single model behind this type — nothing to tie
  }
  if (!found) throw new Error("Source entity not found");
}

/**
 * The entity a personal-bucket tool was handed must live in the connection's
 * workspace, so a foreign id cannot be referenced (or probed for existence)
 * from the caller's own bucket.
 */
export async function assertBucketEntityInWorkspace(
  ctx: ToolContext,
  entityType: string,
  entityId: string,
): Promise<void> {
  const ws = ctx.connection.workspaceId;
  let found = false;
  // One's own bucket: reading the thing is enough, also for a guest.
  if (entityType === "TASK") {
    return taskOpens(ctx, entityId, "Entity not found", "read");
  } else if (entityType === "PROJECT") {
    return projectOpens(ctx, entityId, "Entity not found", "read");
  } else if (entityType === "SECTION") {
    const row = await ctx.prisma.section.findFirst({ where: { id: entityId, deletedAt: null }, select: { projectId: true } });
    return projectOpens(ctx, row?.projectId, "Entity not found", "read");
  } else if (entityType === "ROUTINE") {
    found = (await ctx.prisma.routine.count({ where: { id: entityId, workspaceId: ws, deletedAt: null } })) > 0;
  }
  if (!found) throw new Error("Entity not found");
}

// ─── Review round (T076, M2): connection-boundary helpers ────────────────────
// A service membership check is NOT a tenancy tie: a person can be a member of
// several workspaces, and a connection is bound to ONE. Every helper in this
// section compares the row's workspace to `ctx.connection.workspaceId` — the
// M2 rule — and answers the same not-found as a missing id.

/** Routines of the connection's workspace. */
export async function assertRoutineInWorkspace(ctx: ToolContext, routineId: string): Promise<void> {
  const row = await ctx.prisma.routine.findFirst({
    where: { id: routineId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
    select: { id: true },
  });
  if (!row) throw new Error("Routine not found");
}

/** Routine tasks of the connection's workspace; returns the parent routine id. */
export async function assertRoutineTaskInWorkspace(
  ctx: ToolContext,
  routineTaskId: string,
): Promise<{ routineId: string }> {
  const row = await ctx.prisma.routineTask.findFirst({
    where: { id: routineTaskId, routine: { workspaceId: ctx.connection.workspaceId, deletedAt: null } },
    select: { routineId: true },
  });
  if (!row) throw new Error("Routine task not found");
  return { routineId: row.routineId };
}

/** Process Templates (feature 031) of the connection's workspace. */
export async function assertProcessInWorkspace(ctx: ToolContext, processTemplateId: string): Promise<void> {
  const row = await ctx.prisma.processTemplate.findUnique({ where: { id: processTemplateId }, select: { projectId: true } });
  await projectOpens(ctx, row?.projectId, "Process template not found");
}

/** Process-checklist templates of the connection's workspace. */
export async function assertProcessChecklistTemplateInWorkspace(ctx: ToolContext, templateId: string): Promise<void> {
  const row = await ctx.prisma.processChecklistTemplate.findFirst({
    where: { id: templateId, workspaceId: ctx.connection.workspaceId },
    select: { id: true },
  });
  if (!row) throw new Error("Template not found");
}

/** Process-checklist runs of the connection's workspace. */
export async function assertProcessChecklistRunInWorkspace(ctx: ToolContext, runId: string): Promise<void> {
  const row = await ctx.prisma.processChecklistRun.findFirst({
    where: { id: runId, workspaceId: ctx.connection.workspaceId },
    select: { id: true },
  });
  if (!row) throw new Error("Run not found");
}

/** Process-checklist run items of the connection's workspace. */
export async function assertProcessChecklistRunItemInWorkspace(ctx: ToolContext, runItemId: string): Promise<void> {
  const row = await ctx.prisma.processChecklistRunItem.findFirst({
    where: { id: runItemId, run: { workspaceId: ctx.connection.workspaceId } },
    select: { id: true },
  });
  if (!row) throw new Error("Run item not found");
}

/** Project custom fields (columns) of the connection's workspace. */
export async function assertProjectFieldInWorkspace(ctx: ToolContext, fieldId: string): Promise<void> {
  const row = await ctx.prisma.customField.findUnique({ where: { id: fieldId }, select: { projectId: true } });
  await projectOpens(ctx, row?.projectId, "Field not found");
}

/** Task comments of the connection's workspace (comment → task → workspace). */
export async function assertTaskCommentInWorkspace(ctx: ToolContext, commentId: string): Promise<void> {
  const row = await ctx.prisma.comment.findUnique({ where: { id: commentId }, select: { taskId: true } });
  await taskOpens(ctx, row?.taskId, "Comment not found");
}

/** Attachments of the connection's workspace (direct task anchor, or via comment). */
export async function assertAttachmentInWorkspace(ctx: ToolContext, attachmentId: string): Promise<void> {
  const row = await ctx.prisma.attachment.findUnique({
    where: { id: attachmentId },
    select: { taskId: true, comment: { select: { taskId: true } } },
  });
  await taskOpens(ctx, row?.taskId ?? row?.comment?.taskId, "Attachment not found");
}

/** Whiteboards of the connection's workspace. */
export async function assertWhiteboardInWorkspace(ctx: ToolContext, whiteboardId: string): Promise<void> {
  const row = await ctx.prisma.whiteboard.findFirst({
    where: { id: whiteboardId, workspaceId: ctx.connection.workspaceId, deletedAt: null },
    select: { homePageId: true },
  });
  if (!row) throw new Error("Whiteboard not found");
  // A board on a page follows its page.
  if (row.homePageId) await assertPageOpens(ctx, row.homePageId, "Whiteboard not found");
}

/** Library folders (whiteboard or diagram hierarchy) of the connection's workspace. */
export async function assertWhiteboardFolderInWorkspace(
  ctx: ToolContext,
  kind: string,
  folderId: string,
): Promise<void> {
  const ws = ctx.connection.workspaceId;
  const found =
    kind === "diagram"
      ? await ctx.prisma.diagramFolder.findFirst({ where: { id: folderId, workspaceId: ws, deletedAt: null }, select: { id: true } })
      : await ctx.prisma.whiteboardFolder.findFirst({ where: { id: folderId, workspaceId: ws, deletedAt: null }, select: { id: true } });
  if (!found) throw new Error("Folder not found");
}

/** Pages of the connection's workspace (shared helper for the diagrams module). */
export async function assertPageInWorkspace(ctx: ToolContext, pageId: string): Promise<void> {
  await assertPageOpens(ctx, pageId);
  await assertPageAllows(ctx, pageId);
}

/** Tags of the connection's workspace. */
export async function assertTagInWorkspace(ctx: ToolContext, tagId: string): Promise<void> {
  const row = await ctx.prisma.tag.findFirst({
    where: { id: tagId, workspaceId: ctx.connection.workspaceId },
    select: { id: true },
  });
  if (!row) throw new Error("Tag not found");
}

/** A personal bucket of the CONNECTION'S USER — buckets are not shareable. */
export async function assertBucketOwned(ctx: ToolContext, bucketId: string): Promise<void> {
  const row = await ctx.prisma.bucket.findFirst({
    where: { id: bucketId, userId: ctx.connection.userId },
    select: { id: true },
  });
  if (!row) throw new Error("Bucket not found");
}

/** Cross-entity link targets: project / task / section of the connection's workspace. */
export async function assertCrossEntityTargetInWorkspace(
  ctx: ToolContext,
  entityType: string,
  entityId: string,
): Promise<void> {
  if (entityType === "project") return projectOpens(ctx, entityId, "Entity not found", "read");
  if (entityType === "task") return taskOpens(ctx, entityId, "Entity not found", "read");
  if (entityType === "section") {
    const row = await ctx.prisma.section.findFirst({ where: { id: entityId, deletedAt: null }, select: { projectId: true } });
    return projectOpens(ctx, row?.projectId, "Entity not found", "read");
  }
  throw new Error("Entity not found");
}
