import type { PrismaClient } from "@prisma/client";
import type { CreateSectionInput, UpdateSectionInput } from "@axon/shared-types";
import { asMissing, openProject } from "./project-access/index.js";
import { refuseForeignTeam } from "./team.service.js";
import { isActiveWorkspaceMember } from "./workspace-membership.service.js";

async function openSection(prisma: PrismaClient, sectionId: string, userId: string) {
  const missing = { error: "NOT_FOUND" as const, message: "Section not found" };
  const section = await prisma.section.findUnique({ where: { id: sectionId }, select: { id: true, projectId: true } });
  if (section === null) return missing;
  const access = await openProject(prisma, section.projectId, userId, "manage_sections");
  return "error" in access ? asMissing(access, missing.message) : { section, ...access };
}

/** A section's parent is a section of the same project, and not the section itself. */
async function parentRefusal(prisma: PrismaClient, projectId: string, parentId: string | null | undefined, sectionId?: string) {
  if (parentId === null || parentId === undefined) return null;
  const parent = parentId === sectionId ? null : await prisma.section.findFirst({ where: { id: parentId, projectId }, select: { id: true } });
  return parent === null ? { error: "NOT_FOUND" as const, message: "Section not found" } : null;
}

export async function createSection(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
  data: CreateSectionInput & { teamId?: string },
) {
  const access = await openProject(prisma, projectId, userId, "manage_sections");
  if ("error" in access) return access;
  const refusal =
    (await parentRefusal(prisma, projectId, data.parentSectionId)) ?? (await refuseForeignTeam(prisma, access.project.workspaceId, data.teamId));
  if (refusal !== null) return refusal;

  // Append the new section after the last one at the same level, rather than
  // always creating it at sortOrder 0. Every section landing at 0 makes the
  // board's `orderBy sortOrder asc` unstable — a freshly created column sorts
  // to the far left / reshuffles on refetch (reorder assigns (idx+1)*1000), so
  // it looks like "the section wasn't created". Scoped by parentSectionId so a
  // sub-section is appended within its own level. Callers may still pass an
  // explicit sortOrder to override.
  const parentSectionId = data.parentSectionId ?? null;
  const { _max } = await prisma.section.aggregate({
    where: { projectId, parentSectionId },
    _max: { sortOrder: true },
  });
  const sortOrder = data.sortOrder ?? (_max.sortOrder ?? 0) + 1000;

  const section = await prisma.section.create({
    data: {
      projectId,
      name: data.name,
      color: data.color,
      sortOrder,
      parentSectionId,
      isMilestone: data.isMilestone ?? false,
      teamId: data.teamId,
    },
    include: { _count: { select: { tasks: true } } },
  });

  return { data: section, workspaceId: access.project.workspaceId };
}

export async function listSections(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
) {
  const access = await openProject(prisma, projectId, userId, "read");
  if ("error" in access) return access;

  const sections = await prisma.section.findMany({
    where: { projectId, deletedAt: null },
    orderBy: { sortOrder: "asc" },
    include: { _count: { select: { tasks: true } } },
  });

  return { data: sections };
}

export async function updateSection(
  prisma: PrismaClient,
  sectionId: string,
  userId: string,
  data: UpdateSectionInput,
) {
  const access = await openSection(prisma, sectionId, userId);
  if ("error" in access) return access;
  const refusal =
    (await parentRefusal(prisma, access.project.id, data.parentSectionId, sectionId)) ??
    (await refuseForeignTeam(prisma, access.project.workspaceId, data.teamId));
  if (refusal !== null) return refusal;
  if (data.assigneeId && !(await isActiveWorkspaceMember(prisma, access.project.workspaceId, data.assigneeId))) {
    return { error: "NOT_FOUND" as const, message: "Person not found" };
  }

  // If parentSectionId is changing, also retarget tasks that live under this
  // section (as a milestone/sub-section) so their `sectionId` matches the
  // new parent. Otherwise the tasks keep pointing at the OLD parent column
  // and the milestone's contents look orphaned to any filter on sectionId.
  let cascadeTasksTo: string | null | undefined;
  if (data.parentSectionId !== undefined) {
    const before = await prisma.section.findUnique({
      where: { id: sectionId },
      select: { parentSectionId: true },
    });
    if (before && (before.parentSectionId ?? null) !== (data.parentSectionId ?? null)) {
      cascadeTasksTo = data.parentSectionId ?? null;
    }
  }

  const section = await prisma.section.update({
    where: { id: sectionId },
    data,
    include: { _count: { select: { tasks: true } } },
  });

  if (cascadeTasksTo !== undefined) {
    // Tasks attached to this section via subSectionId now follow it to the
    // new parent column. `cascadeTasksTo` of null means the section became
    // top-level — tasks then have null sectionId, which is fine because we
    // bumped this section itself to top-level so they still appear under it.
    await prisma.task.updateMany({
      where: { subSectionId: sectionId },
      data: { sectionId: cascadeTasksTo },
    });
  }

  return { data: section, workspaceId: access.project.workspaceId };
}

export async function deleteSection(
  prisma: PrismaClient,
  sectionId: string,
  userId: string,
) {
  const access = await openSection(prisma, sectionId, userId);
  if ("error" in access) return access;

  await prisma.$transaction([
    prisma.task.updateMany({
      where: { sectionId },
      data: { sectionId: null },
    }),
    prisma.section.delete({ where: { id: sectionId } }),
  ]);

  return { data: { deleted: true, projectId: access.section.projectId }, workspaceId: access.project.workspaceId };
}

export async function reorderSections(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
  sections: { id: string; sortOrder: number }[],
) {
  const access = await openProject(prisma, projectId, userId, "manage_sections");
  if ("error" in access) return access;

  // Verify all sections belong to this project
  const existingSections = await prisma.section.findMany({
    where: { projectId },
    select: { id: true },
  });
  const existingIds = new Set(existingSections.map((s) => s.id));

  for (const s of sections) {
    if (!existingIds.has(s.id)) {
      return { error: "VALIDATION_ERROR" as const, message: `Section ${s.id} does not belong to this project` };
    }
  }

  await prisma.$transaction(
    sections.map((s) =>
      prisma.section.update({
        where: { id: s.id },
        data: { sortOrder: s.sortOrder },
      }),
    ),
  );

  return { data: { reordered: true }, workspaceId: access.project.workspaceId };
}
