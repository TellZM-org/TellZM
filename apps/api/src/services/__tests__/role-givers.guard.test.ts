/**
 * Whatever writes a role, or puts somebody into a team that can have one, must ask role-limits.ts first (spec 088 FR-001).
 * This test reads the sources for the usual ways to write one. A new file that has one fails here until it asks or is named
 * with a reason. It does not see a second function in a file that asks already: role-limits.test.ts tests what each does.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const WRITES =
  /\b(?:workspaceRole|workspaceRoleMember|teamMember)\s*\.(?:create|createMany|createManyAndReturn|update|updateMany|upsert)\(|\bworkspaceMember\s*\.(?:create|createMany|createManyAndReturn|upsert)\(|\bworkspaceMember\.(?:update|updateMany)\((?:(?!\}\s*\)).)*?data: \{[^}]*\brole(?:Id)?\b|\bteam\.(?:create|update|updateMany|upsert)\((?:(?!\}\s*\)).)*?\broleId\b|\bcompanyAccessGrant\.(?:create|update|upsert)\((?:(?!\}\s*\)).)*?roleMappings/s;

const ASKS = "asks role-limits.ts";
const PLACES: Record<string, string> = {
  "services/role.service.ts": ASKS,
  "services/team.service.ts": ASKS,
  "services/workspace.service.ts": ASKS,
  "services/page/page-template-action.service.ts": ASKS,
  "services/forget-member.ts": "an accepted invitation keeps the teams and roles that were given to its address",
  "services/personal-workspace.service.ts": "makes the person's own workspace, with them as its owner",
  "services/leave-company.service.ts": "the owner of the company takes over a workspace whose only owner they remove",
  "services/account/account-closure.service.ts": "a closed account passes the ownership on",
  "services/workspace-duplication/cloners/members.cloner.ts": "a copy keeps the roles of the original",
  "services/workspace-duplication/cloners/roles.cloner.ts": "a copy keeps the roles of the original",
  "services/workspace-duplication/cloners/teams.cloner.ts": "a copy keeps the teams of the original",
  "cloud/demo/services/demo-session.service.ts": "a visitor's own demo workspace",
  "ee/companies/company-access-grant.service.ts": ASKS,
};

/** They write no role, and give one all the same: an invitation to another address, somebody who comes back. */
const ASK_ABOUT_PEOPLE = ["routes/workspaces.route.ts", "services/member-profile.service.ts", "services/workspace.service.ts"];

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return ["__tests__", "scripts", "node_modules"].includes(entry.name) ? [] : sources(full);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
  });
}

it("every place that gives a role asks, or says why not", () => {
  const found = sources(SRC).filter((file) => WRITES.test(readFileSync(file, "utf8")));
  const names = found.map((file) => path.relative(SRC, file).split(path.sep).join("/"));
  expect(names.filter((name) => PLACES[name] === undefined)).toEqual([]);
  // The published edition has fewer folders: a named place may be missing, but not have become harmless.
  for (const [name, reason] of Object.entries(PLACES)) {
    if (!sources(SRC).some((file) => file.endsWith(name))) continue;
    expect(names, `${name} writes no role any more: remove the line`).toContain(name);
    if (reason === ASKS) expect(readFileSync(path.join(SRC, name), "utf8")).toMatch(/refuseStronger(?:Role|Person)\(/);
  }
  // `refuseManagingMember` in workspace.service.ts asks for the right to manage members too, and then the same.
  for (const name of ASK_ABOUT_PEOPLE) expect(readFileSync(path.join(SRC, name), "utf8"), name).toMatch(/refuse(?:StrongerPerson|ManagingMember)\(/);
});
