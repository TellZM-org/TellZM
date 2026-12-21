import { afterAll, describe, expect, it } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, teardownAuthzHarness } from "../../../../routes/__tests__/authz-harness.js";
import { taskAddWatcher } from "../task-add-watcher.js";
import { addMember, contextFor, seedWork, type Seeded } from "./action-fixtures.js";

// T120 / round 37a: the task.add_watcher module. The owner of workspace B watches the seeded task (created by
// the owner). A named person who is not an active member is skipped with a note (run succeeds); a person from
// another workspace is a boundary refusal at authority.

afterAll(async () => {
  await teardownAuthzHarness();
});

async function watcherRows(taskId: string): Promise<string[]> {
  const rows = await prisma.taskWatcher.findMany({ where: { taskId }, select: { userId: true } });
  return rows.map((row) => row.userId).sort();
}

/** A workspace member who has been deactivated: a person the workspace no longer counts as a member. */
async function deactivatedMember(workspaceId: string): Promise<string> {
  const userId = await addMember(workspaceId);
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId, userId } },
    data: { isActive: false },
  });
  return userId;
}

describe("task.add_watcher (spec 080 T120, round 37a)", () => {
  it("adds a named member as a watcher", async () => {
    const world = await seedTwoWorkspaces();
    const seed: Seeded = await seedWork(world);
    const memberId = await addMember(seed.workspaceId);

    const outcome = await taskAddWatcher.run(
      await contextFor(seed, { users: [{ kind: "user", userId: memberId }] }),
    );

    expect(outcome.status).toBe("succeeded");
    expect(await watcherRows(seed.taskId)).toEqual([memberId]);
  });

  it("is idempotent: a person already watching the task is a success and no second row appears", async () => {
    const world = await seedTwoWorkspaces();
    const seed = await seedWork(world);
    const memberId = await addMember(seed.workspaceId);
    const config = { users: [{ kind: "user", userId: memberId }] };

    const first = await taskAddWatcher.run(await contextFor(seed, config));
    const second = await taskAddWatcher.run(await contextFor(seed, config));

    expect(first.status).toBe("succeeded");
    expect(second.status).toBe("succeeded");
    expect(await watcherRows(seed.taskId)).toEqual([memberId]);
  });

  it("names the creator (the owner, who made the task) without a named user", async () => {
    const world = await seedTwoWorkspaces();
    const seed = await seedWork(world);

    const outcome = await taskAddWatcher.run(await contextFor(seed, { users: [{ kind: "creator" }] }));

    expect(outcome.status).toBe("succeeded");
    expect(await watcherRows(seed.taskId)).toEqual([seed.ownerId]);
  });

  it("skips a named person who is not an active member, with a note, and still adds the rest", async () => {
    const world = await seedTwoWorkspaces();
    const seed = await seedWork(world);
    const activeId = await addMember(seed.workspaceId);
    const inactiveId = await deactivatedMember(seed.workspaceId);

    const outcome = await taskAddWatcher.run(
      await contextFor(seed, { users: [{ kind: "user", userId: activeId }, { kind: "user", userId: inactiveId }] }),
    );

    expect(outcome.status).toBe("succeeded");
    expect(await watcherRows(seed.taskId)).toEqual([activeId]);
    expect(outcome.details).toEqual(
      expect.objectContaining({
        notes: [expect.stringMatching(/ is not a member of this workspace, so they were not added$/)],
      }),
    );
  });

  it("succeeds and adds nobody when every person named is skipped", async () => {
    const world = await seedTwoWorkspaces();
    const seed = await seedWork(world);
    const inactiveId = await deactivatedMember(seed.workspaceId);

    const outcome = await taskAddWatcher.run(
      await contextFor(seed, { users: [{ kind: "user", userId: inactiveId }] }),
    );

    expect(outcome.status).toBe("succeeded");
    expect(outcome.outputs).toEqual(expect.objectContaining({ watcherIds: [] }));
    expect(await watcherRows(seed.taskId)).toEqual([]);
  });

  it("plans a dry run with the same checks and writes nothing", async () => {
    const world = await seedTwoWorkspaces();
    const seed = await seedWork(world);
    const memberId = await addMember(seed.workspaceId);

    const outcome = await taskAddWatcher.plan(
      await contextFor(seed, { users: [{ kind: "user", userId: memberId }] }),
    );

    expect(outcome.status).toBe("succeeded");
    expect(outcome.details).toEqual(expect.objectContaining({ dryRun: true, watcherIds: [memberId] }));
    expect(await watcherRows(seed.taskId)).toEqual([]);
  });

  it("refuses a step with no recipients at all (the settings do not parse)", async () => {
    const world = await seedTwoWorkspaces();
    const seed = await seedWork(world);

    const outcome = await taskAddWatcher.run(await contextFor(seed, { users: [] }));

    expect(outcome.status).toBe("failed");
  });

  it("gives the owner's authority when the owner holds edit_tasks and every person named belongs to the workspace", async () => {
    const world = await seedTwoWorkspaces();
    const seed = await seedWork(world);
    const memberId = await addMember(seed.workspaceId);

    const authority = await taskAddWatcher.authority(
      { prisma, ownerId: seed.ownerId, workspaceId: seed.workspaceId },
      { users: [{ kind: "user", userId: memberId }] },
    );

    expect(authority).toEqual({ allowed: true });
  });

  it("refuses at authority (a boundary) a person from another workspace", async () => {
    const world = await seedTwoWorkspaces();
    const seed = await seedWork(world);

    const authority = await taskAddWatcher.authority(
      { prisma, ownerId: seed.ownerId, workspaceId: seed.workspaceId },
      { users: [{ kind: "user", userId: world.a.member.id }] },
    );

    expect(authority).toEqual(expect.objectContaining({ allowed: false, kind: "boundary" }));
  });
});
