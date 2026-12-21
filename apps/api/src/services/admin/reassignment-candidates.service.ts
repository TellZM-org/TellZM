import type { PrismaClient } from "@prisma/client";
import type {
  ReassignmentCandidatesQuery,
  ReassignmentCandidatesResponse,
} from "@axon/shared-types";
import { resolveAccessibleWorkspaceIds } from "./user-archival.service.js";

/**
 * Users who can actually receive the departing user's work: an active member of
 * at least one workspace where the departing user is also an active member.
 *
 * The `isActive: true` on the DEPARTING side is load-bearing and must not be
 * relaxed to make the list non-empty. A membership an admin deliberately
 * deactivated is not reachability, and treating it as such would offer
 * recipients for work that will never move. (It also means this returns an
 * empty list for an already-archived user, since archiving deactivates every
 * membership — see the design doc; the picker runs before archiving.)
 *
 * The departing side is resolved via `resolveAccessibleWorkspaceIds` — the
 * same helper the archive path uses to decide what a recipient can actually
 * reach — rather than re-deriving it here. That keeps the picker and the
 * archive path agreeing by construction: a soft-deleted workspace is excluded
 * from both, so a candidate can never be offered on the strength of a
 * workspace the archive path would refuse to reassign into. The candidate
 * side gets the same `workspace: { deletedAt: null }` guard for the same
 * reason.
 */
export async function listReassignmentCandidates(
  prisma: PrismaClient,
  userId: string,
  filters: ReassignmentCandidatesQuery,
): Promise<ReassignmentCandidatesResponse> {
  const workspaceIds = await resolveAccessibleWorkspaceIds(prisma, userId);

  if (workspaceIds.length === 0) {
    return { candidates: [], departingUserWorkspaceCount: 0, departingUserWorkspaces: [] };
  }

  // Decorate the reachable ids with the fields the UI needs to build a link,
  // then drop personal workspaces: ensurePersonalWorkspace gives every
  // non-demo user a solo OWNER membership in one, no one else can ever join
  // it, and POST /workspaces/:id/invite refuses it with 403 regardless of
  // role. Naming it in missingWorkspaces would promise a fix the product
  // cannot deliver, so it is excluded from the total here — before it ever
  // reaches the candidate query below — rather than merely hidden from the
  // guidance fields. Filtering only the display fields would leave it able
  // to inflate departingUserWorkspaceCount relative to what candidates are
  // actually measured against, breaking the "shared + missing = total"
  // invariant the UI relies on.
  //
  // The reachability decision itself stays in resolveAccessibleWorkspaceIds —
  // the same helper archiveUser uses — so the picker cannot drift from it on
  // *which* workspaces are reachable at all; this is an additional filter
  // layered on top, not a change to that decision.
  const departingUserWorkspaces = await prisma.workspace.findMany({
    where: { id: { in: workspaceIds }, isPersonal: false },
    select: { id: true, name: true, slug: true },
    orderBy: [{ name: "asc" }, { id: "asc" }],
  });
  const shareableWorkspaceIds = departingUserWorkspaces.map((w) => w.id);

  // One row per (candidate, shared workspace); collapsed below. Scoped to
  // shareableWorkspaceIds (not the raw workspaceIds) so a candidate's
  // sharedWorkspaceCount can never count a personal workspace that has
  // already been dropped from the total above.
  const rows = await prisma.workspaceMember.findMany({
    where: {
      workspaceId: { in: shareableWorkspaceIds },
      isActive: true,
      userId: { not: userId },
      workspace: { deletedAt: null },
      user: {
        deletedAt: null,
        ...(filters.search
          ? {
              OR: [
                { name: { contains: filters.search, mode: "insensitive" as const } },
                { email: { contains: filters.search, mode: "insensitive" as const } },
              ],
            }
          : {}),
      },
    },
    select: { userId: true, workspaceId: true, user: { select: { id: true, name: true, email: true } } },
  });

  const byUser = new Map<
    string,
    { id: string; name: string | null; email: string; sharedWorkspaceIds: Set<string> }
  >();
  for (const r of rows) {
    const existing = byUser.get(r.userId);
    if (existing) existing.sharedWorkspaceIds.add(r.workspaceId);
    else byUser.set(r.userId, { ...r.user, sharedWorkspaceIds: new Set([r.workspaceId]) });
  }

  const candidates = [...byUser.values()]
    .map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      sharedWorkspaceCount: u.sharedWorkspaceIds.size,
      missingWorkspaces: departingUserWorkspaces.filter((w) => !u.sharedWorkspaceIds.has(w.id)),
    }))
    .sort((a, b) =>
      b.sharedWorkspaceCount - a.sharedWorkspaceCount ||
      (a.name ?? a.email).localeCompare(b.name ?? b.email),
    )
    .slice(0, filters.limit);

  return {
    candidates,
    departingUserWorkspaceCount: departingUserWorkspaces.length,
    departingUserWorkspaces,
  };
}

/** Route-level existence check, kept here so no Prisma call lives in the handler. */
export async function userExists(prisma: PrismaClient, userId: string): Promise<boolean> {
  return (await prisma.user.count({ where: { id: userId } })) > 0;
}
