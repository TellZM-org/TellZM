import type { PrismaClient } from "@prisma/client";
import type { CreateSectionInput, UpdateSectionInput } from "@axon/shared-types";

async function verifyProjectMembership(prisma: PrismaClient, projectId: string, userId: string) {
  const project = await prisma.project.findUnique({
    where: { id: projectId },
    select: { id: true, workspaceId: true },
  });
  if (!project) return null;

  const member = await prisma.workspaceMember.findUnique({
    where: {
      workspaceId_userId: { workspaceId: project.workspaceId, userId },
      isActive: true,
      workspace: { deletedAt: null },
    },
  });
  if (!member) return null;

  return { project, member };
}

async function verifySectionAccess(prisma: PrismaClient, sectionId: string, userId: string) {
  const section = await prisma.section.findUnique({
    where: { id: sectionId },
    select: { id: true, projectId: true },
  });
  if (!section) return null;

  const access = await verifyProjectMembership(prisma, section.projectId, userId);
  if (!access) return null;

  return { section, ...access };
}

export async function createSection(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
  data: CreateSectionInput,
) {
  const access = await verifyProjectMembership(prisma, projectId, userId);
  if (!access) return { error: "FORBIDDEN" as const, message: "Not authorized" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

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
    },
    include: { _count: { select: { tasks: true } } },
  });

  return { data: section };
}

export async function listSections(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
) {
  const access = await verifyProjectMembership(prisma, projectId, userId);
  if (!access) return { error: "FORBIDDEN" as const, message: "Not authorized" };

  const sections = await prisma.section.findMany({
    where: { projectId },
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
  const access = await verifySectionAccess(prisma, sectionId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Section not found" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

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

  return { data: section };
}

export async function deleteSection(
  prisma: PrismaClient,
  sectionId: string,
  userId: string,
) {
  const access = await verifySectionAccess(prisma, sectionId, userId);
  if (!access) return { error: "NOT_FOUND" as const, message: "Section not found" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

  await prisma.$transaction([
    prisma.task.updateMany({
      where: { sectionId },
      data: { sectionId: null },
    }),
    prisma.section.delete({ where: { id: sectionId } }),
  ]);

  return { data: { deleted: true, projectId: access.section.projectId } };
}

export async function reorderSections(
  prisma: PrismaClient,
  projectId: string,
  userId: string,
  sections: { id: string; sortOrder: number }[],
) {
  const access = await verifyProjectMembership(prisma, projectId, userId);
  if (!access) return { error: "FORBIDDEN" as const, message: "Not authorized" };
  if (access.member.role === "GUEST") return { error: "FORBIDDEN" as const, message: "Insufficient permissions" };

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

  return { data: { reordered: true } };
}
