import type { PrismaClient } from "@prisma/client";
import type { ProjectAccessReason, ProjectPerson } from "@axon/shared-types";
import { hasCapability } from "../permission-resolver.service.js";
import { getVisiblePeople, seesPerson, withoutAddress } from "../visible-people.service.js";
import { openProject, type AccessRefusal } from "./access.js";
import { mayHaveAssignedTasks, seesAllProjects, type ProjectFacts } from "./decide.js";
import { factsOf, loadAccessSnapshot } from "./facts.js";

/** Why the project is open. Only what counts: under "None", being a member opens nothing. */
function reasons(facts: ProjectFacts, projectId: string): ProjectAccessReason[] {
  const { scope, grants } = facts;
  const found: ProjectAccessReason[] = [];
  if (facts.isWorkspaceOwner) found.push("owner");
  if (facts.memberOf.has(projectId) && (scope !== "none" || seesAllProjects(facts))) found.push("member");
  if (scope === "workspace") found.push("role");
  if (scope === "team" && facts.teammatesMemberOf.has(projectId)) found.push("team");
  if (grants.all || grants.projectIds.has(projectId)) found.push("grant");
  return found;
}

/**
 * Everybody of the workspace and what they see of a project: for the list of its members and for choosing an assignee
 * (spec 086 FR-019). Whoever can open the project may ask; a guest gets only the people they may see.
 */
export async function listProjectPeople(
  prisma: PrismaClient,
  projectId: string,
  viewerId: string,
): Promise<{ data: ProjectPerson[] } | AccessRefusal> {
  const opened = await openProject(prisma, projectId, viewerId, "read");
  if ("error" in opened) return opened;
  const { workspaceId } = opened.project;
  const [snapshot, showEmails, visible] = await Promise.all([
    loadAccessSnapshot(prisma, workspaceId, { complete: true }),
    hasCapability(prisma, viewerId, workspaceId, "view_members"),
    getVisiblePeople(prisma, viewerId, workspaceId),
  ]);
  const users = await prisma.user.findMany({
    // Without open invitations of people who have no account yet.
    where: { id: { in: [...snapshot.people.keys()].filter((id) => seesPerson(visible, id)) }, NOT: { clerkId: { startsWith: "placeholder_" } } },
    select: { id: true, name: true, avatarUrl: true, email: true },
  });
  const people = users.flatMap((user): ProjectPerson[] => {
    const { id, name, avatarUrl, email } = withoutAddress(visible, user);
    const facts = factsOf(snapshot, id);
    if (facts === null) return [];
    const because = reasons(facts, projectId);
    const canBeAssigned = seesAllProjects(facts) || mayHaveAssignedTasks(facts);
    const sees = because.length > 0 ? "project" : canBeAssigned ? "assigned_tasks_only" : "nothing";
    return [{ userId: id, name, avatarUrl, ...(showEmails ? { email } : {}), sees, because, canBeAssigned }];
  });
  return { data: people.sort((a, b) => (a.name ?? "").localeCompare(b.name ?? "") || a.userId.localeCompare(b.userId)) };
}
