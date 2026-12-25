/**
 * Spec 086 (T058, FR-009): everything that changes who sees which project tells the open screens, after the commit, with
 * `projectAccessChanged`. Every file that writes a membership, a team, a role or a grant stands here with the number of
 * places and what makes the live rooms follow. A write without a call is noticed by the check of all connections, but
 * only within a minute.
 */
import { describe, expect, it } from "vitest";
import { countInSources, differences } from "./scan.js";

const CALLS = "calls it";
const NEW = "a new workspace or company, where nobody is connected";
const SCRIPT = "a command on the server, not in the running program";

const WRITERS: Record<string, readonly [sites: number, how: string]> = {
  "cloud/demo/services/demo-session.service.ts": [1, NEW],
  "ee/companies/company-access-grant.service.ts": [3, CALLS],
  "ee/companies/workspace-move.service.ts": [1, CALLS],
  "scripts/close-guest-views.ts": [1, SCRIPT],
  "scripts/date-legacy-invites.ts": [2, SCRIPT],
  "scripts/raise-member-step-scope.ts": [1, SCRIPT],
  "scripts/seed-authz-pair.ts": [4, SCRIPT],
  "scripts/verify-mcp-isolation.ts": [3, SCRIPT],
  "services/account/account-closure.service.ts": [4, "calls it, and ends the connections of the person"],
  "services/admin/user-archival.categories.ts": [2, "user-archival.service.ts calls it"],
  "services/admin/user-archival.service.ts": [4, "calls it for an archived person; somebody restored has no connection yet"],
  "services/auth/owner-recover.service.ts": [1, SCRIPT],
  "services/company-defaults.service.ts": [1, "a role of a company, which decides nothing about projects"],
  "services/company-insert.service.ts": [1, NEW],
  "services/company-member.service.ts": [5, "calls it when somebody leaves; who joins has no connection yet"],
  "services/form-process/stage-holders.ts": [1, CALLS],
  "services/invite.service.ts": [28, "calls it when an invitation is accepted; an open one gives no access"],
  "services/member-profile.service.ts": [1, "the date of an invitation"],
  "services/page/page-template-action.service.ts": [1, "a new member, who has no connection yet; needs the right to invite or manage members"],
  "services/permission.service.ts": [3, "through changeAccess"],
  "services/personal-workspace.service.ts": [2, NEW],
  "services/project-member.service.ts": [3, CALLS],
  "services/project-owner-backfill.service.ts": [1, "before the program serves anybody"],
  "services/role.service.ts": [10, "calls it, or through changeAccess"],
  "services/team.service.ts": [5, "calls it, or through changeAccess; a new team is empty, its name and lead decide nothing"],
  "services/workspace-duplication/cloners/members.cloner.ts": [4, NEW],
  "services/workspace-duplication/cloners/roles.cloner.ts": [1, NEW],
  "services/workspace-duplication/cloners/teams.cloner.ts": [2, NEW],
  "services/workspace.service.ts": [15, "calls it, or through changeAccess; a new workspace or invitation has nobody connected"],
  "workers/invite-expiry.worker.ts": [2, "open invitations, which give no access"],
  "workers/soft-delete-purge.worker.ts": [1, "of a workspace deleted long ago"],
};

/** A new project is open to its owner and to the teammates of the owner. */
const NEW_PROJECTS: Record<string, readonly [sites: number, how: string]> = {
  "cloud/demo/services/seed-workspace.ts": [1, NEW],
  "lib/workflow/action-executor.ts": [1, "publishProjectsCreated"],
  "services/apps/template.service.ts": [1, "publishProjectsCreated"],
  "services/form-process/on-complete-actions.ts": [1, "publishProjectsCreated"],
  "services/page/page-template-action.service.ts": [1, "page-instantiate.service.ts publishes after its commit"],
  "services/process/template.service.ts": [1, "publishProjectsCreated"],
  "services/project.service.ts": [2, "publishProjectsCreated"],
  "services/template-instantiation.service.ts": [1, "publishProjectsCreated"],
  "services/workspace-duplication/cloners/projects.cloner.ts": [1, NEW],
};

const MODELS = "workspaceMember|teamMember|projectMember|permission|workspaceRole|workspaceRoleMember|team|companyMember|companyAccessGrant";

describe("open screens follow a change of access", () => {
  it("each file that writes memberships, teams, roles or grants is known", () => {
    const found = countInSources(new RegExp(`\\.(?:${MODELS})\\s*\\.(?:create|update|upsert|delete)\\w*\\(`, "g"));
    expect(differences(found, WRITERS)).toEqual([]);
  });

  it("each file that makes a project is known", () => {
    const found = countInSources(/\bcreateProjectWithOwner\(/g, (file) => file === "services/project-create.ts");
    expect(differences(found, NEW_PROJECTS)).toEqual([]);
  });
});
