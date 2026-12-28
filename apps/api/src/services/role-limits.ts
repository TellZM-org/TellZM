/**
 * Nobody gives more rights than they have (spec 088, FR-001 to FR-006). Whatever hands out a role asks here: a role for a
 * person or a team, an invitation, a new member of a team, a changed role. `role-givers.guard.test.ts` lists the places.
 */
import type { MemberRole, PrismaClient, WorkspaceRole } from "@prisma/client";
import {
  BUILT_IN_ROLE_DEFAULTS,
  CAPABILITY_NAMES,
  SCOPE_ORDER,
  capabilityToScope,
  normalizeCapabilities,
  type Capability,
  type CapabilityScope,
  type CapabilityValue,
} from "@axon/shared-types";
import { getEffectiveCapabilities } from "./permission-resolver.service.js";

type StoredRole = Pick<WorkspaceRole, "name" | "isBuiltIn"> & { capabilities: unknown };
type Rights = Record<Capability, CapabilityScope>;
type Refusal = { error: "FORBIDDEN"; message: string };
type Actor = { workspaceId: string; actorId: string };

/**
 * No code asks for these, and the editor does not show them (`manage_billing` only where there are paid plans), so whether
 * somebody has them says nothing about what they may give. A right that starts to count leaves this list.
 */
const UNUSED: ReadonlySet<Capability> = new Set<Capability>(["manage_companies", "manage_assignments", "manage_billing"]);
const COMPARED = CAPABILITY_NAMES.filter((capability) => !UNUSED.has(capability));

const forbidden = (message: string): Refusal => ({ error: "FORBIDDEN", message });

export function isOwnerRole(role: Pick<StoredRole, "name" | "isBuiltIn">): boolean {
  return role.isBuiltIn && role.name === BUILT_IN_ROLE_DEFAULTS.OWNER.name;
}

function isAdminRole(role: Pick<StoredRole, "name" | "isBuiltIn">): boolean {
  return role.isBuiltIn && role.name === BUILT_IN_ROLE_DEFAULTS.ADMIN.name;
}

function toRights(values: Partial<Record<string, CapabilityValue>>): Rights {
  const shown = normalizeCapabilities(values);
  return Object.fromEntries(CAPABILITY_NAMES.map((name) => [name, capabilityToScope(shown[name] ?? false)])) as Rights;
}

/** What the stored role gives. A right that is not in it is not given, also in a built-in role from before the right existed. */
export function rightsOfRole(role: Pick<StoredRole, "capabilities">): Rights {
  return toRights((role.capabilities ?? {}) as Partial<Record<string, CapabilityValue>>);
}

/** Everything the person holds in the workspace: their role, the roles of their teams, the access of their company. */
export async function rightsOfPerson(prisma: PrismaClient, { workspaceId, actorId }: Actor): Promise<Rights> {
  return toRights((await getEffectiveCapabilities(prisma, actorId, workspaceId)).capabilities);
}

/** The first right of `wanted` that goes further than `held`. */
export function rightBeyond(held: Rights, wanted: Rights): Capability | null {
  return COMPARED.find((name) => SCOPE_ORDER[wanted[name]] > SCOPE_ORDER[held[name]]) ?? null;
}

/** As the role editor writes it. */
function inWords(capability: Capability): string {
  return capability.replace(/_/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export async function isWorkspaceOwner(prisma: PrismaClient, { workspaceId, actorId }: Actor): Promise<boolean> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId: actorId } },
    select: { role: true, isActive: true },
  });
  return member !== null && member.isActive && member.role === "OWNER";
}

/** Refuses to give, take or renew a role that goes further than the acting person's own rights. */
export async function refuseStrongerRole(prisma: PrismaClient, actor: Actor, roles: ReadonlyArray<StoredRole | null>): Promise<Refusal | null> {
  const asked = roles.filter((role) => role !== null);
  if (asked.length === 0) return null;
  const held = await rightsOfPerson(prisma, actor);
  for (const role of asked) {
    const beyond = rightBeyond(held, rightsOfRole(role));
    if (beyond !== null) {
      return forbidden(`The role "${role.name}" goes further than your own rights ("${inWords(beyond)}"). Ask an owner or admin.`);
    }
  }
  return null;
}

/** For each role: may the person give it to somebody, and take it from somebody? The role Owner only goes with the ownership. */
export async function reachOfRoles(prisma: PrismaClient, actor: Actor, roles: readonly StoredRole[]): Promise<Array<{ mayGive: boolean; mayTake: boolean }>> {
  const held = await rightsOfPerson(prisma, actor);
  return roles.map((role) => {
    const mayTake = rightBeyond(held, rightsOfRole(role)) === null;
    return { mayGive: mayTake && !isOwnerRole(role), mayTake };
  });
}

/**
 * A changed role: only an owner changes the role Admin, nobody else changes a role they hold themselves, and everybody
 * changes only rights they have.
 */
export async function refuseRoleChange(
  prisma: PrismaClient,
  actor: Actor,
  before: StoredRole & { id: string },
  capabilities: unknown,
): Promise<Refusal | null> {
  const [old, wanted] = [rightsOfRole(before), rightsOfRole({ capabilities })];
  const changed = COMPARED.filter((name) => old[name] !== wanted[name]);
  if (changed.length === 0 || (await isWorkspaceOwner(prisma, actor))) return null;
  if (isAdminRole(before)) return forbidden("Only an owner can change the rights of the role Admin.");

  const { personalRole, teamRoles } = await getEffectiveCapabilities(prisma, actor.actorId, actor.workspaceId);
  if (personalRole?.id === before.id || teamRoles.some(({ roleId }) => roleId === before.id)) {
    return forbidden("You hold this role yourself. Ask an owner or another admin to change its rights.");
  }
  const held = await rightsOfPerson(prisma, actor);
  const beyond = changed.find((name) => Math.max(SCOPE_ORDER[old[name]], SCOPE_ORDER[wanted[name]]) > SCOPE_ORDER[held[name]]);
  return beyond === undefined ? null : forbidden(`You can change only rights that you have yourself, and "${inWords(beyond)}" goes further than yours.`);
}

/** With `userId` the roles of their teams count too; null asks about the own role alone. */
type Person = { role: MemberRole; roleId: string | null; userId: string | null };

/** The role of an invitation, or of a membership without a role of its own, which very old workspaces have. */
async function roleOfType(prisma: PrismaClient, workspaceId: string, type: MemberRole): Promise<StoredRole> {
  const { name, capabilities } = BUILT_IN_ROLE_DEFAULTS[type];
  const role = await prisma.workspaceRole.findUnique({ where: { workspaceId_name: { workspaceId, name }, isBuiltIn: true } });
  return role ?? { name, isBuiltIn: true, capabilities };
}

/** Refuses to change, remove, renew or bring back somebody who has more rights than the acting person. An owner answers only to an owner. */
export async function refuseStrongerPerson(prisma: PrismaClient, actor: Actor, person: Person): Promise<Refusal | null> {
  if (person.role === "OWNER") {
    return (await isWorkspaceOwner(prisma, actor)) ? null : forbidden("Only an owner can do this with an owner.");
  }
  const role = person.roleId === null ? null : await prisma.workspaceRole.findUnique({ where: { id: person.roleId } });
  // Also of somebody deactivated or invited: they are in their teams, and have those roles when they come back or accept.
  const teams =
    person.userId === null
      ? []
      : await prisma.team.findMany({
          where: { workspaceId: actor.workspaceId, members: { some: { userId: person.userId } } },
          select: { workspaceRole: { select: { name: true, isBuiltIn: true, capabilities: true } } },
        });
  return refuseStrongerRole(prisma, actor, [role ?? (await roleOfType(prisma, actor.workspaceId, person.role)), ...teams.map((team) => team.workspaceRole)]);
}
