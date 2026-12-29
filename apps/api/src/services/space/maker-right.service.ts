/**
 * Whether the maker of something that writes by itself may still write into a table (spec 088): a data API, a public
 * form, a form action, a form on a page, a schedule, an integration, a process. The person who sets it up is asked with
 * `spaceWriteRefusal`; at every write this asks the maker again. Nothing is stored, so a role given back repairs all.
 */
import type { PrismaClient } from "@prisma/client";
import { isActiveWorkspaceMember } from "../../lib/workspace-guard.js";
import { getSpaceViewerAccess, spaceRoleRefusal, type SpaceWrite } from "./space-permissions.service.js";

export type MakerRefusal = { reason: "NOT_A_MEMBER" | "NO_SPACE_ROLE"; message: string; makerName: string };
/** What owners and admins see of something that does not write any more. */
export type Stopped = { message: string; makerName: string };

/** Why the maker may not write into this table now, or null. Null for a table without a space. */
export async function makerRefusal(
  prisma: PrismaClient,
  { tableId, makerId, write }: { tableId: string; makerId: string; write: SpaceWrite },
): Promise<MakerRefusal | null> {
  const space = await prisma.space.findFirst({ where: { tableId }, select: { id: true, tableId: true, name: true, workspaceId: true } });
  if (!space) return null;
  const refuse = async (reason: MakerRefusal["reason"], sentence: (name: string) => string): Promise<MakerRefusal> => {
    const maker = await prisma.user.findUnique({ where: { id: makerId }, select: { name: true } });
    const makerName = maker?.name ?? "The person who made it";
    return { reason, message: sentence(makerName), makerName };
  };
  // Asked apart from the role: a role in the space can outlive the membership.
  if (!(await isActiveWorkspaceMember(prisma, space.workspaceId, makerId))) {
    return refuse("NOT_A_MEMBER", (name) => `Stopped: ${name} is no longer an active member of this workspace.`);
  }
  const refusal = await spaceRoleRefusal(prisma, space, makerId, write);
  if (refusal === null) return null;
  const { canContribute } = await getSpaceViewerAccess(prisma, space.id, makerId);
  return refuse("NO_SPACE_ROLE", (name) => {
    if (!canContribute) return `Stopped: ${name} no longer has the contributor role in the space ${space.name}.`;
    if (write.kind === "structure") return `Stopped: ${name} no longer manages the space ${space.name}.`;
    return `${refusal} (${name}, space ${space.name})`;
  });
}

/** `makerRefusal` for a list: the answer for each row, asked once per maker and table. */
export async function stoppedMakers<T extends { tableId: string; makerId: string }>(
  prisma: PrismaClient,
  rows: readonly T[],
  write: SpaceWrite = { kind: "contribute" },
): Promise<Map<T, Stopped | null>> {
  const asked = new Map<string, Promise<MakerRefusal | null>>();
  const answers = await Promise.all(
    rows.map(async (row): Promise<[T, Stopped | null]> => {
      const key = `${row.tableId}:${row.makerId}`;
      const refusal = await (asked.get(key) ?? asked.set(key, makerRefusal(prisma, { ...row, write })).get(key)!);
      return [row, refusal && { message: refusal.message, makerName: refusal.makerName }];
    }),
  );
  return new Map(answers);
}
