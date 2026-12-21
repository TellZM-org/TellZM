/**
 * Enforces each company's SSO / 2FA policy.
 *
 * A separate plugin rather than code inside auth.plugin.ts: that file returns
 * early on a Redis cache hit, so enforcement added after user resolution would
 * silently skip the majority of requests. As its own preHandler, this always
 * runs — and it reads the claims auth.plugin publishes on request.authClaims.
 *
 * A token of an assistant has no second factor and no SSO session, so the
 * policy does not apply to it: a connection keeps its access until the person
 * or an admin ends it (documented under Accounts). With the built-in sign-in a
 * person who does not meet the policy cannot connect a new one; see
 * isExemptPathForLocalAccounts.
 */
import fp from "fastify-plugin";
import type { FastifyInstance, FastifyRequest, FastifyReply } from "fastify";
import { evaluateRequestPolicy, recordPolicyDecision } from "../services/policy/policy-gate.service.js";
import { appUrl } from "../lib/public-urls.js";
import { getPort } from "../edition/registry.js";

/**
 * Paths enforcement must never block, matched by exact equality. Blocking the
 * enrolment surface would trap a user in `enforce` mode: they cannot reach the
 * page that would make them compliant. Kept separate from EXEMPT_PREFIXES
 * because prefix matching over-exempts: "/users/me" as a *prefix* would also
 * exempt live data routes like "/users/me/page-pins".
 */
const EXEMPT_EXACT = new Set([
  "/health",
  "/users/me",
  // The admin UI cannot render the page that turns a policy off without
  // being able to list/read companies first — an admin locked out by
  // `enforce` must still reach it. Only the collection root and a bare
  // `/companies/:id` are exempt; deeper subpaths (/companies/:id/projects
  // etc.) stay enforced — see COMPANY_BY_ID_RE below for the bare-id case.
  "/companies",
]);

/**
 * Paths enforcement must never block, matched as a prefix. Each entry here is
 * a route namespace that is either not company data (SAML SP, webhooks,
 * OAuth) or already publicly served (uploads, thumbnails) — never a data
 * route that merely happens to share a leading segment with one.
 */
const EXEMPT_PREFIXES = ["/auth/saml/", "/webhooks/", "/oauth/", "/uploads/", "/thumbnails/"];

/** `/companies/<id>/auth/...` — the policy and domain admin surface. */
const COMPANY_AUTH_RE = /^\/companies\/[^/]+\/auth(\/|$)/;

/** `/companies/<id>` with nothing after it — the single-company read the
 *  admin UI needs to render the auth-policy page. Anchored with `$` so it
 *  does not swallow `/companies/<id>/projects` and similar. */
const COMPANY_BY_ID_RE = /^\/companies\/[^/]+$/;

/** Methods safe to exempt on the bare `/companies/:id` route. That exemption
 *  exists only so a locked-out admin can *read* their way to the page that
 *  disables the policy — it must not also exempt PATCH /companies/:id (the
 *  company rename/slug-update route), which would let a non-compliant admin
 *  mutate company settings with zero enforcement. HEAD is included because
 *  Fastify routes it alongside GET. */
const SAFE_READ_METHODS = new Set(["GET", "HEAD"]);

/**
 * Sign-in by an outside service (the cloud): two-step is set up there, so the
 * person must be able to leave the app and come back.
 *
 * `method` matters only for `COMPANY_BY_ID_RE` — every other exemption here
 * (the SAML SP, webhooks, OAuth, uploads, thumbnails, health, /users/me, the
 * /companies collection, and the /companies/:id/auth/* surface) stays
 * exempt for every method. In particular COMPANY_AUTH_RE must NOT be
 * method-restricted: the admin's escape hatch there is a POST/PUT to the
 * policy endpoint that turns enforcement off, and restricting that to GET
 * would recreate the exact lockout this exemption exists to prevent.
 */
export function isExemptPathForCloudSignIn(pathname: string, method: string): boolean {
  if (COMPANY_AUTH_RE.test(pathname)) return true;
  if (COMPANY_BY_ID_RE.test(pathname)) return SAFE_READ_METHODS.has(method);
  if (EXEMPT_EXACT.has(pathname)) return true;
  return EXEMPT_PREFIXES.some((p) => pathname.startsWith(p));
}

/**
 * Built-in sign-in: while two-step is required, a member without it reaches
 * only `/auth/*` (set-up and sign-out) and their own profile. The wide list
 * above would let an admin without two-step turn the requirement off, and a
 * member connect an assistant. Nobody is trapped: every member can set up
 * two-step at `/auth/totp/*`.
 */
export function isExemptPathForLocalAccounts(pathname: string, method: string): boolean {
  if (pathname.startsWith("/auth/")) return true;
  if (pathname === "/users/me" && SAFE_READ_METHODS.has(method)) return true;
  return false;
}

export function isExemptPath(pathname: string, method: string, localAccounts = false): boolean {
  return localAccounts
    ? isExemptPathForLocalAccounts(pathname, method)
    : isExemptPathForCloudSignIn(pathname, method);
}

// Kept importable from here: the cache and its reset belong to the shared gate now.
export { anyPolicyRowsExist, __resetPolicyExistsCacheForTests } from "../services/policy/policy-gate.service.js";

async function policyEnforcementPlugin(fastify: FastifyInstance) {
  fastify.addHook("preHandler", async (request: FastifyRequest, reply: FastifyReply) => {
    const user = request.user as { id: string } | undefined;
    if (!user) return; // unauthenticated routes are auth.plugin's business

    // Machine identities (guest-demo sessions, internal short-lived tokens,
    // and `ax_` MCP OAuth access tokens used against the REST API) have no
    // second factor to enrol and no SSO session to establish — enforcing
    // policy against them can never move them toward compliance, only break
    // the automation that authenticated with that token. auth.plugin.ts
    // marks these explicitly via request.authKind; we key off that positive
    // marker rather than inferring the exemption from absent authClaims,
    // which would also (wrongly) exempt a genuine Clerk user whose claims
    // happened to be empty.
    if (request.authKind === "machine") return;

    const pathname = request.url.split("?")[0] ?? "";
    const localAccounts = getPort("auth").localAccounts;
    if (isExemptPath(pathname, request.method, localAccounts)) return;

    const claims = request.authClaims ?? { fva: null, sid: null };

    // The decision itself (the cached "any policy at all" check, company and
    // policy resolution that fails open on a database error, the SSO session
    // lookup and `decide`) is shared with the page room: see policy-gate.service.ts.
    const decision = await evaluateRequestPolicy(
      { prisma: fastify.prisma, redis: fastify.redis, log: request.log },
      user.id,
      claims,
      (request.params ?? {}) as Record<string, string>,
    );
    if (!decision) return;
    const { outcome } = decision;

    if (outcome.action === "allow") return;

    recordPolicyDecision({ prisma: fastify.prisma, redis: fastify.redis, log: request.log }, user.id, decision);

    if (outcome.action === "warn") {
      reply.header("X-Auth-Policy-Warning", outcome.control ?? "unknown");
      return;
    }

    // Spec 078 T147 — the MFA enrolment surface is the app's account-security
    // page (the provider's own account component); the SSO answer stays the
    // sign-in screen, since enrolment there is re-authenticating through the
    // identity provider.
    const enrolUrl =
      outcome.control === "mfa" ? `${appUrl()}/account/security` : `${appUrl()}/sign-in`;
    return reply.status(403).send({
      success: false,
      error: {
        code: "AUTH_POLICY_VIOLATION",
        message:
          outcome.control === "mfa"
            ? "Your organisation requires two-factor authentication."
            : "Your organisation requires signing in through your identity provider.",
        details: { control: outcome.control, enrolUrl },
      },
    });
  });
}

export default fp(policyEnforcementPlugin);
