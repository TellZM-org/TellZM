/**
 * Whoever decides by the type ADMIN of a membership gives an admin with a limited role what the role took away, and keeps
 * it from somebody whose role gives it (spec 088, group 9). Code asks for a right (`refuseWithoutRight`), or
 * `isAdministrator` where no right fits (services/administrators.ts).
 *
 * This test counts the lines with "ADMIN" in every file. A new file, or a number that changed, fails here until the line
 * is gone or has a true reason. The role inside a company or a project is another thing and stays.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const COMPANY = "the role in the company, which has no roles of its own";
const LIST = "a list of types, no decision";
/** The type goes with the built-in role Admin (`typeWithRole` in role.service.ts), so asking it is asking `administers`. */
const ADMINS = "administrators, for something no right fits";
const PLACES: Record<string, [lines: number, reason: string]> = {
  "cloud/billing/routes/billing.route.ts": [1, COMPANY],
  "cloud/billing/services/checkout.service.ts": [2, COMPANY],
  "cloud/billing/services/discounts.service.ts": [1, COMPANY],
  "cloud/billing/services/grants.service.ts": [2, COMPANY],
  "cloud/billing/services/quotes.service.ts": [1, COMPANY],
  "cloud/billing/services/summary.service.ts": [1, COMPANY],
  "cloud/billing/services/webhook.service.ts": [2, COMPANY],
  "cloud/billing/workers/billing-maintenance.worker.ts": [1, COMPANY],
  "cloud/demo/services/demo-session.service.ts": [1, "gives a visitor their type in their own demo"],
  "ee/companies/company-access-grant.service.ts": [1, COMPANY],
  "ee/companies/workspace-move.service.ts": [1, COMPANY],
  "lib/access-manifest.ts": [1, LIST],
  "services/account/account-closure.service.ts": [1, COMPANY],
  "services/administrators.ts": [2, "the one place that knows what the type means"],
  "services/apps/permissions.ts": [3, ADMINS],
  "services/auth/admin-auth.service.ts": [4, COMPANY],
  "services/base/base-table.service.ts": [1, COMPANY],
  "services/calendar/calendar-event.service.ts": [1, ADMINS],
  "services/calendar/permissions.ts": [1, ADMINS],
  "services/calendar/sub-calendar-access.service.ts": [1, ADMINS],
  "services/company-member.service.ts": [1, COMPANY],
  "services/company.service.ts": [1, COMPANY],
  "services/entity-snapshot/permissions.ts": [1, "members, no guests: the right is asked below it"],
  "services/form-process/draft.service.ts": [1, ADMINS],
  "services/invite.service.ts": [1, COMPANY],
  "services/leave-company.service.ts": [1, "the owner before a takeover becomes an admin"],
  "services/mcp/tools/projects.tools.ts": [2, LIST],
  "services/mcp/tools/types.ts": [1, LIST],
  "services/page/page-permission.service.ts": [1, ADMINS],
  "services/permission-resolver.service.ts": [1, LIST],
  "services/policy/auth-policy.service.ts": [1, COMPANY],
  "services/project-access-lists.service.ts": [1, LIST],
  "services/project-access/access.ts": [1, LIST],
  "services/project-access/facts.ts": [2, LIST],
  "services/project-owner-backfill.service.ts": [5, "a repair that ran once: whom to make the owner of a project"],
  "services/project.service.ts": [2, "the role in the project"],
  "services/role.service.ts": [1, "the type that goes with a role"],
  "services/space/space-role.service.ts": [2, ADMINS],
  "services/space/space.service.ts": [1, ADMINS],
  "services/visible-people.service.ts": [1, COMPANY],
  "services/workflow/usage.service.ts": [1, COMPANY],
  "services/workspace-duplication/access.ts": [1, COMPANY],
  "services/workspace-invite-delivery.service.ts": [1, COMPANY],
  "services/workspace.service.ts": [3, "the owner before a transfer becomes an admin; who may see the invitations"],
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return ["__tests__", "scripts", "node_modules"].includes(entry.name) ? [] : sources(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}
const linesWithAdmin = (file: string): number =>
  readFileSync(file, "utf8").split("\n").filter((line) => line.includes('"ADMIN"') && !/^\s*(\/\/|\*|\/\*)/.test(line)).length;

it("no new check of the type ADMIN", () => {
  const found = Object.fromEntries(sources(SRC).map((file) => [path.relative(SRC, file).split(path.sep).join("/"), linesWithAdmin(file)] as const).filter(([, lines]) => lines > 0));
  // The published edition has fewer folders: a named file may be missing.
  const named = Object.fromEntries(Object.entries(PLACES).filter(([name]) => existsSync(path.join(SRC, name))).map(([name, [lines]]) => [name, lines]));
  expect(found).toEqual(named);
});
