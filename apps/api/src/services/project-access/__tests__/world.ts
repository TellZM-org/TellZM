import type { CapabilityScope, ProjectScope, WorkRight } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";

// A small workspace for the tests of the access rule: people with a setting, teams, projects, tasks.

type MemberType = "OWNER" | "ADMIN" | "MEMBER" | "GUEST";
type PersonOptions = {
  type?: MemberType;
  /** Setting of a role of their own; null = a role without the value; undefined = a membership without a role record. */
  view?: ProjectScope | null;
  isActive?: boolean;
  /** Rights for tasks, projects and sections in the same role (spec 088). Left out = the role has none. */
  rights?: Rights;
};
export type Rights = Partial<Record<WorkRight, CapabilityScope | boolean>>;

let counter = 0;
const next = (): string => `${(counter += 1)}-${Math.random().toString(36).slice(2, 8)}`;

export type AccessWorld = Awaited<ReturnType<typeof accessWorld>>;

export async function accessWorld() {
  const n = next();
  const company = await prisma.company.create({ data: { name: `Co ${n}`, slug: `co-${n}` } });
  const workspace = await prisma.workspace.create({ data: { name: `W ${n}`, slug: `w-${n}`, companyId: company.id } });
  const workspaceId = workspace.id;

  async function role(view: ProjectScope | null, over: { name?: string; isBuiltIn?: boolean; rights?: Rights } = {}): Promise<string> {
    const row = await prisma.workspaceRole.create({
      data: {
        workspaceId,
        name: over.name ?? `Role ${next()}`,
        isBuiltIn: over.isBuiltIn ?? false,
        capabilities: { ...(view === null ? {} : { view_projects: view }), ...over.rights },
      },
    });
    return row.id;
  }

  async function user(name: string): Promise<string> {
    const id = next();
    const row = await prisma.user.create({ data: { clerkId: `c_${id}`, email: `${name}-${id}@test.local`, name } });
    return row.id;
  }

  async function person(name: string, options: PersonOptions = {}): Promise<string> {
    const userId = await user(name);
    await prisma.workspaceMember.create({
      data: {
        workspaceId,
        userId,
        role: options.type ?? "MEMBER",
        isActive: options.isActive ?? true,
        roleId: options.view === undefined ? null : await role(options.view, options.rights ? { rights: options.rights } : {}),
      },
    });
    return userId;
  }

  async function team(memberIds: string[], view?: ProjectScope, rights?: Rights): Promise<string> {
    const row = await prisma.team.create({
      data: {
        workspaceId,
        name: `Team ${next()}`,
        roleId: view === undefined ? null : await role(view, rights ? { rights } : {}),
        members: { create: memberIds.map((userId) => ({ userId })) },
      },
    });
    return row.id;
  }

  async function project(memberIds: string[] = [], over: { name?: string; deletedAt?: Date; ownerId?: string } = {}): Promise<string> {
    const row = await prisma.project.create({
      data: {
        workspaceId,
        name: over.name ?? `Project ${next()}`,
        slug: `p-${next()}`,
        deletedAt: over.deletedAt ?? null,
        members: {
          create: [
            ...memberIds.filter((userId) => userId !== over.ownerId).map((userId) => ({ userId, role: "MEMBER" as const })),
            ...(over.ownerId ? [{ userId: over.ownerId, role: "OWNER" as const }] : []),
          ],
        },
      },
    });
    return row.id;
  }

  const owner = await person("Olaf", { type: "OWNER", view: "workspace" });

  async function task(projectId: string, over: { title?: string; assigneeId?: string; creatorId?: string; parentTaskId?: string; deletedAt?: Date } = {}): Promise<string> {
    const row = await prisma.task.create({
      data: { workspaceId, projectId, title: over.title ?? "Task", status: "todo", creatorId: owner, ...over },
    });
    return row.id;
  }

  async function grant(subject: { user: string } | { team: string }, projectId: string | null, level: "NONE" | "VIEW" | "EDIT" = "VIEW"): Promise<string> {
    const row = await prisma.permission.create({
      data: {
        workspaceId,
        subjectType: "user" in subject ? "USER" : "TEAM",
        subjectId: "user" in subject ? subject.user : subject.team,
        resourceType: "PROJECT",
        resourceId: projectId,
        level,
        grantedBy: owner,
      },
    });
    return row.id;
  }

  /** A person of a partner agency, with the workspace role that the grant gives to their role over there. */
  async function agencyRole(userId: string, view: ProjectScope): Promise<{ grantId: string; roleId: string }> {
    const k = next();
    const agency = await prisma.company.create({ data: { name: `Agency ${k}`, slug: `agency-${k}` } });
    const home = await prisma.workspace.create({ data: { name: `Home ${k}`, slug: `home-${k}`, companyId: agency.id } });
    const homeRole = await prisma.workspaceRole.create({ data: { workspaceId: home.id, name: "Consultant", capabilities: {} } });
    await prisma.companyMember.create({ data: { companyId: agency.id, userId, role: "MEMBER", isActive: true } });
    await prisma.workspaceRoleMember.create({ data: { workspaceId: home.id, roleId: homeRole.id, userId } });
    const roleId = await role(view);
    const row = await prisma.companyAccessGrant.create({
      data: { clientCompanyId: company.id, agencyCompanyId: agency.id, workspaceId, roleMappings: { [homeRole.id]: roleId } },
    });
    return { grantId: row.id, roleId };
  }

  return { company, workspace, workspaceId, owner, role, user, person, team, project, task, grant, agencyRole };
}
