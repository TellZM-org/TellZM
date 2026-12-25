import type { MemberRole, Prisma, WorkspaceRole } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import type { ClonerModule, IdRegistry } from "../types.js";
import { cloners } from "../run.js";

type NewRole = Pick<WorkspaceRole, "name" | "description" | "isBuiltIn"> & { capabilities: unknown };

async function createRole(t: Prisma.TransactionClient, workspaceId: string, role: NewRole): Promise<string> {
  const { name, description, isBuiltIn, capabilities } = role;
  const created = await t.workspaceRole.create({
    data: { workspaceId, name, description, isBuiltIn, capabilities: capabilities as Prisma.InputJsonValue },
  });
  return created.id;
}

/**
 * The role record of a membership in the copy (spec 086). The role somebody holds is copied even when roles are left
 * out: without it the person would see what their membership type sees, which can be more than in the source.
 * A membership without a role record gets the built-in role of its type, which is what it counts as.
 */
export async function roleInCopy(
  t: Prisma.TransactionClient,
  registry: IdRegistry,
  workspaces: { sourceId: string; copyId: string },
  membership: { role: MemberRole; roleId: string | null },
): Promise<string> {
  const { sourceId, copyId } = workspaces;
  const builtIn = BUILT_IN_ROLE_DEFAULTS[membership.role];
  const held = await t.workspaceRole.findFirst({
    where: membership.roleId === null ? { workspaceId: sourceId, isBuiltIn: true, name: builtIn.name } : { id: membership.roleId },
  });
  if (held !== null) {
    const id = registry.get(held.id) ?? (await createRole(t, copyId, held));
    registry.set(held.id, id);
    return id;
  }
  const existing = await t.workspaceRole.findUnique({ where: { workspaceId_name: { workspaceId: copyId, name: builtIn.name } } });
  return existing?.id ?? createRole(t, copyId, { ...builtIn, isBuiltIn: true });
}

// Copies WorkspaceRole rows. Required for members and teams cloners that
// rewrite roleIds via the registry.
const mod: ClonerModule = {
  name: "roles",
  async create(tx, req, registry, newWorkspaceId) {
    if (req.entities.roles === "skip") return;
    const t = tx as Prisma.TransactionClient;
    const rows = await t.workspaceRole.findMany({
      where: { workspaceId: req.sourceWorkspaceId },
    });
    for (const r of rows) registry.set(r.id, await createRole(t, newWorkspaceId, r));
  },
};
cloners.push(mod);
export default mod;
