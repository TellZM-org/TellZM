/**
 * The workspace of specs/086-enforce-view-projects/quickstart.md, with one of everything that belongs to a project.
 *
 *   Olaf   owner, sees everything
 *   Lena   "Own only", member of A, and "ZZTASK" of B is assigned to her
 *   Tarek  "Workspace", sees everything, in one team with Lena
 *   Gina   guest, member of A
 *   Nils   "None", member of A, sees no project
 *
 * Everybody but Gina has every other right, so a refusal can only come from the rule about projects.
 *
 * Words to look for in answers, events, messages:
 *   ZZCLOSED   in B and C. Only Olaf and Tarek may ever read it.
 *   ZZBUDGET   the name of B and of its field. Lena may read it beside ZZTASK, and nowhere else.
 *   ZZTASK     the assigned task and the two tasks below it. For Lena, Olaf and Tarek.
 *   ZZOPEN     in A. For everybody but Nils: proves that a list is not simply empty.
 */
import type { Prisma } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS, type Capabilities, type ProjectScope } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";

let counter = 0;
const next = (): string => `${(counter += 1)}${Math.random().toString(36).slice(2, 8)}`;
const doc = (text: string): Prisma.InputJsonObject => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text }] }] });

type Base = { workspaceId: string; owner: string; teamId: string; tableId: string; linkFieldId: string; recordId: string };

/** One of everything that belongs to a project, each with `word` in its name. */
async function fillProject(base: Base, project: { id: string }, word: string) {
  const { workspaceId, owner, teamId } = base;
  const projectId = project.id;
  const section = await prisma.section.create({ data: { projectId, name: `${word} section` } });
  const field = await prisma.customField.create({ data: { projectId, name: `${word} field`, type: "TEXT" } });
  const view = await prisma.projectView.create({ data: { projectId, name: `${word} view`, type: "BOARD", config: {} } });
  const makeTask = (title: string, over: Partial<Prisma.TaskUncheckedCreateInput> = {}) =>
    prisma.task.create({
      data: { workspaceId, projectId, sectionId: section.id, title, status: "todo", creatorId: owner, dueDate: new Date("2027-03-10"), ...over },
    });
  const task = await makeTask(`${word} task`, { description: doc(`${word} text`) });
  const child = await makeTask(`${word} child`, { parentTaskId: task.id });
  const second = await makeTask(`${word} second`);
  const link = await prisma.taskLink.create({ data: { sourceTaskId: task.id, targetTaskId: second.id } });
  await prisma.customFieldValue.create({ data: { customFieldId: field.id, taskId: task.id, value: `${word} value` } });
  const item = await prisma.checklistItem.create({ data: { taskId: task.id, title: `${word} item` } });
  const comment = await prisma.comment.create({ data: { taskId: task.id, authorId: owner, body: doc(`${word} comment`) } });
  const file = await prisma.attachment.create({
    data: { taskId: task.id, workspaceId, name: `${word}.txt`, url: `/uploads/${word}.txt`, mimeType: "text/plain", sizeBytes: 1, uploadedBy: owner },
  });
  const time = await prisma.timeEntry.create({ data: { taskId: task.id, userId: owner, duration: 5, description: `${word} work` } });
  await prisma.activityLog.create({ data: { taskId: task.id, actorId: owner, type: "task.updated", after: { title: `${word} task` } } });
  await prisma.taskWatcher.create({ data: { taskId: task.id, userId: owner } });
  await prisma.teamPinnedTask.create({ data: { teamId, taskId: task.id, pinnedBy: owner } });
  const rule = await prisma.recurringRule.create({ data: { frequency: "DAILY", startDate: new Date("2027-01-01"), nextRunAt: new Date("2027-01-01") } });
  await prisma.task.update({ where: { id: second.id }, data: { isRecurring: true, recurringRuleId: rule.id } });
  const deletedTask = await makeTask(`${word} deleted task`, { deletedAt: new Date(), deletedById: owner });

  const page = await prisma.page.create({ data: { workspaceId, projectId, title: `${word} page`, ownerId: owner, status: "published" } });
  const text = `${word} paragraph`;
  const block = await prisma.pageBlock.create({
    data: { pageId: page.id, type: "paragraph", content: doc(text), plainText: text, position: 1, createdById: owner },
  });
  const subPage = await prisma.page.create({ data: { workspaceId, projectId, parentPageId: page.id, title: `${word} subpage`, ownerId: owner } });
  const pageComment = await prisma.pageComment.create({ data: { pageId: page.id, authorId: owner, content: doc(`${word} page comment`) } });

  const process = await prisma.processTemplate.create({ data: { workspaceId, projectId, ownerTeamId: teamId, responsibleUserId: owner } });
  await prisma.processErrorLog.create({
    data: { workspaceId, processTemplateId: process.id, taskId: task.id, reasonCategory: "MISSING_STEP", reasonNote: `${word} error`, reportedById: owner },
  });

  const relation = await prisma.crossEntityLink.create({
    data: { recordId: base.recordId, fieldId: base.linkFieldId, entityType: "project", entityId: projectId },
  });
  const taskRelation = await prisma.crossEntityLink.create({
    data: { recordId: base.recordId, fieldId: base.linkFieldId, entityType: "task", entityId: task.id },
  });
  const entryLink = await prisma.spaceEntryLink.create({ data: { entryId: base.recordId, targetType: "task", targetId: task.id } });
  const grant = await prisma.permission.create({
    data: { workspaceId, subjectType: "USER", subjectId: owner, resourceType: "PROJECT", resourceId: projectId, level: "VIEW", grantedBy: owner },
  });
  return {
    projectId, sectionId: section.id, fieldId: field.id, viewId: view.id, taskId: task.id, childId: child.id, secondId: second.id,
    linkId: link.id, itemId: item.id, commentId: comment.id, fileId: file.id, timeId: time.id, ruleId: rule.id, deletedTaskId: deletedTask.id,
    pageId: page.id, blockId: block.id, subPageId: subPage.id, pageCommentId: pageComment.id, processId: process.id,
    relationId: relation.id, taskRelationId: taskRelation.id, entryLinkId: entryLink.id, grantId: grant.id,
  };
}
export type ProjectThings = Awaited<ReturnType<typeof fillProject>>;

export async function closedProjectWorld() {
  const n = next();
  const company = await prisma.company.create({ data: { name: `Co ${n}`, slug: `co-${n}`, effectivePlanKey: "ENTERPRISE" } });
  const workspace = await prisma.workspace.create({ data: { name: `Harbour ${n}`, slug: `harbour-${n}`, companyId: company.id } });
  const workspaceId = workspace.id;

  async function person(name: string, type: "OWNER" | "MEMBER" | "GUEST", view: ProjectScope) {
    const user = await prisma.user.create({ data: { clerkId: `c_${name}_${n}`, email: `${name.toLowerCase()}-${n}@example.test`, name } });
    const rights: Capabilities = { ...BUILT_IN_ROLE_DEFAULTS[type === "GUEST" ? "GUEST" : "OWNER"].capabilities, view_projects: view };
    const role = await prisma.workspaceRole.create({ data: { workspaceId, name: `Role of ${name}`, capabilities: rights } });
    await prisma.workspaceMember.create({ data: { workspaceId, userId: user.id, role: type, roleId: role.id } });
    await prisma.companyMember.create({ data: { companyId: company.id, userId: user.id, role: type === "OWNER" ? "OWNER" : "MEMBER", isActive: true } });
    return { ...user, roleId: role.id };
  }
  const olaf = await person("Olaf", "OWNER", "workspace");
  const lena = await person("Lena", "MEMBER", "own");
  const tarek = await person("Tarek", "MEMBER", "workspace");
  const gina = await person("Gina", "GUEST", "own");
  const nils = await person("Nils", "MEMBER", "none");
  const owner = olaf.id;

  const team = await prisma.team.create({
    data: { workspaceId, name: "Crew", members: { create: [olaf, lena, tarek, nils].map(({ id }) => ({ userId: id })) } },
  });
  const table = await prisma.baseTable.create({ data: { workspaceId, name: "Entries", createdById: owner } });
  const titleField = await prisma.baseField.create({ data: { tableId: table.id, name: "Title", type: "text", config: {}, position: 0, isPrimary: true } });
  const linkField = await prisma.baseField.create({ data: { tableId: table.id, name: "Relation", type: "cross_entity", config: {}, position: 1 } });
  const space = await prisma.space.create({ data: { workspaceId, tableId: table.id, name: "Deck", slug: `deck-${n}`, createdById: owner } });
  const record = await prisma.baseRecord.create({ data: { tableId: table.id, values: { [titleField.id]: "Entry" }, createdById: owner } });
  const base: Base = { workspaceId, owner, teamId: team.id, tableId: table.id, linkFieldId: linkField.id, recordId: record.id };

  const project = (name: string, memberIds: string[], over: Partial<Prisma.ProjectUncheckedCreateInput> = {}) =>
    prisma.project.create({
      data: {
        workspaceId, name, slug: `p-${next()}`, spaceId: space.id, description: name.startsWith("ZZBUDGET") ? "ZZCLOSED description" : `${name} description`,
        members: { create: [{ userId: owner, role: "OWNER" }, ...memberIds.map((userId) => ({ userId }))] }, ...over,
      },
    });
  const a = await fillProject(base, await project("ZZOPEN", [lena.id, gina.id, nils.id]), "ZZOPEN");
  const b = await fillProject(base, await project("ZZBUDGET", []), "ZZCLOSED");
  const c = await fillProject(base, await project("ZZCLOSED team", [tarek.id]), "ZZCLOSED");
  await prisma.customField.update({ where: { id: b.fieldId }, data: { name: "ZZBUDGET field" } });
  const deletedProject = await project("ZZCLOSED deleted", [], { deletedAt: new Date(), deletedById: owner });

  // The one task of B that Lena sees, with a subtask below a subtask, linked to a task she does not see.
  const inB = { workspaceId, projectId: b.projectId, status: "todo", creatorId: owner } as const;
  const assigned = await prisma.task.create({ data: { ...inB, title: "ZZTASK", assigneeId: lena.id, dueDate: new Date("2027-03-11"), sectionId: b.sectionId } });
  const assignedChild = await prisma.task.create({ data: { ...inB, title: "ZZTASK child", parentTaskId: assigned.id } });
  const assignedGrandchild = await prisma.task.create({ data: { ...inB, title: "ZZTASK grandchild", parentTaskId: assignedChild.id } });
  const crossLink = await prisma.taskLink.create({ data: { sourceTaskId: assigned.id, targetTaskId: b.taskId } });
  const linkFromOpen = await prisma.taskLink.create({ data: { sourceTaskId: a.taskId, targetTaskId: c.taskId } });
  await prisma.projectLink.create({ data: { parentProjectId: a.projectId, childProjectId: c.projectId, linkType: "MANUAL" } });

  // Things of the workspace that name projects. Their own names are no secret.
  // Lena made the wiki, so that a closed page is the only reason to refuse her something in it.
  const wiki = await prisma.wiki.create({ data: { workspaceId, name: "Handbook", homePageId: a.pageId, createdById: lena.id } });
  for (const things of [a, b]) await prisma.wikiPage.create({ data: { wikiId: wiki.id, pageId: things.subPageId } });
  const workflow = await prisma.workflow.create({ data: { workspaceId, projectId: b.projectId, name: "Reminder", createdById: owner, ownerId: owner } });
  const wfRule = await prisma.workflowRule.create({
    data: { workflowId: workflow.id, trigger: { type: "task.created", projectId: b.projectId }, triggerType: "task.created", conditions: [] },
  });
  const run = await prisma.workflowRun.create({
    data: {
      workflowId: workflow.id, ruleId: wfRule.id, status: "SUCCESS", itemKind: "task", itemId: b.taskId, eventType: "task.created",
      input: { task: { id: b.taskId, title: "ZZCLOSED task", projectId: b.projectId } },
    },
  });
  const report = await prisma.report.create({ data: { workspaceId, name: "Figures", createdById: owner } });
  const tile = (title: string, widgetType: string, config: Prisma.InputJsonObject) =>
    prisma.reportWidget.create({ data: { reportId: report.id, title, widgetType, config } });
  await tile("By project", "BAR_CHART", { sourceKind: "projects", metric: "tasks_by_project", timeRange: { preset: "30d" } });
  await tile("Tasks", "TABLE", { sourceKind: "projects", metric: "task_list", timeRange: { preset: "30d" } });
  const app = await prisma.app.create({ data: { workspaceId, slug: `app-${n}`, name: "Onboarding", color: "#444444", createdById: owner } });
  const component = await prisma.appComponent.create({ data: { appId: app.id, kind: "PROJECT", primitiveId: b.projectId, label: "Board" } });
  const instance = await prisma.appInstanceRecord.create({
    data: { appId: app.id, name: "First", projectId: b.projectId, pageId: b.pageId, createdById: owner },
  });
  const endpoint = await prisma.webhookEndpoint.create({
    data: {
      workspaceId, name: "Subscription", secret: "s", url: "https://example.test/hook", isInbound: false, createdById: owner,
      subscriptionEventType: "task.created",
    },
  });
  await prisma.webhookDelivery.create({ data: { endpointId: endpoint.id, event: "task.created", payload: { task: { id: b.taskId, title: "ZZCLOSED task" } } } });
  const calendar = await prisma.subCalendar.create({ data: { workspaceId, createdById: owner, name: "Shifts", color: "#444444" } });
  await prisma.subCalendarMembership.create({ data: { subCalendarId: calendar.id, entityType: "TASK", entityId: b.taskId, createdById: owner } });

  // What reached Lena while she could still open B and C.
  const old = { type: "task.assigned", workspaceId, isRead: false };
  await prisma.notification.create({
    data: { ...old, userId: lena.id, title: "ZZCLOSED task was assigned to you", body: "ZZCLOSED", projectId: b.projectId, taskId: b.taskId, data: { taskId: b.taskId, projectId: b.projectId } },
  });
  await prisma.notification.create({
    data: { ...old, userId: lena.id, title: "ZZOPEN task was assigned to you", projectId: a.projectId, taskId: a.taskId, data: { taskId: a.taskId, projectId: a.projectId } },
  });
  const bucket = await prisma.bucket.create({ data: { userId: lena.id, name: "Mine" } });
  for (const [entityType, entityId] of [["TASK", b.taskId], ["PROJECT", b.projectId], ["TASK", a.taskId]] as const) {
    await prisma.bucketAssignment.create({ data: { bucketId: bucket.id, userId: lena.id, entityType, entityId } });
  }
  await prisma.pagePin.create({ data: { userId: lena.id, pageId: b.pageId } });
  await prisma.pageView.create({ data: { pageId: b.pageId, workspaceId, viewerId: lena.id } });
  await prisma.pageSubscription.create({ data: { userId: lena.id, pageId: b.pageId } });

  /** Ids that Lena may never read. B's own id, field and section are allowed beside ZZTASK. */
  const { projectId: _b, fieldId: _f, sectionId: _s, ...insideB } = b;
  const closedIds = [...Object.values(insideB), ...Object.values(c), deletedProject.id];
  return {
    company, workspace, workspaceId, olaf, lena, tarek, gina, nils, teamId: team.id, tableId: table.id, titleFieldId: titleField.id,
    linkFieldId: linkField.id, spaceId: space.id, recordId: record.id, a, b, c, deletedProjectId: deletedProject.id,
    assignedId: assigned.id, assignedChildId: assignedChild.id, assignedGrandchildId: assignedGrandchild.id,
    crossLinkId: crossLink.id, linkFromOpenId: linkFromOpen.id, wikiId: wiki.id, workflowId: workflow.id, runId: run.id,
    ruleId: wfRule.id, reportId: report.id, appId: app.id, componentId: component.id, instanceId: instance.id, endpointId: endpoint.id,
    calendarId: calendar.id, bucketId: bucket.id, closedIds,
  };
}
export type ClosedProjectWorld = Awaited<ReturnType<typeof closedProjectWorld>>;
