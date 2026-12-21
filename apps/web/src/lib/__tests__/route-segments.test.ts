/**
 * Run with:  npx tsx --test apps/web/src/lib/__tests__/route-segments.test.ts
 * Uses node:test so apps/web needs no test-runner dependency.
 */
import test from "node:test";
import assert from "node:assert/strict";
import { readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  parseRoute,
  resolveCompanySlug,
  KNOWN_WORKSPACE_MODULES,
  RESERVED_ROOT_SEGMENTS,
} from "../route-segments.js";

test("the reported bug: a reserved root is never read as a workspace", () => {
  // Before the fix this returned workspaceSlug "companies", and the avatar
  // menu built /companies/settings — which redirects to
  // /companies/settings/settings/general.
  const r = parseRoute("/companies/acme/settings/general");
  assert.equal(r.workspaceSlug, "");
  assert.equal(r.companyPrefix, null);
});

test("every reserved root yields no workspace", () => {
  for (const seg of RESERVED_ROOT_SEGMENTS) {
    const r = parseRoute(`/${seg}/anything/else`);
    assert.equal(r.workspaceSlug, "", `expected no workspace for /${seg}`);
  }
});

test("/pricing (spec 078 T123) is never read as a workspace", () => {
  const r = parseRoute("/pricing");
  assert.equal(r.workspaceSlug, "");
  assert.equal(r.companyPrefix, null);
});

test("legacy shape: /<workspace>/<module>", () => {
  const r = parseRoute("/marketing/projects/123");
  assert.equal(r.companyPrefix, null);
  assert.equal(r.workspaceSlug, "marketing");
  assert.deepEqual(r.rest, ["projects", "123"]);
});

test("company-prefixed shape: /<company>/<workspace>/<module>", () => {
  const r = parseRoute("/acme/marketing/projects/123");
  assert.equal(r.companyPrefix, "acme");
  assert.equal(r.workspaceSlug, "marketing");
  assert.deepEqual(r.rest, ["projects", "123"]);
});

test("a company slug followed by a reserved root is not a workspace", () => {
  // /acme/profile is the profile page under a company prefix.
  const r = parseRoute("/acme/profile");
  assert.equal(r.companyPrefix, "acme");
  assert.equal(r.workspaceSlug, "");
});

test("workspace whose name matches a module is still a workspace", () => {
  const r = parseRoute("/marketing/settings/general");
  assert.equal(r.companyPrefix, null);
  assert.equal(r.workspaceSlug, "marketing");
});

test("shape decides: module in 2nd position means legacy", () => {
  const r = parseRoute("/marketing/projects/123");
  assert.equal(r.companyPrefix, null);
  assert.equal(r.workspaceSlug, "marketing");
});

test("shape decides: a non-module 2nd segment reads as a company prefix", () => {
  const r = parseRoute("/acme/marketing/projects");
  assert.equal(r.companyPrefix, "acme");
  assert.equal(r.workspaceSlug, "marketing");
});

test("root and empty paths are safe", () => {
  for (const p of ["/", "", "//"]) {
    const r = parseRoute(p);
    assert.equal(r.workspaceSlug, "");
    assert.equal(r.companyPrefix, null);
  }
});

test("a bare workspace path has no rest", () => {
  const r = parseRoute("/marketing");
  assert.equal(r.workspaceSlug, "marketing");
  assert.deepEqual(r.rest, []);
});

// ─── The company/workspace slug collision ────────────────────────────────
//
// Reported as "Space Breadcrumb clicks give 404": from
// /tellzm/spaces/<spaceId> the breadcrumb linked to /tellzm/spaces, which is
// read as company=tellzm + workspace=spaces — a workspace that does not exist.
//
// The cause is that a Company and a Workspace may legitimately share a slug.
// On prod, `tellzm` is both. Given the legacy URL /tellzm/spaces/<id> the
// parser saw a known company slug in first position and stopped there, taking
// "spaces" as the workspace.

test("the reported bug: a module name is never read as a workspace slug", () => {
  const r = parseRoute("/tellzm/spaces/cmfixturespace00000000001");
  assert.equal(r.workspaceSlug, "tellzm", "workspace must survive the collision");
  assert.equal(r.companyPrefix, null);
  assert.deepEqual(r.rest, ["spaces", "cmfixturespace00000000001"]);
});

test("every known module resists being read as a workspace", () => {
  for (const mod of ["spaces", "projects", "settings", "pages", "routines"]) {
    const r = parseRoute(`/tellzm/${mod}/x`);
    assert.equal(r.workspaceSlug, "tellzm", `/${mod} was read as a workspace`);
  }
});

test("a genuine company prefix still parses when the workspace is not a module", () => {
  const r = parseRoute("/acme/marketing/spaces/abc");
  assert.equal(r.companyPrefix, "acme");
  assert.equal(r.workspaceSlug, "marketing");
  assert.deepEqual(r.rest, ["spaces", "abc"]);
});

test("a company-prefixed workspace home still parses", () => {
  const r = parseRoute("/acme/marketing");
  assert.equal(r.companyPrefix, "acme");
  assert.equal(r.workspaceSlug, "marketing");
});

// ─── A company the caller cannot list ────────────────────────────────────
//
// Reported as "customers land on workspace not found, and a link into another
// workspace mixes two workspaces on screen". A person invited to a workspace
// is not a member of its Company, so the Company is missing from their company
// list. The middleware strips the first segment of /<company>/<workspace>/...
// whatever it is, so the PAGE renders the workspace — but the shell asked "is
// the first segment one of my companies?", got no, and read the company slug
// as the workspace: sidebar and top bar stayed on the previous workspace and
// every link they built pointed at /<x>/<company>/..., a workspace that does
// not exist.

test("the reported bug: a company prefix is read by shape, whoever is looking", () => {
  // parseRoute used to take the caller's company list as a second argument and
  // return workspace "acme" here when the list did not contain "acme".
  const r = parseRoute("/acme/marketing/projects/123");
  assert.equal(r.companyPrefix, "acme");
  assert.equal(r.workspaceSlug, "marketing");
  assert.deepEqual(r.rest, ["projects", "123"]);
});

test("parseRoute takes the pathname only: no company list can change the answer", () => {
  assert.equal(parseRoute.length, 1);
});

test("the shell and the middleware agree: a prefix is stripped exactly when parseRoute names one", () => {
  // The middleware rewrites /<a>/<b>/... to /<b>/... when parseRoute returns a
  // companyPrefix. The page then renders workspace <b>; the shell must say <b>.
  for (const path of ["/acme/marketing", "/acme/marketing/spaces/abc", "/zz-unknown/marketing/projects"]) {
    const r = parseRoute(path);
    assert.ok(r.companyPrefix, path);
    assert.equal(r.workspaceSlug, "marketing", path);
  }
  for (const path of ["/marketing", "/marketing/spaces/abc", "/marketing/teams", "/marketing/formulas/x"]) {
    const r = parseRoute(path);
    assert.equal(r.companyPrefix, null, path);
    assert.equal(r.workspaceSlug, "marketing", path);
  }
});

test("every module folder under [workspaceSlug] is a known module", () => {
  // A folder missing from the list makes /<workspace>/<folder> read as
  // company + workspace, and the page answers "Workspace not found".
  const dir = fileURLToPath(new URL("../../../app/(app)/[workspaceSlug]", import.meta.url));
  const folders = readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
  assert.ok(folders.length > 20, "module folders not found");
  const missing = folders.filter((f) => !KNOWN_WORKSPACE_MODULES.has(f));
  assert.deepEqual(missing, []);
});

test("every page folder at the top of app is a reserved root", () => {
  // Missing "auth" sent everybody whom a company asked for two-step sign-in to "Workspace not found".
  const folders = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  const app = fileURLToPath(new URL("../../../app", import.meta.url));
  const top = folders(app).flatMap((name) => (name.startsWith("(") ? folders(`${app}/${name}`) : [name]));
  const pages = top.filter((name) => !name.startsWith("[") && !name.startsWith("_"));
  assert.ok(pages.length > 10, "page folders not found");
  assert.deepEqual(pages.filter((name) => !RESERVED_ROOT_SEGMENTS.has(name)), []);
  assert.deepEqual(parseRoute("/auth/enrol-two-step"), { companyPrefix: null, workspaceSlug: "", rest: [] });
});

// ─── The link prefix ─────────────────────────────────────────────────────

const ACME = { id: "c-acme", slug: "acme" };
const PERSONAL = { id: "c-personal", slug: "personal-co" };
const MARKETING = { slug: "marketing", companyId: "c-acme" };
const MY_WORK = { slug: "personal-1", companyId: "c-personal" };

test("link prefix: the address's own company prefix wins", () => {
  const slug = resolveCompanySlug({
    pathname: "/acme/marketing/projects",
    workspaces: [MY_WORK, MARKETING],
    companies: [PERSONAL], // invited to the workspace only: acme is not listed
    activeCompanySlug: "personal-co",
  });
  assert.equal(slug, "acme");
});

test("link prefix on a legacy address: the company that owns the routed workspace, not the active one", () => {
  const slug = resolveCompanySlug({
    pathname: "/marketing/projects",
    workspaces: [MY_WORK, MARKETING],
    companies: [PERSONAL, ACME],
    activeCompanySlug: "personal-co",
  });
  assert.equal(slug, "acme");
});

test("link prefix on a legacy address: no borrowed company when the owner is not listed", () => {
  // Before: "personal-co", so links read /personal-co/marketing/...
  const slug = resolveCompanySlug({
    pathname: "/marketing/projects",
    workspaces: [MY_WORK, MARKETING],
    companies: [PERSONAL],
    activeCompanySlug: "personal-co",
  });
  assert.equal(slug, "");
});

test("link prefix: the active company off a workspace, and while the workspace list loads", () => {
  const base = { companies: [PERSONAL, ACME], activeCompanySlug: "acme" };
  assert.equal(resolveCompanySlug({ ...base, pathname: "/profile", workspaces: [MARKETING] }), "acme");
  assert.equal(resolveCompanySlug({ ...base, pathname: "/marketing", workspaces: undefined }), "acme");
  assert.equal(resolveCompanySlug({ ...base, pathname: "/unknown-ws", workspaces: [MARKETING] }), "acme");
});
