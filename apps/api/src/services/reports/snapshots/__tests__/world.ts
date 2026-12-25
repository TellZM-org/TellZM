import type { Prisma } from "@prisma/client";
import { prisma } from "../../../../__tests__/setup.js";
import { isServiceError } from "../../../../lib/service-result.js";
import { createWorkspace } from "../../../workspace.service.js";

export const sfx = () => Math.random().toString(36).slice(2, 10);

export async function user(name: string | null = "Person") {
  const s = sfx();
  return prisma.user.create({ data: { clerkId: `u_${s}`, email: `mail-${s}@example.test`, name } });
}

export async function tasks(workspaceId: string, projectId: string, creatorId: string, count: number, more: Partial<Prisma.TaskCreateManyInput> = {}) {
  const section = await prisma.section.create({ data: { projectId, name: "S", sortOrder: 0 } });
  await prisma.task.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      workspaceId, projectId, sectionId: section.id, creatorId, title: `T${i}`, status: "todo", sortOrder: i, ...more,
    })),
  });
}

export function projectTile(metric: string, sourceIds?: string[]) {
  return { sourceKind: "projects", metric, timeRange: { preset: "30d" }, ...(sourceIds ? { sourceIds } : {}) };
}

/**
 * A workspace with an open project (3 tasks) and a closed one (40 tasks). `owner` sees both; `partial` only the open
 * one, once `restrictMembers` has taken the access that members have by role.
 */
export async function reportWorld() {
  const s = sfx();
  const [owner, partial, none] = await Promise.all([user("Olga Owner"), user("Pat Partial"), user("Nour None")]);
  const company = await prisma.company.create({ data: { name: `Co ${s}`, slug: `co-${s}` } });
  await prisma.companyMember.create({ data: { companyId: company.id, userId: owner.id, role: "OWNER", isActive: true } });
  // Through the service, which also creates the standard roles that the rights come from.
  const created = await createWorkspace(prisma, owner.id, { name: "WS", slug: `ws-${s}`, companyId: company.id });
  if (isServiceError(created)) throw new Error(`seed failed: ${created.error}`);
  const workspace = created.data;
  const memberRole = await prisma.workspaceRole.findFirstOrThrow({ where: { workspaceId: workspace.id, name: "Member" } });
  await prisma.workspaceMember.createMany({
    data: [partial, none].map((person) => ({ workspaceId: workspace.id, userId: person.id, role: "MEMBER" as const, roleId: memberRole.id })),
  });
  const open = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Open project", slug: `o-${s}` } });
  const closed = await prisma.project.create({ data: { workspaceId: workspace.id, name: "Closed project", slug: `c-${s}` } });
  await tasks(workspace.id, open.id, owner.id, 3, { assigneeId: partial.id });
  await tasks(workspace.id, closed.id, owner.id, 40, { assigneeId: owner.id });
  await grantProject(workspace.id, partial.id, open.id);
  const report = await prisma.report.create({ data: { workspaceId: workspace.id, name: "Report", createdById: owner.id } });
  return { owner, partial, none, company, workspace, open, closed, report };
}
export type ReportWorld = Awaited<ReturnType<typeof reportWorld>>;

export async function grantProject(workspaceId: string, userId: string, projectId: string) {
  const granter = await prisma.workspaceMember.findFirstOrThrow({ where: { workspaceId, role: "OWNER" } });
  return prisma.permission.create({
    data: { workspaceId, subjectType: "USER", subjectId: userId, resourceType: "PROJECT", resourceId: projectId, level: "VIEW", grantedBy: granter.userId },
  });
}

/** New members see all projects by role. Sets "View Projects" of the Member role to "None": only grants open a project. */
export async function restrictMembers(workspaceId: string): Promise<void> {
  const role = await prisma.workspaceRole.findFirstOrThrow({ where: { workspaceId, name: "Member" } });
  await prisma.workspaceRole.update({
    where: { id: role.id },
    data: { capabilities: { ...(role.capabilities as Prisma.JsonObject), view_projects: "none" } },
  });
}

export async function tile(reportId: string, widgetType: string, config: object, more: { title?: string; sortOrder?: number } = {}) {
  return prisma.reportWidget.create({
    data: { reportId, title: more.title ?? widgetType, widgetType, config: config as Prisma.InputJsonObject, gridY: more.sortOrder ?? 0, sortOrder: more.sortOrder ?? 0 },
  });
}
