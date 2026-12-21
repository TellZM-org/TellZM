/**
 * Review-round tests for the page-instantiate / page-schedule services
 * (spec 078 page-tools family, follow-ups found in review):
 *
 *   1. The idempotency key is GLOBALLY unique across TemplateInstance rows, so
 *      repeating a key first used in workspace A while instantiating into
 *      workspace B must NEVER return A's page — only a replay for the SAME
 *      target workspace gets the duplicate page back.
 *
 *   2. A scheduled run is triggered by the worker as a system actor, not by a
 *      caller: it must keep running when the schedule's creator is no longer
 *      an active member, while the interactive trigger route (no opts) is
 *      still refused for that same user.
 *
 * Seeding: the suite-wide beforeEach in src/__tests__/setup.ts truncates the
 * DB before every test, so — like the authz family tests — the world is
 * seeded per test via seedTwoWorkspaces.
 */
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { instantiateTemplate } from "../page-instantiate.service.js";
import { triggerSchedule } from "../page-schedule.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

function assertData<T>(r: { error: string; message: string } | { data: T }): T {
  if ("error" in r) throw new Error(`expected success, got ${r.error}: ${r.message}`);
  return r.data;
}

async function seedPublishedTemplate(
  workspaceId: string | null,
  authorId: string,
  name: string,
): Promise<string> {
  const template = await prisma.pageTemplate.create({
    data: { workspaceId, name, authorId, status: "published", currentVersion: 1, tags: [] },
  });
  await prisma.pageTemplateVersion.create({
    data: {
      templateId: template.id,
      version: 1,
      blocks: [
        { type: "paragraph", content: { text: `${name} body` } },
      ] as unknown as Prisma.InputJsonValue,
      variables: [] as unknown as Prisma.InputJsonValue,
      actions: [] as unknown as Prisma.InputJsonValue,
      conditions: [] as unknown as Prisma.InputJsonValue,
    },
  });
  return template.id;
}

describe("page-instantiate.service — idempotency key is bound to the target workspace", () => {
  let world: TwoWorkspaceWorld;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  it("a key first used in A never returns A's page to a member of B replaying it into B; same-workspace replay still works", async () => {
    const aTemplateId = await seedPublishedTemplate(
      world.a.workspace.id,
      world.a.owner.id,
      "A seeded template",
    );
    const globalTemplateId = await seedPublishedTemplate(null, world.a.owner.id, "Global seeded template");

    const key = `idem-${sfx()}`;
    const first = await instantiateTemplate(prisma, aTemplateId, world.a.owner.id, {
      variableValues: {},
      idempotencyKey: key,
      workspaceId: world.a.workspace.id,
    });
    const firstPage = assertData(first).page;
    expect(firstPage.id).toBeTruthy();

    // Attack: a member of B repeats the key against a GLOBAL template targeting
    // B — the only instance holding the key belongs to A's page.
    const bPagesBefore = await prisma.page.count({ where: { workspaceId: world.b.workspace.id } });
    const replay = await instantiateTemplate(prisma, globalTemplateId, world.b.owner.id, {
      variableValues: {},
      idempotencyKey: key,
      workspaceId: world.b.workspace.id,
    });
    expect("error" in replay).toBe(true);
    const body = JSON.stringify(replay);
    expect(body).not.toContain(firstPage.id);
    expect(body).not.toContain(firstPage.title);
    expect(await prisma.page.count({ where: { workspaceId: world.b.workspace.id } })).toBe(bPagesBefore);

    // Control: the SAME caller replaying on the SAME template gets the page back.
    const repeat = await instantiateTemplate(prisma, aTemplateId, world.a.owner.id, {
      variableValues: {},
      idempotencyKey: key,
      workspaceId: world.a.workspace.id,
    });
    expect(assertData(repeat).page.id).toBe(firstPage.id);
  });
});

describe("page-schedule.service — system-triggered runs do not depend on the creator's membership", () => {
  let world: TwoWorkspaceWorld;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
  });

  it("a deactivated creator's schedule still runs with { system: true }; the interactive trigger is refused", async () => {
    const aWsId = world.a.workspace.id;
    const aTemplateId = await seedPublishedTemplate(aWsId, world.a.owner.id, "Schedule template");
    const creatorId = world.a.member.id;

    const schedule = await prisma.pageSchedule.create({
      data: {
        workspaceId: aWsId,
        templateId: aTemplateId,
        name: "deactivated-creator schedule",
        cronExpression: "0 9 * * 1",
        timezone: "UTC",
        variableExpressions: {},
        createdById: creatorId,
      },
    });
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: aWsId, userId: creatorId } },
      data: { isActive: false },
    });

    const pagesBefore = await prisma.page.count({ where: { workspaceId: aWsId } });

    // Interactive trigger (the route's call shape): the deactivated creator is
    // refused and nothing is created.
    const refused = await triggerSchedule(prisma, schedule.id, creatorId);
    expect("error" in refused).toBe(true);
    expect(await prisma.page.count({ where: { workspaceId: aWsId } })).toBe(pagesBefore);

    // System trigger (the worker's call shape): runs, page lands in A.
    const system = await triggerSchedule(prisma, schedule.id, creatorId, { system: true });
    expect("error" in system).toBe(false);
    expect(await prisma.page.count({ where: { workspaceId: aWsId } })).toBe(pagesBefore + 1);
  });
});
