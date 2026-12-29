/**
 * Addresses of people leave the API only through lists of people, cut for the reader (spec 088). Beside a thing stands
 * PERSON from lib/person-select.ts. This test finds every `email: true` of a query in the services and routes: a new one
 * fails here until it uses PERSON, asks visible-people.service.ts, or is named with a reason.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

const SRC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

const ASKS = "cut for the reader by visible-people.service.ts";
const PLACES: Record<string, string> = {
  "services/option-source.service.ts": ASKS,
  "services/role.service.ts": ASKS,
  "services/form.service.ts": ASKS,
  "services/workspace.service.ts": ASKS,
  "services/permission.service.ts": ASKS,
  "services/deleted-items.service.ts": ASKS,
  "services/team.service.ts": ASKS,
  "services/team-dashboard.service.ts": ASKS,
  "services/project.service.ts": ASKS,
  "services/project-access/people.ts": ASKS,
  "services/space/space-role.service.ts": ASKS,
  "services/apps/permission-override.service.ts": ASKS,
  "services/page/page-form.service.ts": ASKS,
  "services/calendar/sub-calendar-access.service.ts": ASKS,
  "services/mcp/tools/form.tools.ts": ASKS,
  "services/mcp/tools/workspace.tools.ts": ASKS,
  "routes/spaces.route.ts": ASKS,
  "services/company-member.service.ts": ASKS,
  "services/leave-company.service.ts": "a name for the person whom an owner or admin of the company removes",
  "services/company-defaults.service.ts": "a name for the person's own company",
  "services/member-profile.service.ts": "sends an invitation",
  "services/invite.service.ts": "invitations: the person invited, and who may invite",
  "services/notification-dispatcher.service.ts": "sends the mail",
  "services/form-process/notification.service.ts": "sends the mail",
  "services/auth/totp.service.ts": "the person's own account",
  "services/auth/admin-auth.service.ts": "the person's own account",
  "services/auth/password-change.service.ts": "the person's own account",
  "services/auth/sign-in.service.ts": "the person's own account",
  "services/mcp/mcp-server.ts": "the person's own account",
  "services/page/page-embed.service.ts": "the person's own address, for blocks that fill it in",
  "services/project-access-lists.service.ts": "a list for whoever runs the server",
  "services/mcp/stats.service.ts": "administration of the server",
  "services/admin/reassignment-candidates.service.ts": "administration of the server",
  "services/admin/user-archival.service.ts": "administration of the server",
  "routes/admin.route.ts": "administration of the server",
};

/** They write the name of the person who invites into a mail. */
const SENDERS_OF_MAIL = ["routes/companies.route.ts", "routes/workspaces.route.ts"];

function sources(dir: string): string[] {
  return readdirSync(path.join(SRC, dir), { withFileTypes: true }).flatMap((entry) => {
    const name = `${dir}/${entry.name}`;
    if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sources(name);
    return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [name] : [];
  });
}
const files = ["services", "routes"].flatMap(sources).map((name) => ({ name, text: readFileSync(path.join(SRC, name), "utf8") }));

it("every query for an address has a reason", () => {
  const found = files.filter(({ text }) => /\bemail: true\b/.test(text));
  expect(found.map(({ name }) => name).filter((name) => PLACES[name] === undefined)).toEqual([]);
  for (const [name, reason] of Object.entries(PLACES)) {
    const file = files.find((one) => one.name === name);
    expect(found, `${name} asks for no address any more: remove the line`).toContain(file);
    if (reason === ASKS) expect(file?.text, name).toMatch(/withoutAddress\(/);
  }
});

it("no address stands in for a missing name, but in lists of people and in mail", () => {
  const instead = files.filter(({ text }) => /\.name\s*(?:\?\?|\|\|)\s*[\w.?!]*email\b/.test(text)).map(({ name }) => name);
  expect(instead.filter((name) => PLACES[name] === undefined && !SENDERS_OF_MAIL.includes(name))).toEqual([]);
});
