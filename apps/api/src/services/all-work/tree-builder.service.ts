import type { PrismaClient } from "@prisma/client";
import type {
  CombinedWorkspaceTree,
  ProjectNode,
  SectionNode,
  SubSectionNode,
  TaskNode,
  UnionCustomField,
} from "@axon/shared-types";
import { getAccessibleProjectIds } from "../permission-check.js";

type Filters = {
  projectIds?: string[];
  includeProcessTemplates?: boolean;
  assigneeIds?: string[];
  status?: string[];
};

const TERMINAL_STATUSES = new Set(["done", "completed"]);

export async function buildCombinedTree(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  filters: Filters = {},
): Promise<{ data: CombinedWorkspaceTree } | { error: string; message: string }> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a workspace member" };

  let projectIds = await getAccessibleProjectIds(prisma, userId, workspaceId);
  if (filters.projectIds?.length) {
    const allowed = new Set(projectIds);
    projectIds = filters.projectIds.filter((id) => allowed.has(id));
  }
  if (projectIds.length === 0) {
    return { data: { projects: [], unionCustomFields: [] } };
  }

  // Fetch projects, sections, tasks, custom fields in parallel
  const [projects, sections, tasks, customFields] = await Promise.all([
    prisma.project.findMany({
      where: {
        id: { in: projectIds },
        archivedAt: null,
        deletedAt: null,
        ...(filters.includeProcessTemplates === false ? { processTemplateId: null } : {}),
      },
      select: {
        id: true,
        name: true,
        slug: true,
        color: true,
        processTemplateId: true,
        teamId: true,
        sortOrder: true,
      },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.section.findMany({
      where: { projectId: { in: projectIds }, deletedAt: null },
      select: {
        id: true,
        projectId: true,
        parentSectionId: true,
        name: true,
        color: true,
        sortOrder: true,
        isMilestone: true,
      },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.task.findMany({
      where: {
        projectId: { in: projectIds },
        parentTaskId: null,
        deletedAt: null,
        ...(filters.assigneeIds?.length ? { assigneeId: { in: filters.assigneeIds } } : {}),
        ...(filters.status?.length ? { status: { in: filters.status } } : {}),
      },
      select: {
        id: true,
        title: true,
        status: true,
        priority: true,
        assigneeId: true,
        assignee: { select: { id: true, name: true, avatarUrl: true } },
        dueDate: true,
        projectId: true,
        sectionId: true,
        subSectionId: true,
        updatedAt: true,
        customValues: { select: { customFieldId: true, value: true } },
        tags: { select: { tag: { select: { id: true, name: true, color: true } } } },
      },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.customField.findMany({
      where: { projectId: { in: projectIds } },
      select: {
        id: true,
        projectId: true,
        name: true,
        type: true,
        config: true,
      },
      orderBy: { name: "asc" },
    }),
  ]);

  const projectMap = new Map(projects.map((p) => [p.id, p]));

  // Build task nodes
  const tasksByKey = new Map<string, TaskNode[]>(); // key: "project:pid" or "section:sid" or "subsection:sid"
  for (const t of tasks) {
    const node: TaskNode = {
      kind: "task",
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      assigneeId: t.assigneeId,
      assigneeName: t.assignee?.name ?? null,
      assigneeAvatarUrl: t.assignee?.avatarUrl ?? null,
      dueDate: t.dueDate?.toISOString() ?? null,
      projectId: t.projectId,
      projectName: projectMap.get(t.projectId)?.name ?? "",
      sectionId: t.sectionId,
      subSectionId: t.subSectionId,
      customValues: Object.fromEntries(t.customValues.map((cv) => [cv.customFieldId, cv.value])),
      updatedAt: t.updatedAt.toISOString(),
      tags: t.tags.map((tt) => tt.tag),
    };

    // Slot into the deepest container available
    const key = t.subSectionId
      ? `subsection:${t.subSectionId}`
      : t.sectionId
        ? `section:${t.sectionId}`
        : `project:${t.projectId}`;
    if (!tasksByKey.has(key)) tasksByKey.set(key, []);
    tasksByKey.get(key)!.push(node);
  }

  // Build section tree per project
  const sectionsByProject = new Map<string, typeof sections>();
  for (const s of sections) {
    if (!sectionsByProject.has(s.projectId)) sectionsByProject.set(s.projectId, []);
    sectionsByProject.get(s.projectId)!.push(s);
  }

  // Build project nodes
  const projectNodes: ProjectNode[] = [];
  for (const p of projects) {
    const pSections = sectionsByProject.get(p.id) ?? [];
    const topSections = pSections.filter((s) => !s.parentSectionId);
    const subsByParent = new Map<string, typeof pSections>();
    for (const s of pSections) {
      if (s.parentSectionId) {
        if (!subsByParent.has(s.parentSectionId)) subsByParent.set(s.parentSectionId, []);
        subsByParent.get(s.parentSectionId)!.push(s);
      }
    }

    const sectionNodes: SectionNode[] = topSections.map((s) => {
      const subs = subsByParent.get(s.id) ?? [];
      const subNodes: SubSectionNode[] = subs.map((sub) => {
        const subTasks = tasksByKey.get(`subsection:${sub.id}`) ?? [];
        return {
          kind: "subSection" as const,
          id: sub.id,
          name: sub.name,
          sortOrder: sub.sortOrder,
          totalTasks: subTasks.length,
          completedTasks: subTasks.filter((t) => TERMINAL_STATUSES.has(t.status)).length,
          tasks: subTasks,
        };
      });

      const sectionTasks = tasksByKey.get(`section:${s.id}`) ?? [];
      const allSectionTasks = [...sectionTasks, ...subNodes.flatMap((sn) => sn.tasks)];

      return {
        kind: "section" as const,
        id: s.id,
        name: s.name,
        color: s.color,
        sortOrder: s.sortOrder,
        isMilestone: s.isMilestone,
        totalTasks: allSectionTasks.length,
        completedTasks: allSectionTasks.filter((t) => TERMINAL_STATUSES.has(t.status)).length,
        subSections: subNodes,
        tasks: sectionTasks,
      };
    });

    const rootTasks = tasksByKey.get(`project:${p.id}`) ?? [];
    const allProjectTasks = [
      ...rootTasks,
      ...sectionNodes.flatMap((s) => [...s.tasks, ...s.subSections.flatMap((ss) => ss.tasks)]),
    ];

    projectNodes.push({
      kind: "project",
      id: p.id,
      name: p.name,
      slug: p.slug,
      color: p.color,
      isProcessTemplate: !!p.processTemplateId,
      teamId: p.teamId ?? null,
      totalTasks: allProjectTasks.length,
      completedTasks: allProjectTasks.filter((t) => TERMINAL_STATUSES.has(t.status)).length,
      sections: sectionNodes,
      rootTasks,
    });
  }

  // Build union custom fields
  // Build union custom fields — options live inside `config.options` (Json column)
  const fieldsByName = new Map<string, UnionCustomField>();
  for (const cf of customFields) {
    const existing = fieldsByName.get(cf.name);
    const cfConfig = (cf.config ?? {}) as Record<string, unknown>;
    const opts = Array.isArray(cfConfig["options"])
      ? (cfConfig["options"] as Array<{ value: string; label: string; color: string | null }>)
      : [];
    if (existing) {
      existing.sources.push({
        projectId: cf.projectId,
        projectName: projectMap.get(cf.projectId)?.name ?? "",
        customFieldId: cf.id,
      });
      if (opts.length && existing.options) {
        const existingValues = new Set(existing.options.map((o) => o.value));
        for (const opt of opts) {
          if (!existingValues.has(opt.value)) existing.options.push(opt);
        }
      }
    } else {
      fieldsByName.set(cf.name, {
        id: cf.id,
        name: cf.name,
        type: cf.type,
        options: opts.length > 0 ? [...opts] : undefined,
        sources: [{
          projectId: cf.projectId,
          projectName: projectMap.get(cf.projectId)?.name ?? "",
          customFieldId: cf.id,
        }],
      });
    }
  }

  return {
    data: {
      projects: projectNodes,
      unionCustomFields: Array.from(fieldsByName.values()),
    },
  };
}
