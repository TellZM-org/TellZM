import type { FastifyInstance } from "fastify";
import { isActiveWorkspaceMember } from "../../../lib/workspace-guard.js";
import { checkPageAccess } from "../page-permission.service.js";
import { evaluateRequestPolicy } from "../../policy/policy-gate.service.js";
import type { AuthClaims } from "../../../plugins/auth.plugin.js";
import { resolveToken as resolveDemoToken } from "../../../edition/demo.js";

import type { PolicyDecision } from "../../policy/policy-gate.service.js";
import { isLocalSessionLive } from "../../auth/session-cutoff.service.js";

/**
 * Who asks (spec 079 T070). A signed-in person: the company sign-in policy
 * applies. A demo session (UAT only): a machine identity, exempt from that
 * policy by this explicit marker as on REST (`authKind === "machine"`), and
 * its session is resolved again on every question, so a session that ended
 * or was removed stops the socket at the next re-check (phase 13 fix round 1).
 */
export type PageRoomCaller = { kind: "clerk" } | { kind: "demo"; token: string };

/** What the room is told: the access, and a policy decision that blocked or would block (for the audit row). */
export type PageRoomAccess = { view: boolean; edit: boolean; policy?: PolicyDecision };

/**
 * What a socket's user may do with a page's live document (spec 079, task 9).
 *
 * This is the rule the REST block routes apply, asked of the same functions:
 * the pages route plugin's workspace guard (an ACTIVE member of the page's live
 * workspace, for a user who is not deleted: `isActiveWorkspaceMember`) and then
 * `checkPageAccess` at "view" or "edit". On top of that the page must belong to
 * the workspace the socket connected for, which REST gets from the URL.
 *
 * And the company SSO / two-factor policy the REST plugin applies to every
 * page route before it runs (`evaluateRequestPolicy`, the same function and
 * the same mode handling): a `block` decision is a refusal like any other, a
 * `warn` decision is allowed. The decision is made from the claims of the
 * token the socket connected with, which the caller supplies. Page routes name
 * no company, so the policy is the strictest one across the user's companies.
 * (Side effect not repeated here: REST also records a violation row and sets a
 * warning header; the room records nothing.)
 *
 * A demo session's socket (`caller.kind === "demo"`, spec 079 T070) is exempt
 * from that policy by the same explicit marker the REST policy plugin keys on
 * (`request.authKind === "machine"`), never by empty claims that happen to
 * pass; instead its session must still resolve to this user (resolveDemoToken,
 * the auth plugin's lookup).
 *
 * Everything that is not an exact yes answers `{ view: false, edit: false }`:
 * a missing page, a deleted page, a page of another workspace and a user
 * without access are one answer, so a caller learns nothing from a refusal.
 */
export async function pageRoomAccess(
  fastify: FastifyInstance,
  pageId: string,
  userId: string,
  socketWorkspaceId: string,
  claims: AuthClaims = { fva: null, sid: null },
  caller: PageRoomCaller = { kind: "clerk" },
): Promise<PageRoomAccess> {
  const none: PageRoomAccess = { view: false, edit: false };
  const prisma = fastify.prisma;

  const page = await prisma.page.findFirst({
    where: { id: pageId, deletedAt: null },
    select: { workspaceId: true },
  });
  if (!page || page.workspaceId !== socketWorkspaceId) return none;
  if (!(await isActiveWorkspaceMember(prisma, page.workspaceId, userId))) return none;

  if (caller.kind === "demo") {
    const session = await resolveDemoToken(prisma, caller.token);
    if (session?.user?.id !== userId) return none;
  } else if (!(await isLocalSessionLive(prisma, claims.sid, userId))) {
    return none;
  }
  const decision =
    caller.kind === "demo"
      ? null
      : await evaluateRequestPolicy({ prisma, redis: fastify.redis, log: fastify.log }, userId, claims, { pageId });
  if (decision?.outcome.action === "block") return { ...none, policy: decision };
  const policy = decision && decision.outcome.action === "warn" ? { policy: decision } : {};

  const view = await checkPageAccess(prisma, pageId, userId, "view");
  if (!view) return none;
  const edit = await checkPageAccess(prisma, pageId, userId, "edit");
  return { view, edit, ...policy };
}
