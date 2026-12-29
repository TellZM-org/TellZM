import type { Prisma, PrismaClient } from "@prisma/client";
import { refuseWithoutRight } from "./administrators.js";
import type { Refusal } from "./role-limits.js";

/** Null, or why this person may not make a project here (spec 088). Copies and templates ask it too; a guest never may. */
export async function refuseNewProject(prisma: PrismaClient, workspaceId: string, userId: string): Promise<Refusal | null> {
  const refusal = await refuseWithoutRight(prisma, { workspaceId, userId }, "create_projects");
  return refusal === null ? null : { error: "FORBIDDEN", message: "Your role does not include creating projects." };
}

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
