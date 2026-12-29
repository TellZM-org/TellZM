import type { Prisma, PrismaClient } from "@prisma/client";
import type {
  CombinedWorkspaceTree,
  ProjectNode,
  SectionNode,
  SubSectionNode,
  TaskNode,
  UnionCustomField,
} from "@axon/shared-types";
import { canOpen, getProjectAccess, projectWhere, taskWhere } from "../project-access/index.js";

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

  const access = await getProjectAccess(prisma, userId, workspaceId);
  const wanted: Prisma.ProjectWhereInput = {
    archivedAt: null,
    ...(filters.projectIds?.length ? { id: { in: filters.projectIds } } : {}),
    ...(filters.includeProcessTemplates === false ? { processTemplateId: null } : {}),
  };
  const open = projectWhere(access, wanted);
  // Subtasks stand inside their parent. One that is assigned in a closed project has no visible parent (spec 086).
  const topmost: Prisma.TaskWhereInput = access.all
    ? { parentTaskId: null }
    : { OR: [{ parentTaskId: null }, { id: { in: access.taskIds }, parentTaskId: { notIn: access.taskIds } }] };

  // Fetch projects, sections, tasks, custom fields in parallel
  const [projects, sections, tasks, customFields] = await Promise.all([
    prisma.project.findMany({
      where: open,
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
      where: { project: open, deletedAt: null },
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
      where: taskWhere(access, { assigned: true }, topmost, {
        project: wanted,
        deletedAt: null,
        ...(filters.assigneeIds?.length ? { assigneeId: { in: filters.assigneeIds } } : {}),
        ...(filters.status?.length ? { status: { in: filters.status } } : {}),
      }),
      select: {
        id: true,
        title: true,
        status: true,
        priority: true,
        creatorId: true,
        parentTaskId: true,
        assigneeId: true,
        assignee: { select: { id: true, name: true, avatarUrl: true } },
        dueDate: true,
        projectId: true,
        project: { select: { name: true } },
        sectionId: true,
        subSectionId: true,
        updatedAt: true,
        customValues: { select: { customFieldId: true, value: true } },
        tags: { select: { tag: { select: { id: true, name: true, color: true } } } },
      },
      orderBy: { sortOrder: "asc" },
    }),
    prisma.customField.findMany({
      where: { project: open },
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
  const closedProjects = new Map<string, ProjectNode>();
  for (const t of tasks) {
    const projectOpen = canOpen(access, { projectId: t.projectId });
    const node: TaskNode = {
      kind: "task",
      id: t.id,
      title: t.title,
      status: t.status,
      priority: t.priority,
      creatorId: t.creatorId,
      ...(projectOpen ? { parentTaskId: t.parentTaskId } : {}),
      assigneeId: t.assigneeId,
      assigneeName: t.assignee?.name ?? null,
      assigneeAvatarUrl: t.assignee?.avatarUrl ?? null,
      dueDate: t.dueDate?.toISOString() ?? null,
      projectId: t.projectId,
      projectName: t.project.name,
      sectionId: projectOpen ? t.sectionId : null,
      subSectionId: projectOpen ? t.subSectionId : null,
      customValues: Object.fromEntries(t.customValues.map((cv) => [cv.customFieldId, cv.value])),
      updatedAt: t.updatedAt.toISOString(),
      tags: t.tags.map((tt) => tt.tag),
    };

    if (!projectOpen) {
      const closed = closedProjects.get(t.projectId) ?? closedProjectNode(t.projectId, t.project.name);
      closedProjects.set(t.projectId, closed);
      closed.rootTasks.push(node);
      closed.totalTasks += 1;
      if (TERMINAL_STATUSES.has(node.status)) closed.completedTasks += 1;
      continue;
    }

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
      projects: [...projectNodes, ...closedProjects.values()],
      unionCustomFields: Array.from(fieldsByName.values()),
    },
  };
}

/** A closed project is no more than the heading of the assigned tasks in it: its name, and figures of these tasks. */
function closedProjectNode(id: string, name: string): ProjectNode {
  return {
    kind: "project",
    id,
    name,
    slug: "",
    color: null,
    isProcessTemplate: false,
    teamId: null,
    totalTasks: 0,
    completedTasks: 0,
    sections: [],
    rootTasks: [],
  };
}
