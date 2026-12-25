import type { EditionModule } from "../../ports.js";
import type { ManifestEntry } from "../../../lib/access-manifest.js";

const manifest: Record<string, ManifestEntry> = {
  "POST /auth/sign-in": {
    projects: "no",
    access: "public",
    reason: "Community built-in sign-in; attempt limits and same response for unknown accounts (spec 081 local-auth-api).",
  },
  "POST /auth/sign-in/second-factor": {
    projects: "no",
    access: "public",
    reason: "Completes sign-in with a TOTP or recovery code; holder of the signed challenge only.",
  },
  "POST /auth/token": {
    projects: "no",
    access: "public",
    reason: "Exchanges the HttpOnly session cookie for a 60-second Bearer token; requires matching Origin and JSON.",
  },
  "POST /auth/sign-out": {
    projects: "no",
    access: "public",
    reason: "Ends the session named by the cookie; same Origin rules as other cookie routes.",
  },
  "GET /auth/sessions": {
    projects: "no",
    access: "custom",
    reason: "Signed-in person only (authKind clerk); lists live sessions for the caller, marking the Bearer sid.",
  },
  "GET /auth/two-step": {
    projects: "no",
    access: "custom",
    reason:
      "Signed-in person only (authKind clerk); two-step enrolment status for the caller (enabled, required, recovery codes left).",
  },
  "DELETE /auth/sessions/:id": {
    projects: "no",
    access: "custom",
    reason: "Signed-in person only (authKind clerk); ends one of the caller's sessions.",
  },
  "DELETE /auth/sessions": {
    projects: "no",
    access: "custom",
    reason: "Signed-in person only (authKind clerk); ends every other live session of the caller.",
  },
  "POST /auth/password": {
    projects: "no",
    access: "custom",
    reason: "Signed-in person only (authKind clerk); changes password and ends other sessions.",
  },
  "POST /auth/password/forgot": {
    projects: "no",
    access: "public",
    reason: "Always the same answer; per-email and per-address limits; mail only when configured.",
  },
  "POST /auth/password/reset": {
    projects: "no",
    access: "public",
    reason: "Uses a one-time reset token; ends all sessions; does not sign in.",
  },
  "POST /auth/totp/start": {
    projects: "no",
    access: "custom",
    reason: "Signed-in person only (authKind clerk); starts two-step enrolment after password check.",
  },
  "POST /auth/totp/confirm": {
    projects: "no",
    access: "custom",
    reason: "Signed-in person only (authKind clerk); confirms enrolment and returns recovery codes once.",
  },
  "DELETE /auth/totp": {
    projects: "no",
    access: "custom",
    reason: "Signed-in person only (authKind clerk); turns off two-step after password check.",
  },
  "POST /auth/recovery-codes": {
    projects: "no",
    access: "custom",
    reason: "Signed-in person only (authKind clerk); replaces recovery codes after password check.",
  },
  "POST /invites/:token/accept-with-password": {
    access: "public",
    reason:
      "Community edition: holder of the invite link sets name and password, accepts one placeholder invitation, and receives a session cookie; rate-limited like GET /invites/:token; refuses when another person is signed in, when the invitee already has an account, or when the password fails before the link is used.",
  },
  "GET /companies/:companyId/sign-in-settings": {
    access: "company",
    reason:
      "Company OWNER or ADMIN (authKind clerk); per-member password and two-step flags for the admin UI; no secrets.",
  },
  "POST /companies/:companyId/members/:userId/reset-password-link": {
    access: "company",
    reason:
      "Company OWNER or ADMIN (authKind clerk); admin-auth.service refuses non-owners acting on owners, self-reset, and pending invitees; returns a one-time 24-hour reset link.",
  },
  "POST /companies/:companyId/members/:userId/reset-two-step": {
    access: "company",
    reason:
      "Company OWNER or ADMIN (authKind clerk); turns off the member's two-step, ends their sessions, notifies them, and records the action.",
  },
  "PUT /companies/:companyId/two-step-requirement": {
    access: "company",
    reason:
      "Company OWNER or ADMIN (authKind clerk); sets CompanyAuthPolicy.mfaMode to enforce or off; the admin must have two-step on before requiring it.",
  },
  "GET /setup/status": {
    projects: "no",
    access: "public",
    reason: "Community installation: whether first-time setup is still required.",
  },
  "POST /setup": {
    projects: "no",
    access: "public",
    reason:
      "Community installation: holder of the setup code creates the owner, company, first workspace and personal workspace; rate-limited per address.",
  },
};

/** Loaded whenever no other module brings a sign-in of its own (AuthPort.localAccounts). */
const localAccountsModule: EditionModule = {
  name: "community",
  ports: {},
  manifest,
  publicPaths: [
    { kind: "exact", method: "POST", path: "/auth/sign-in" },
    { kind: "exact", method: "POST", path: "/auth/sign-in/second-factor" },
    { kind: "exact", method: "POST", path: "/auth/token" },
    { kind: "exact", method: "POST", path: "/auth/sign-out" },
    { kind: "exact", method: "POST", path: "/auth/password/forgot" },
    { kind: "exact", method: "POST", path: "/auth/password/reset" },
    { kind: "pattern", method: "POST", pattern: "/invites/:token/accept-with-password" },
    { kind: "exact", method: "GET", path: "/setup/status" },
    { kind: "exact", method: "POST", path: "/setup" },
  ],
  // Loaded here and not at the top: the routes reach the job queues, which open Redis connections on
  // import, and the `tellzm` command loads the edition too and must work while Redis is down.
  async registerRoutes(app) {
    const { default: authLocalRoute } = await import("../../../routes/auth-local.route.js");
    const { default: inviteLocalRoute } = await import("../../../routes/invite-local.route.js");
    const { default: companyAuthLocalRoute } = await import("../../../routes/company-auth-local.route.js");
    const { default: setupRoute } = await import("../../../routes/setup.route.js");
    await app.register(authLocalRoute);
    await app.register(inviteLocalRoute);
    await app.register(companyAuthLocalRoute);
    await app.register(setupRoute);
  },
};

export default localAccountsModule;
