/**
 * The URL shapes this app serves, and the one list of segments that are
 * neither a Company slug nor a Workspace slug.
 *
 * A path is one of:
 *   /<workspaceSlug>/<module>/...              legacy, still supported
 *   /<companySlug>/<workspaceSlug>/<module>/... company-prefixed
 *   /<reservedRoot>/...                         app-level route, no tenant slug
 *
 * The third shape is the one that breaks naive parsers. Reading `parts[0]` as
 * a workspace slug on `/companies/acme/settings/general` yields the workspace
 * "companies", and links rebuilt from it point at routes that do not exist —
 * `/companies/settings` then redirects to `/companies/settings/settings/general`.
 *
 * This list previously existed three times (middleware, Sidebar, TopBar) with
 * three different sets of entries, so a segment added to one stayed missing
 * from the others. Keep it here and import it.
 */

/** First path segments that are app-level routes, never a Company or Workspace. */
export const RESERVED_ROOT_SEGMENTS: ReadonlySet<string> = new Set([
  // /.well-known/... (spec 078 T185) — RFC 9116 security.txt; must never be
  // read as a company slug by maybeRewriteCompanyPrefix.
  ".well-known",
  // /account/... (spec 078 T131) — account-level settings (account data):
  // never a company or workspace slug.
  "account",
  "_next",
  "admin",
  "api",
  // /ar/... (spec 078 T222) — Arabic public pages (/ar/pricing, /ar/sign-in,
  // /ar/sign-up); never a company or workspace slug.
  "ar",
  // /auth/enrol-two-step (spec 081) — where a company that requires two-step sign-in sends its members.
  "auth",
  "blog",
  "companies",
  // /contact (spec 078 T178) — the public contact page; never a company slug.
  "contact",
  "deleted-items",
  "demo",
  "docs",
  // /email/unsubscribed (spec 078 T156) — the unsubscribe confirmation page;
  // never a company or workspace slug.
  "email",
  "favicon.ico",
  "forms",
  // /icon (spec 078 T183) — Next.js metadata icon route.
  "icon",
  "internal",
  // /invite/:token (spec 078 T145) — the invite landing page; never a
  // company or workspace slug.
  "invite",
  "monitoring",
  "my-buckets",
  "oauth",
  "onboarding",
  // /opengraph-image (spec 078 T183) — Next.js metadata OG image route.
  "opengraph-image",
  // /p/:workspaceSlug/:pageSlug (spec 078 T217) — public published-page reader.
  "p",
  "privacy",
  // /pricing (spec 078 T123) — the public pricing page; never a company slug.
  "pricing",
  "profile",
  // /robots.txt (spec 078 T183) — Next.js metadata robots route.
  "robots.txt",
  "runtime-config.js",
  // /security (spec 078 T185) — public security trust page.
  "security",
  // /setup (spec 081) — the first person of a new installation.
  "setup",
  "sign-in",
  "sign-up",
  // /sitemap.xml (spec 078 T183) — Next.js metadata sitemap route.
  "sitemap.xml",
  // SAML SP landing pages (/sso/callback, /sso/error) — reserved so they are
  // never mistaken for a company slug and rewritten to a non-existent route.
  "sso",
  "tasks",
  "terms",
  "v",
]);

/** Second-position segments that identify a module, proving the first segment
 *  is a workspace rather than a company.
 *
 *  Every folder under app/(app)/[workspaceSlug] must be listed (a test checks
 *  it). A module missing here makes the legacy address /<workspace>/<module>
 *  read as company + workspace, so the page answers "Workspace not found". */
export const KNOWN_WORKSPACE_MODULES: ReadonlySet<string> = new Set([
  "all", "apis", "apps", "calendar", "data", "diagrams", "forms", "formulas",
  "grid", "gtd", "integrations", "members", "pages", "people", "portals",
  "process-checklist-runs", "process-checklists", "processes", "projects",
  "radar", "reports", "routines", "settings", "spaces", "tasks", "teams", "templates",
  "wiki", "whiteboards", "work", "workflows",
]);

export type ParsedRoute = {
  /** Company slug when the path carries one, else null. */
  companyPrefix: string | null;
  /** Workspace slug, or "" when the path addresses no workspace. Callers must
   *  treat "" as "hide workspace-dependent links" rather than building a URL
   *  with an empty segment. */
  workspaceSlug: string;
  /** Segments after the workspace slug. Empty when there is no workspace. */
  rest: string[];
};

/**
 * Split a pathname into its tenant parts, by SHAPE alone.
 *
 * This is the one decision about what an address means: the middleware uses it
 * to pick the page, and the shell (sidebar, top bar, switcher, link prefix)
 * uses it to say where the person is. They must give the same answer.
 *
 * It used to take the caller's company list and treat the first segment as a
 * company only when that list contained it. A person invited to a workspace is
 * not a member of its Company, so for them /<company>/<workspace>/... was read
 * as workspace = <company>: the page showed the linked workspace (the
 * middleware strips the first segment whatever it is) while the shell stayed on
 * the previous workspace and built links into one that does not exist.
 *
 * The rule: a company prefix is followed by a workspace slug, never directly
 * by a module name. So with two or more segments, the first is a company
 * unless the second is a module.
 *
 * A Company and a Workspace may share a slug; on prod `tellzm` is both. The
 * legacy /tellzm/spaces/<id> stays workspace = tellzm because "spaces" is a
 * module. The trade-off: a workspace whose slug is exactly a module name
 * ("data", "settings") cannot be addressed with a company prefix.
 */
export function parseRoute(pathname: string): ParsedRoute {
  const parts = pathname.split("/").filter(Boolean);
  const first = parts[0];

  // No tenant slug anywhere on an app-level route.
  if (!first || RESERVED_ROOT_SEGMENTS.has(first)) {
    return { companyPrefix: null, workspaceSlug: "", rest: [] };
  }

  const second = parts[1];

  // Legacy shape: /<workspace> or /<workspace>/<module>/...
  if (second === undefined || KNOWN_WORKSPACE_MODULES.has(second)) {
    return { companyPrefix: null, workspaceSlug: first, rest: parts.slice(1) };
  }

  // Company-prefixed. Guard the second position too: /acme/profile is a
  // company-prefixed app route, not a workspace named "profile".
  if (RESERVED_ROOT_SEGMENTS.has(second)) {
    return { companyPrefix: first, workspaceSlug: "", rest: [] };
  }
  return { companyPrefix: first, workspaceSlug: second, rest: parts.slice(2) };
}

/**
 * The Company slug that should prefix links to the workspace the person is in.
 *
 *   1. The address carries a company prefix: use it.
 *   2. Legacy address: the Company that owns the routed workspace. When that
 *      Company is not in the person's list (they were invited to the workspace
 *      only), return "" so links stay in the legacy shape, which always works,
 *      rather than borrow another Company's slug.
 *   3. No workspace in the address, or the workspace list has not loaded:
 *      the person's active Company.
 *
 * `workspaces` is undefined while the list is loading.
 */
export function resolveCompanySlug(input: {
  pathname: string;
  workspaces: readonly { slug: string; companyId: string }[] | undefined;
  companies: readonly { id: string; slug: string }[];
  activeCompanySlug: string;
}): string {
  const { companyPrefix, workspaceSlug } = parseRoute(input.pathname);
  if (companyPrefix) return companyPrefix;
  if (workspaceSlug && input.workspaces) {
    const workspace = input.workspaces.find((w) => w.slug === workspaceSlug);
    if (workspace) {
      return input.companies.find((c) => c.id === workspace.companyId)?.slug ?? "";
    }
  }
  return input.activeCompanySlug;
}
