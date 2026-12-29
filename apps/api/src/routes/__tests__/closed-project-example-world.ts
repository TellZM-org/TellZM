/**
 * closed-project-world.ts with one of everything else that a request or an assistant tool can ask for: what hangs on pages
 * and tasks, runs, forms, publications, versions, notes of the outside. For the tests that call everything (spec 086, FR-020).
 *
 * What belongs to a project has the word of its project in its name. What belongs to the workspace has a harmless name.
 */
import { afterAll } from "vitest";
import type { Prisma } from "@prisma/client";
import type { FormProcessTemplateSpec } from "@axon/shared-types";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { triggerInstance } from "../../services/form-process/engine.service.js";
import { createFromSpec } from "../../services/form-process/template.service.js";
import { logRoleAudit } from "../../services/role.service.js";
import { saveSnapshot } from "../../services/reports/snapshots/save.service.js";
import { closedProjectWorld, type ClosedProjectWorld, type ProjectThings } from "./closed-project-world.js";

const text = (words: string): Prisma.InputJsonObject => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: words }] }] });
/** A box for a board. */
export const SHAPE = {
  groupIds: [], x: 0, y: 0, width: 9, height: 9, rotation: 0, zIndex: 0, locked: false, type: "rectangle", content: "New",
  style: { fill: "#ffffff", stroke: "#000000", strokeWidth: 1, strokeStyle: "solid", opacity: 1 },
};
/** The day of the saved figures. */
export const SAVED_DAY = "2027-01-04";

/** An id of the right shape that nobody ever gave. */
export const invented = (name: string): string => `clinvented${name.toLowerCase()}000000000000000`.slice(0, 25);

/** resetDb() leaves this table alone, and other test files count its rows. */
const noKits = () => prisma.appTemplate.deleteMany({ where: { key: { startsWith: "kit-" } } });
afterAll(noKits);

type Shared = Awaited<ReturnType<typeof addShared>>;

/** Things of the workspace that all projects use. */
async function addShared(w: ClosedProjectWorld) {
  const { workspaceId, tableId, spaceId, recordId } = w;
  const owner = w.olaf.id;
  const by = { workspaceId, createdById: owner };
  const tag = await prisma.tag.create({ data: { workspaceId, name: "Red", color: "#ff0000" } });

  // Templates, forms, tables
  const template = await prisma.pageTemplate.create({ data: { workspaceId, name: "Weekly", authorId: owner, currentVersion: 2, status: "published" } });
  const [first, second] = await Promise.all(
    [1, 2].map((version) => prisma.pageTemplateVersion.create({ data: { templateId: template.id, version, blocks: [], variables: [], actions: [], conditions: [] } })),
  );
  const plan = await prisma.template.create({ data: { workspaceId, name: "Plan", isGlobal: true, isPublished: true, structure: { project: { name: "Plan" }, sections: [], tasks: [] } } });
  await noKits();
  const appTemplate = await prisma.appTemplate.create({ data: { key: `kit-${workspaceId}`, name: "Kit", description: "Kit", blueprint: { components: [], wires: [] } } });
  await prisma.baseTable.update({ where: { id: tableId }, data: { primaryFieldId: w.titleFieldId } });
  const relationField = await prisma.baseField.create({ data: { tableId, name: "Related", type: "relation", config: {}, position: 2 } });
  const fields = [{ key: "wish", type: "text", label: "Wish", required: false }];
  const form = await prisma.form.create({
    data: { ...by, slug: "request", name: "Request", tableId, status: "published", publicEnabled: true, publicToken: `public-${workspaceId}`, fields, fieldMappings: [] },
  });
  const source = (entityType: string) => prisma.optionSource.create({ data: { ...by, name: entityType, type: "entity_list", entityType } });
  const projectSource = await source("projects");
  await source("sections");
  const view = await prisma.baseView.create({ data: { ...by, sourceKind: "custom", sourceId: tableId, name: "All", type: "grid", config: {}, privacy: "workspace" } });
  const viewShare = await prisma.baseViewShare.create({ data: { viewId: view.id, token: `view-${workspaceId}`, createdById: owner } });
  const dataApi = await prisma.dataTableApi.create({ data: { ...by, tableId, name: "Out", token: `api-${workspaceId}`, accessMode: "public", publicAcknowledgedAt: new Date(), exposedFieldIds: [w.titleFieldId] } });
  const formViewToken = `form-view-${workspaceId}`;
  await prisma.baseView.create({
    data: { ...by, sourceKind: "custom", sourceId: tableId, name: "Ask", type: "form", privacy: "workspace", config: { typeConfig: { type: "form", token: formViewToken, title: "Ask", requiresAuth: false, visibleFieldIds: [w.titleFieldId, w.linkFieldId] } } },
  });
  const formula = await prisma.formula.create({ data: { ...by, name: "Sum", slug: "sum", template: "{{ 1 + 1 }}", token: `formula-${workspaceId}`, ownerId: owner } });
  await prisma.formulaVersion.create({ data: { formulaId: formula.id, version: 1, template: "{{ 1 }}", declaredInputs: [], readsPlatformData: false, createdById: owner } });
  const integration = await prisma.integration.create({ data: { ...by, provider: "GENERIC_REST", name: "Orders", config: {}, credentials: {} } });

  // The entry of the space
  const inSpace = await prisma.spaceTag.create({ data: { spaceId, name: "Blue" } });
  await prisma.spaceEntryTag.create({ data: { entryId: recordId, tagId: inSpace.id } });
  await prisma.spacePin.create({ data: { spaceId, entryId: recordId, pinnedById: owner } });
  await prisma.spaceComment.create({ data: { entryId: recordId, authorId: owner, content: text("Fine") } });
  await prisma.spaceReaction.create({ data: { entryId: recordId, userId: owner, reactionType: "like" } });
  await prisma.spaceVote.create({ data: { entryId: recordId, userId: owner, direction: "up" } });
  await prisma.spaceFollow.create({ data: { entryId: recordId, userId: owner } });

  // Boards, routines, lists, calendars, reports
  const board = await prisma.whiteboard.create({ data: { workspaceId, title: "Shelf", ownerId: owner } });
  const folder = await prisma.whiteboardFolder.create({ data: { workspaceId, name: "Drawer", ownerId: owner } });
  const diagramFolder = await prisma.diagramFolder.create({ data: { workspaceId, name: "Drawer", ownerId: owner } });
  const routine = await prisma.routine.create({
    data: { workspaceId, creatorId: owner, name: "Rounds", frequency: "DAILY", startDate: new Date("2027-01-01"), participants: { create: [w.olaf, w.lena, w.gina, w.nils].map(({ id }) => ({ userId: id })) } },
  });
  const step = await prisma.routineTask.create({ data: { routineId: routine.id, title: "Look" } });
  const routineRun = await prisma.routineRun.create({ data: { routineId: routine.id, scheduledAt: new Date("2027-01-02") } });
  await prisma.routineRunTask.create({ data: { runId: routineRun.id, routineTaskId: step.id } });
  const list = await prisma.processChecklistTemplate.create({ data: { ...by, name: "Opening", items: { create: { title: "Unlock" } } }, include: { items: true } });
  const listRun = await prisma.processChecklistRun.create({ data: { templateId: list.id, workspaceId, startedById: owner, items: { create: { itemId: list.items[0]!.id } } } });
  const event = await prisma.calendarEvent.create({ data: { subCalendarId: w.calendarId, createdById: owner, title: "Inventory", startDate: new Date("2027-03-10") } });
  await prisma.radarFilterPreset.create({ data: { ...by, name: "Mine", config: {} } });
  const reportTemplate = await prisma.reportTemplate.create({ data: { ...by, name: "Usual", widgetConfigs: [] } });
  await prisma.reportSchedule.create({ data: { reportId: w.reportId, runAsUserId: owner, nextRunAt: new Date("2027-01-02") } });
  const widget = await prisma.reportWidget.findFirstOrThrow({ where: { reportId: w.reportId, widgetType: "BAR_CHART" } });

  const bucket = await prisma.bucket.create({ data: { userId: owner, name: "Mine" } });
  const dataExport = await prisma.dataExportJob.create({ data: { scope: "WORKSPACE", targetId: workspaceId, requestedById: owner } });

  // Assistants of the four, each with a call in its list that named C
  const client = await prisma.oAuthClient.create({ data: { clientId: `client_${workspaceId}`, name: "Assistant", vendor: "other", redirectUris: [] } });
  const connect = ({ id: userId }: { id: string }) =>
    prisma.assistantConnection.create({
      data: {
        userId, workspaceId, oauthClientId: client.id, accessTokenHash: `a_${userId}`, refreshTokenHash: `r_${userId}`, scopes: [],
        accessTokenExpiresAt: new Date("2030-01-01"), refreshTokenExpiresAt: new Date("2030-01-01"),
      },
    });
  const connections = { olaf: (await connect(w.olaf)).id, lena: (await connect(w.lena)).id, gina: (await connect(w.gina)).id, nils: (await connect(w.nils)).id };
  await prisma.mCPToolInvocation.createMany({
    data: Object.entries(connections).map(([name, connectionId]) => ({
      connectionId, userId: w[name as "olaf"].id, workspaceId, assistantVendor: "other", toolName: "get_project",
      paramsSummary: { projectId: w.c.projectId }, resultStatus: "ok", durationMs: 1,
    })),
  });
  return {
    relationFieldId: relationField.id, tagId: tag.id, templateId: template.id, versionId: first!.id, nextVersionId: second!.id, planId: plan.id, formId: form.id, formToken: form.publicToken!, sourceId: projectSource.id,
    tableViewId: view.id, viewToken: viewShare.token, dataApiId: dataApi.id, dataApiToken: dataApi.token, formViewToken, appTemplateId: appTemplate.id, bucketId: bucket.id, bucketOfLenaId: w.bucketId, exportId: dataExport.id, formulaId: formula.id, formulaToken: formula.token,
    integrationId: integration.id, spaceTagId: inSpace.id, shelfBoardId: board.id, folderId: folder.id, diagramFolderId: diagramFolder.id,
    routineId: routine.id, routineTaskId: step.id, routineRunId: routineRun.id, checklistId: list.id, checklistRunId: listRun.id,
    checklistRunItemId: list.items[0]!.id, eventId: event.id, reportTemplateId: reportTemplate.id, widgetId: widget.id, connections,
  };
}

/** Start → a stage that is a project of its own, made from the process of `things`. */
async function startRun(w: ClosedProjectWorld, things: ProjectThings, shared: Shared, holder: string) {
  const by = (userId: string) => ({ type: "user" as const, userId });
  const spec: FormProcessTemplateSpec = {
    name: "Order",
    triggerFormRef: "start",
    masterTableId: w.tableId,
    nodes: [
      { ref: "start", formId: shared.formId, label: "Start", ownerResolver: by(w.olaf.id) },
      { ref: "build", formId: "", nodeType: "project_step", processTemplateId: things.processId, label: "Build", ownerResolver: by(holder) },
      { ref: "check", formId: shared.formId, label: "Check", ownerResolver: by(w.olaf.id), isTerminal: true },
    ],
    edges: [
      { fromRef: "start", toRef: "build", kind: "forward", trigger: "on_submit" },
      { fromRef: "build", toRef: "check", kind: "forward", trigger: "on_submit" },
    ],
  };
  const made = await createFromSpec(prisma, w.workspaceId, w.olaf.id, spec);
  if (!("data" in made) || !("templateId" in made.data)) throw new Error(JSON.stringify(made));
  const { templateId: runTemplateId } = made.data;
  await prisma.formProcessTemplate.update({ where: { id: runTemplateId }, data: { status: "PUBLISHED" } });
  const started = await triggerInstance(prisma, runTemplateId, w.olaf.id, {});
  if ("error" in started) throw new Error(started.message);
  const { instanceId: processRunId } = started.data;
  const project = await prisma.project.findFirstOrThrow({ where: { sourceFormProcessInstanceId: processRunId }, include: { tasks: true } });
  // A run whose name is the name of its project
  await prisma.formProcessTemplate.update({ where: { id: runTemplateId }, data: { nameParts: { parts: [{ source: "project" }] } } });
  const { masterRecordId } = await prisma.formProcessInstance.findUniqueOrThrow({ where: { id: processRunId } });
  await prisma.baseRecord.update({ where: { id: masterRecordId! }, data: { sourceEntityName: project.name } });
  return { runTemplateId, processRunId, runProjectId: project.id, runTaskIds: project.tasks.map(({ id }) => id) };
}

/** What hangs on a project beside closed-project-world.ts. */
async function addDetails(w: ClosedProjectWorld, things: ProjectThings, word: string, shared: Shared, holder: string) {
  const { workspaceId, tableId } = w;
  const owner = w.olaf.id;
  const by = { workspaceId, createdById: owner };
  const { pageId, taskId, projectId, sectionId, processId } = things;
  const { id: memberId } = await prisma.projectMember.findFirstOrThrow({ where: { projectId, ...(word === "ZZOPEN" ? { userId: w.lena.id } : {}) }, orderBy: { userId: "desc" } });

  const members = await prisma.projectMember.findMany({ where: { projectId }, select: { userId: true, role: true } });
  const spare = await prisma.project.create({ data: { workspaceId, name: `${word} spare`, slug: `spare-${projectId}`, members: { create: members } } });

  // On the task
  await prisma.task.update({ where: { id: things.secondId }, data: { assigneeId: owner } });
  await prisma.bucketAssignment.createMany({
    data: [["TASK", taskId], ["PROJECT", projectId]].map(([entityType, entityId]) => ({ bucketId: shared.bucketId, userId: owner, entityType: entityType!, entityId: entityId! })),
  });
  await prisma.taskTag.create({ data: { taskId, tagId: shared.tagId } });
  await prisma.checklistFeedbackFlag.create({ data: { checklistItemId: things.itemId, flaggedById: owner, reason: `${word} flag` } });
  const done = await prisma.task.create({
    data: { workspaceId, projectId, sectionId, title: `${word} done`, status: "done", creatorId: owner, assigneeId: owner, completedAt: new Date() },
  });

  // On the page
  const block = (type: string, position: number, props: Prisma.InputJsonObject = {}, on = pageId) =>
    prisma.pageBlock.create({ data: { pageId: on, type, props, content: {}, plainText: "", position, createdById: owner } });
  const automation = await prisma.pageAutomation.create({
    data: { pageId, name: `${word} automation`, triggerType: "status_changed", triggerConfig: {}, actions: [], createdById: owner },
  });
  await prisma.pageAutomationLog.create({ data: { automationId: automation.id, triggerEvent: { title: word }, results: [], status: "ok", durationMs: 1 } });
  const share = await prisma.pagePermission.create({ data: { pageId, subjectType: "user", subjectId: owner, level: "full", grantedById: owner } });
  await prisma.pagePin.create({ data: { userId: owner, pageId } });
  await prisma.pageView.createMany({ data: [owner, w.lena.id].map((viewerId) => ({ pageId, workspaceId, viewerId })) });
  await prisma.page.update({ where: { id: things.subPageId }, data: { ownerId: w.tarek.id } });
  await prisma.pagePermission.create({ data: { pageId: things.subPageId, subjectType: "user", subjectId: owner, level: "full", grantedById: owner } });
  // Only its maker, an owner or an admin changes a wiki or a schedule: Lena in her own project.
  const maker = word === "ZZOPEN" ? w.lena.id : owner;
  const wiki = await prisma.wiki.create({ data: { workspaceId, name: "Notes", homePageId: things.subPageId, reviewCadenceDays: 1, createdById: maker } });
  const wikiPage = await prisma.wikiPage.create({ data: { wikiId: wiki.id, pageId, expertOwnerId: owner, createdAt: new Date("2026-01-01") } });
  await prisma.templateInstance.create({
    data: { pageId, templateId: shared.templateId, versionId: shared.versionId, variableValues: {}, upgradeStatus: "upgrade_available" },
  });
  const question = { key: "q", label: `${word} question`, type: "text", required: false };
  const form = await block("form", 2, { fields: [question], targetType: "none", targetId: "" });
  const button = await block("button", 3, { label: `${word} button`, actions: [] });
  const answer = await prisma.formSubmission.create({
    data: { pageId, blockId: form.id, submitterId: owner, values: { q: `${word} answer` }, targetType: "none", targetId: "" },
  });
  const box = (id: string) => ({ ...SHAPE, id, content: `${word} box` });
  const scene = { shapes: [box("one"), box("two"), box("three")], connections: [{ id: "line", fromShapeId: "one", toShapeId: "two", arrowType: "simple", label: `${word} line`, style: SHAPE.style }], groups: [{ id: "pair", shapeIds: ["one", "two"], parentGroupId: null }], viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1 };
  const board = await prisma.whiteboard.create({ data: { workspaceId, title: `${word} board`, ownerId: owner, homePageId: pageId, scene } });
  const xml = `<mxfile><diagram name="${word} plan"><mxGraphModel><root><mxCell id="0"/><mxCell id="1" parent="0" value="${word} box"/></root></mxGraphModel></diagram></mxfile>`;
  const diagram = await prisma.whiteboard.create({ data: { workspaceId, title: `${word} diagram`, kind: "diagram", ownerId: owner, homePageId: pageId, scene: { drawioXml: xml } } });
  const boardShare = await prisma.whiteboardPermission.create({
    data: { whiteboardId: shared.shelfBoardId, subjectType: "USER", subjectId: word === "ZZOPEN" ? w.lena.id : owner, level: "EDIT", grantedById: owner },
  }).catch(() => prisma.whiteboardPermission.findFirstOrThrow({ where: { whiteboardId: shared.shelfBoardId } }));
  const embed = await block("whiteboard_embed", 4, { whiteboardId: board.id });
  await prisma.whiteboard.update({ where: { id: board.id }, data: { homeBlockId: embed.id } });
  await block("whiteboard_embed", 5, { whiteboardId: shared.shelfBoardId });
  const synced = await block("paragraph", 6, { canonicalBlockId: things.blockId }, things.subPageId);
  await prisma.syncedBlockRef.create({ data: { canonicalBlockId: things.blockId, hostPageId: things.subPageId, hostBlockId: synced.id } });
  const removed = await prisma.page.create({ data: { workspaceId, projectId, title: `${word} deleted page`, ownerId: owner, deletedAt: new Date(), deletedById: owner } });
  const thirdPage = await prisma.page.create({ data: { workspaceId, projectId, title: `${word} third page`, ownerId: owner, status: "published" } });
  const removedBoard = await prisma.whiteboard.create({
    data: { workspaceId, title: `${word} deleted board`, ownerId: owner, homePageId: pageId, deletedAt: new Date() },
  });
  const publication = await prisma.publishedPage.create({ data: { pageId, workspaceId, slug: `${word}-${projectId}`.toLowerCase(), publishedById: owner } });
  const schedule = await prisma.pageSchedule.create({
    data: {
      ...by, createdById: maker, templateId: shared.templateId, name: `${word} schedule`, cronExpression: "0 8 * * 1", timezone: "UTC", variableExpressions: {},
      targetProjectId: projectId, nextRunAt: new Date("2027-03-12"),
    },
  });
  const snapshot = (entityType: "PAGE" | "WHITEBOARD", entityId: string) =>
    prisma.entitySnapshot.create({
      data: { workspaceId, entityType, entityId, sequence: 1, snapshot: { title: `${word} version`, blocks: [] }, source: "USER", authorId: owner, label: `${word} label` },
    });
  const pageVersion = await snapshot("PAGE", pageId);
  await snapshot("WHITEBOARD", board.id);
  const job = await prisma.pageExportJob.create({ data: { workspaceId, pageId, userId: w.lena.id, format: "markdown" } });
  const portal = await prisma.guestPortal.create({ data: { ...by, name: "Suppliers", rootPageId: pageId } });
  const visitor = await prisma.guestAccount.create({ data: { portalId: portal.id, email: `visitor-${portal.id}@example.test`, invitedById: owner } });
  await prisma.guestPageAccess.create({ data: { guestId: visitor.id, pageId } });

  // Things of the workspace that name the project
  await prisma.formLink.create({ data: { formId: shared.formId, entityType: "project", entityId: projectId } });
  await prisma.formLink.create({ data: { formId: shared.formId, entityType: "page", entityId: pageId } });
  const entry = await prisma.formSubmission.create({
    data: {
      formId: shared.formId, submitterId: owner, values: { wish: "Paint" }, targetType: "base_table", targetId: tableId, sourceType: "project",
      sourceEntityId: projectId, sourceEntityName: `${word} place`,
    },
  });
  const formAutomation = await prisma.formAutomation.create({
    data: { formId: shared.formId, name: "Task from a form", triggerType: "submission_created", actions: [{ type: "create_task", config: { projectId, title: "From a form" } }], createdById: owner },
  });
  await prisma.baseRecord.create({
    data: { tableId, values: { [w.titleFieldId]: "From there" }, createdById: owner, sourceType: "project", sourceEntityId: projectId, sourceEntityName: `${word} place` },
  });
  const mapping = await prisma.integrationMapping.create({
    data: { integrationId: shared.integrationId, direction: "INBOUND", sourceEntity: "order", targetEntity: "task", fieldMap: { title: "title" } },
  });
  await prisma.integrationSyncLog.create({ data: { integrationId: shared.integrationId, mappingId: mapping.id, direction: "INBOUND", recordsIn: 1 } });
  const part = { appId: w.appId, kind: "PROJECT" as const, primitiveId: projectId };
  const component = await prisma.appComponent.upsert({ where: { appId_kind_primitiveId: part }, create: { ...part, label: "Board" }, update: {} });
  const instance = await prisma.appInstanceRecord.create({ data: { appId: w.appId, name: "Launch", projectId, pageId, createdById: owner } });
  const wire = await prisma.appWire.create({
    data: { appId: w.appId, sourceComponentId: component.id, sourceEvent: "task.created", targetAction: "task.create", actionConfig: { projectId, title: "From an app" } },
  });
  const workflow = await prisma.workflow.create({ data: { ...by, projectId, name: "Follow up", ownerId: owner } });
  const rule = await prisma.workflowRule.create({
    data: {
      workflowId: workflow.id, trigger: { type: "task.created", config: { projectId } }, triggerType: "task.created", conditions: { match: "all", items: [] }, steps: [], schemaVersion: 2,
    },
  });
  const run = await prisma.workflowRun.create({
    data: {
      workflowId: workflow.id, ruleId: rule.id, status: "SUCCESS", itemKind: "task", itemId: taskId, eventType: "task.created",
      input: { task: { id: taskId, title: `${word} task`, projectId } }, output: { title: `${word} result` },
    },
  });
  const approval = await prisma.workflowApproval.create({
    data: { workflowId: workflow.id, contentHash: "h", definition: {}, elevatedSteps: [], status: "PENDING", requestedById: owner },
  });
  await prisma.webhookDelivery.create({ data: { endpointId: w.endpointId, event: "task.updated", payload: { task: { id: taskId, title: `${word} sent`, projectId } } } });
  await prisma.subCalendarMembership.createMany({
    data: [["TASK", taskId], ["PROJECT", projectId]].map(([entityType, entityId]) => ({ subCalendarId: w.calendarId, entityType: entityType!, entityId: entityId!, createdById: owner })),
    skipDuplicates: true,
  });
  await prisma.permissionAuditLog.create({
    data: {
      workspaceId, actorId: owner, action: "GRANT", subjectType: "USER", subjectId: owner, resourceType: "PROJECT", resourceId: projectId, newLevel: "VIEW",
    },
  });
  await logRoleAudit(prisma, workspaceId, owner, "project_member_added", { targetType: "project", targetId: projectId, after: { userId: owner, role: "ADMIN", word } });
  await prisma.processOwnerHistory.create({ data: { processTemplateId: processId, field: "TEAM", newTeamId: w.teamId, changedById: owner } });

  // A process with a stage that is a project like this one
  const processRun = await startRun(w, things, shared, holder);
  const draft = await prisma.processInstanceDraft.create({
    data: { workspaceId, templateId: processRun.runTemplateId, values: { start: { wish: "Paint" } }, createdById: holder, lastEditedById: holder },
  });
  await prisma.processInstanceDraftRevision.create({ data: { draftId: draft.id, version: 1, valuesSnapshot: {}, fieldUpdatedAtSnapshot: {}, takenById: owner } });
  await prisma.formProcessComment.create({ data: { instanceId: processRun.processRunId, authorId: owner, content: text("Go") } });
  return {
    ...things, ...processRun, draftId: draft.id, memberId, doneId: done.id, automationId: automation.id, shareId: share.id, formBlockId: form.id, buttonId: button.id,
    answerId: answer.id, boardId: board.id, diagramId: diagram.id, wikiId: wiki.id, wikiPageId: wikiPage.id, boardShareId: boardShare.id, embedId: embed.id, removedPageId: removed.id, thirdPageId: thirdPage.id, spareProjectId: spare.id, removedBoardId: removedBoard.id,
    publicationId: publication.id, publicSlug: publication.slug, scheduleId: schedule.id, pageVersionId: pageVersion.id, snapshotId: pageVersion.id, jobId: job.id,
    portalId: portal.id, visitorId: visitor.id, submissionId: entry.id, formAutomationId: formAutomation.id, mappingId: mapping.id,
    componentId: component.id, instanceId: instance.id, wireId: wire.id, workflowId: workflow.id, workflowRuleId: rule.id, workflowRunId: run.id,
    approvalId: approval.id,
  };
}

/** The ids of one project and of everything that belongs to it or names it. */
export type Things = Awaited<ReturnType<typeof addDetails>>;

/** What belongs to the project itself. The other ids of `addDetails` are things of the workspace that name it: a wire, a run, a wiki. */
const contentOf = (t: Things): string[] => [
  t.memberId, t.doneId, t.automationId, t.shareId, t.formBlockId, t.buttonId, t.answerId, t.boardId, t.diagramId, t.embedId, t.removedPageId, t.removedBoardId,
  t.pageVersionId, t.thirdPageId, t.spareProjectId, t.runProjectId, ...t.runTaskIds,
];

export async function exampleWorld() {
  // Made in beforeAll, before setup.ts empties the tables: without this the rows of the file before stay in every copy.
  await resetDb();
  const w = await closedProjectWorld();
  const shared = await addShared(w);
  const a = await addDetails(w, w.a, "ZZOPEN", shared, w.lena.id);
  const b = await addDetails(w, w.b, "ZZCLOSED", shared, w.olaf.id);
  const c = await addDetails(w, w.c, "ZZCLOSED", shared, w.tarek.id);
  // An open invitation of a guest names the projects chosen in it.
  await prisma.workspaceMember.create({
    data: {
      role: "GUEST", isActive: false, inviteProjectIds: [a, b, c].map((t) => t.projectId),
      workspace: { connect: { id: w.workspaceId } },
      user: { create: { clerkId: `placeholder_${w.workspaceId}`, email: `invited-${w.workspaceId}@test.local`, name: "Invited" } },
    },
  });
  const saved = await saveSnapshot(prisma, {
    reportId: w.reportId, workspaceId: w.workspaceId, day: SAVED_DAY, timeZone: "UTC", runAsUserId: w.olaf.id, replace: true,
  });
  // A relation or grant stays in its list as something closed, so its own id may be read.
  const staying = new Set([b, c].flatMap((t) => [t.relationId, t.taskRelationId, t.entryLinkId, t.grantId]));
  const closedIds = [...w.closedIds.filter((id) => !staying.has(id)), ...[b, c].flatMap(contentOf)];
  return { ...w, ...shared, a, b, c, saved, closedIds };
}
export type ExampleWorld = Awaited<ReturnType<typeof exampleWorld>>;

/** More of everything in B and C, for figures and totals: whoever cannot open them must not notice. */
export async function busyDay(w: ExampleWorld): Promise<void> {
  const { workspaceId } = w;
  const [owner, now] = [w.olaf.id, new Date()];
  for (const { projectId, sectionId, processId, pageId } of [w.b, w.c]) {
    const make = (over: Partial<Prisma.TaskUncheckedCreateInput> = {}) =>
      prisma.task.create({ data: { workspaceId, projectId, sectionId, title: "ZZCLOSED more", status: "todo", creatorId: owner, assigneeId: owner, ...over } });
    const task = await make({ dueDate: new Date("2026-01-01"), priority: "URGENT" });
    await make({ dueDate: new Date("2027-03-12") });
    await make({ status: "done", completedAt: now, assigneeId: w.tarek.id });
    await make({ deletedAt: now, deletedById: owner });
    const child = { taskId: task.id };
    await prisma.timeEntry.create({ data: { ...child, userId: owner, duration: 60 } });
    await prisma.attachment.create({ data: { ...child, workspaceId, name: "ZZCLOSED more.txt", url: "/uploads/more.txt", mimeType: "text/plain", sizeBytes: 5000, uploadedBy: owner } });
    await prisma.comment.create({ data: { ...child, authorId: owner, body: text("ZZCLOSED more") } });
    await prisma.activityLog.create({ data: { ...child, actorId: owner, type: "task.updated", after: {} } });
    await prisma.teamPinnedTask.create({ data: { teamId: w.teamId, taskId: task.id, pinnedBy: owner } });
    await prisma.processErrorLog.create({ data: { ...child, workspaceId, processTemplateId: processId, reasonCategory: "EXTERNAL_DELAY", reportedById: owner } });
    await prisma.section.create({ data: { projectId, name: "ZZCLOSED more" } });
    const page = await prisma.page.create({ data: { workspaceId, projectId, title: "ZZCLOSED more page", ownerId: owner, status: "published" } });
    await prisma.pageView.createMany({ data: [page.id, pageId].map((id) => ({ pageId: id, workspaceId, viewerId: owner })) });
    await prisma.pageComment.create({ data: { pageId, authorId: owner, content: text("ZZCLOSED more") } });
  }
  await prisma.project.create({ data: { workspaceId, name: "ZZCLOSED more", slug: "zzclosed-more", spaceId: w.spaceId, members: { create: { userId: owner, role: "OWNER" } } } });
}

/** The same names, each with an id of its own that nobody ever gave. Those in `real` keep theirs. */
export function inventedThings(things: Things, real: readonly (keyof Things)[] = []): Things {
  const none = Object.entries(things).map(([name, id]) => [name, real.some((one) => one === name) ? id : name === "runTaskIds" ? [] : invented(name)]);
  return Object.fromEntries(none) as Things;
}
