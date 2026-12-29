import type { MemberRole, Prisma, PrismaClient } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS, SCOPE_ORDER, capabilityName, capabilityToScope, type Capability } from "@axon/shared-types";
import { hasCapability } from "./permission-resolver.service.js";
import type { Refusal } from "./role-limits.js";

// Who may do what the type OWNER or ADMIN used to decide (spec 088, group 9). Whatever has a right of its own asks for
// that right (`refuseWithoutRight`). Spaces, calendars, pages, tables and the like have none: their administrators are the
// owner and whoever's own role is the built-in role Admin. A role of a team adds rights and does not make somebody one.

type Person = { workspaceId: string; userId: string };

/** The client, or the transaction a change runs in. */
type Members = Pick<PrismaClient, "workspaceMember">;

const ADMIN = BUILT_IN_ROLE_DEFAULTS.ADMIN;

const ROLE = { select: { name: true, isBuiltIn: true, capabilities: true } } as const;
type OwnRole = Prisma.WorkspaceRoleGetPayload<typeof ROLE> | null;

/** For a membership that is loaded already. */
export function administers(member: { role: MemberRole; workspaceRole: { name: string; isBuiltIn: boolean } | null }): boolean {
  if (member.role === "OWNER") return true;
  if (member.role === "GUEST") return false;
  // Without a role record somebody holds the built-in role of their type.
  if (member.workspaceRole === null) return member.role === "ADMIN";
  return member.workspaceRole.isBuiltIn && member.workspaceRole.name === ADMIN.name;
}

async function membership(prisma: Members, { workspaceId, userId }: Person): Promise<{ role: MemberRole; workspaceRole: OwnRole } | null> {
  return prisma.workspaceMember.findFirst({
    where: { workspaceId, userId, isActive: true, workspace: { deletedAt: null }, user: { deletedAt: null } },
    select: { role: true, workspaceRole: ROLE },
  });
}

/** An active member of a live workspace who is its owner or holds the built-in role Admin. */
export async function isAdministrator(prisma: Members, person: Person): Promise<boolean> {
  const member = await membership(prisma, person);
  return member !== null && administers(member);
}

/** The same as a filter, for lists of recipients and successors. */
export function administratorWhere(workspaceId: string): Prisma.WorkspaceMemberWhereInput {
  return {
    workspaceId,
    isActive: true,
    user: { deletedAt: null },
    OR: [
      { role: "OWNER" },
      { role: "ADMIN", roleId: null },
      { role: { not: "GUEST" }, workspaceRole: { isBuiltIn: true, name: ADMIN.name } },
    ],
  };
}

/**
 * An administrator from whose role nothing was taken away: for the export and the copy of a whole workspace, which hold
 * what every single right protects. A right that an old role does not name yet is no limit.
 */
export async function hasFullRights(prisma: PrismaClient, person: Person): Promise<boolean> {
  const member = await membership(prisma, person);
  if (member === null || !administers(member)) return false;
  if (member.role === "OWNER" || member.workspaceRole === null) return true;
  const stored = (member.workspaceRole.capabilities ?? {}) as Record<string, unknown>;
  return Object.entries(ADMIN.capabilities).every(([right, standard]) => {
    const value = stored[right];
    if (typeof value !== "string" && typeof value !== "boolean") return true;
    return SCOPE_ORDER[capabilityToScope(value as never)] >= SCOPE_ORDER[capabilityToScope(standard)];
  });
}

/** Null, or why this person may not. Only for active members who are no guests, whatever their role says. */
export async function refuseWithoutRight(prisma: PrismaClient, person: Person, right: Capability): Promise<Refusal | null> {
  const { workspaceId, userId } = person;
  const member = await membership(prisma, person);
  if (member !== null && member.role !== "GUEST" && (await hasCapability(prisma, userId, workspaceId, right))) return null;
  return { error: "FORBIDDEN", message: `Your role does not include "${capabilityName(right)}".` };
}

/**
 * Null, or why this person may not change something of somebody else that has no right of its own (templates, wikis,
 * schedules): its maker, the owner and admins may. A maker who left or became a guest may not.
 */
export async function refuseNotMaker(
  prisma: PrismaClient,
  { makerId, what, ...person }: Person & { makerId: string | null; what: string },
): Promise<Refusal | null> {
  const member = await membership(prisma, person);
  if (member !== null && member.role !== "GUEST" && (makerId === person.userId || administers(member))) return null;
  return { error: "FORBIDDEN", message: `Only the person who made this ${what}, an owner or an admin can change it.` };
}
