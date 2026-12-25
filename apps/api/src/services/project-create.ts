import type { Prisma, PrismaClient } from "@prisma/client";

/**
 * The only place that creates a project (spec 086, T007; `project-writers.guard.test.ts` refuses another). Every project
 * has an owner from the start: "View Projects" set to "Own only" opens the projects a person is a member of, so
 * somebody whose process, template or app makes a project would otherwise not see their own result.
 */
export async function createProjectWithOwner(
  db: PrismaClient | Prisma.TransactionClient,
  ownerId: string,
  data: Omit<Prisma.ProjectUncheckedCreateInput, "members">,
) {
  return db.project.create({
    data: { ...data, members: { create: { userId: ownerId, role: "OWNER" } } },
    include: { _count: { select: { sections: true, tasks: true } } },
  });
}
