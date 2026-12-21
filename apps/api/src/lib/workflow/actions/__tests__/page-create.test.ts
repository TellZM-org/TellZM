/**
 * page.create (spec 080, T086): creates the page as the owner through createPage, refuses a parent page of
 * another workspace, fails a template page with a plain reason, and writes nothing on a dry run. Runs against
 * the test database.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { pageCreate } from "../page-create.js";
import { contextIn, eventFor, seedRunIn, type RunIn } from "./create-actions-fixtures.js";

let world: TwoWorkspaceWorld;
let run: RunIn;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  run = await seedRunIn(world.b.workspace.id, world.b.owner.id);
});

function ctxForB(config: unknown) {
  return contextIn(run, world.b.workspace.id, world.b.owner.id, config, {
    event: eventFor(world.b.workspace.id, world.b.owner.id, { kind: "none", id: null }),
  });
}

async function pageCountInB(): Promise<number> {
  return prisma.page.count({ where: { workspaceId: world.b.workspace.id } });
}

describe("page.create", () => {
  it("creates the page in the workspace, owned by the workflow's owner", async () => {
    const result = await pageCreate.run(ctxForB({ title: "Notes on launch" }));

    expect(result.status).toBe("succeeded");
    const pageId = String(result.status === "succeeded" ? result.outputs?.["pageId"] : "");
    const page = await prisma.page.findUniqueOrThrow({ where: { id: pageId } });
    expect(page).toMatchObject({ workspaceId: world.b.workspace.id, ownerId: world.b.owner.id, title: "Notes on launch" });
  });

  it("refuses a parent page of another workspace, and creates no page", async () => {
    const parentInA = await prisma.page.create({
      data: { workspaceId: world.a.workspace.id, ownerId: world.a.owner.id, title: "A's page" },
    });
    const before = await pageCountInB();

    const result = await pageCreate.run(ctxForB({ title: "Planted", parentPageId: parentInA.id }));

    expect(result).toMatchObject({ status: "failed", plainReason: "The parent page is not in this workspace" });
    expect(await pageCountInB()).toBe(before);
  });

  it("a page made from a page template fails with a plain reason, and creates no page", async () => {
    const before = await pageCountInB();

    const result = await pageCreate.run(ctxForB({ title: "From template", templateId: "tpl-any" }));

    expect(result).toMatchObject({ status: "failed" });
    expect(await pageCountInB()).toBe(before);
  });

  it("a dry run names the page it would create and writes nothing", async () => {
    const before = await pageCountInB();

    const result = await pageCreate.plan(ctxForB({ title: "Notes on launch" }));

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true, title: "Notes on launch" } });
    expect(await pageCountInB()).toBe(before);
  });
});
