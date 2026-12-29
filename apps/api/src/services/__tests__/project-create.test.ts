/** Spec 086 (T007): whoever makes a project owns it, and projects are created in one place. */
import { describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { grantCapability, seedTwoWorkspaces } from "../../routes/__tests__/authz-harness.js";
import { executeTemplateActions } from "../page/page-template-action.service.js";
import { countInSources, differences } from "../project-access/__tests__/scan.js";
import { createProjectWithOwner } from "../project-create.js";

const SCRIPT = "a development script with its own test data";
/** Files that may create a project row, with the number of places. */
const ALLOWED: Record<string, readonly [sites: number, how: string]> = {
  "services/project-create.ts": [1, "the one place"],
  "scripts/seed-authz-pair.ts": [1, SCRIPT],
  "scripts/verify-mcp-isolation.ts": [2, SCRIPT],
};

describe("creating a project", () => {
  it("makes the person its owner", async () => {
    const { a } = await seedTwoWorkspaces();
    const project = await createProjectWithOwner(prisma, a.member.id, { workspaceId: a.workspace.id, name: "Garden", slug: "garden" });

    expect(project._count).toEqual({ sections: 0, tasks: 0 });
    const members = await prisma.projectMember.findMany({ where: { projectId: project.id }, select: { userId: true, role: true } });
    expect(members).toEqual([{ userId: a.member.id, role: "OWNER" }]);
  });

  it("happens in one place", () => {
    const found = countInSources(/\.project\s*\.\s*(?:create|createMany|createManyAndReturn|upsert)\s*\(|INSERT\s+INTO\s+"Project"/g);
    expect(differences(found, ALLOWED)).toEqual([]);
  });

  it("works for a page template that makes a project", async () => {
    const { a } = await seedTwoWorkspaces();
    await grantCapability(a.workspace.id, a.member.id, "create_projects");
    const actions = [{ type: "create_project", order: 0, config: { name: "Launch", sections: ["Now"], tasks: [{ title: "Call", section: "Now" }] } }];
    const results = await executeTemplateActions(prisma, actions, {}, a.member.id, a.workspace.id);

    expect(results).toMatchObject([{ type: "create_project", status: "ok" }]);
    const project = await prisma.project.findFirst({
      where: { workspaceId: a.workspace.id, name: "Launch" },
      select: { members: { select: { userId: true, role: true } }, tasks: { select: { title: true } } },
    });
    expect(project).toEqual({ members: [{ userId: a.member.id, role: "OWNER" }], tasks: [{ title: "Call" }] });
  });
});
