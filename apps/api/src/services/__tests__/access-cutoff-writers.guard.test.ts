/**
 * Spec 081 T058: whoever takes a person's access away also ends their live connections
 * (services/access-cutoff.service.ts), or a removed person keeps receiving the workspace's events.
 *
 * Every file that writes a workspace membership, or marks a person, workspace or company as deleted,
 * is listed with its number of writes. A new write fails here until somebody has decided whether it
 * takes access away. `cutsOff` files must call the service; the others say why they need not.
 */
import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const MEMBERSHIP_WRITE = /\.workspaceMember\s*\.\s*(?:update|updateMany|upsert|delete|deleteMany)\s*\(/g;
/** `deletedAt` set to a time inside the call's own arguments. `deletedAt: null` in a filter does not count. */
const MARKED_DELETED =
  /\.(?:user|workspace|company)\s*\.\s*(?:update|updateMany)\s*\((?:(?!\n\s*\}\);)[\s\S]){0,400}?deletedAt: (?:now|new Date\(\))/g;

const CUTS_OFF = /\b(?:void|await) (?:endUserAccess|endWorkspaceAccess|endWorkspaces)\(/;

type Entry = { writes: number } & ({ cutsOff: true } | { reason: string });

const KNOWN: Record<string, Entry> = {
  "services/workspace.service.ts": { writes: 5, cutsOff: true },
  "services/admin/user-archival.service.ts": { writes: 3, cutsOff: true },
  "services/account/account-closure.service.ts": { writes: 4, cutsOff: true },
  "routes/workspaces.route.ts": { writes: 1, cutsOff: true },
  "services/leave-company.service.ts": { writes: 2, cutsOff: true },
  "services/company.service.ts": { writes: 2, reason: "softDeleteCompany returns the workspaces; its callers are checked below" },
  "services/invite.service.ts": { writes: 9, reason: "open invitations of people who have never signed in; an accepted one empties its list of projects" },
  "services/forget-member.ts": { writes: 1, reason: "its callers, workspace.service.ts and leave-company.service.ts, end the connections after the commit" },
  "services/member-profile.service.ts": { writes: 1, reason: "sends an invitation again" },
  "services/role.service.ts": { writes: 4, reason: "changes a role and the type with it; asks the live pages again by itself" },
  "services/personal-workspace.service.ts": { writes: 1, reason: "gives the owner of a new workspace their role" },
  "services/workspace-duplication/cloners/members.cloner.ts": { writes: 1, reason: "gives the owner of a copy their role" },
};

function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "scripts") continue;
    const full = path.join(dir, name);
    if (statSync(full).isDirectory()) sources(full, out);
    else if (name.endsWith(".ts")) out.push(full);
  }
  return out;
}

const files = new Map(
  sources(SRC).map((file) => [path.relative(SRC, file).split(path.sep).join("/"), readFileSync(file, "utf8")]),
);

describe("taking access away ends live connections (T058)", () => {
  it("every place that can take access away is known", () => {
    const problems: string[] = [];
    for (const [file, text] of files) {
      const writes = (text.match(MEMBERSHIP_WRITE) ?? []).length + (text.match(MARKED_DELETED) ?? []).length;
      const entry = KNOWN[file];
      if (writes !== (entry?.writes ?? 0)) problems.push(`${file}: ${writes} write(s), the list says ${entry?.writes ?? 0}`);
      if (entry && "cutsOff" in entry && !CUTS_OFF.test(text)) problems.push(`${file}: does not end live connections`);
    }
    expect(problems).toEqual([]);
  });

  it("whoever deletes a company ends the connections to its workspaces", () => {
    const callers = [...files].flatMap(([, text]) => text.match(/.*\bsoftDeleteCompany\((?!\n).*/g) ?? []);
    expect(callers.length).toBeGreaterThan(0);
    for (const line of callers) expect(line).toContain("void endWorkspaces(await softDeleteCompany(");
  });
});
