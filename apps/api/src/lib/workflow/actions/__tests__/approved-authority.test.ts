/**
 * Approved authority in the task action helpers (spec 080, T088, R6). A step an admin approved skips the
 * owner's scope check on the item task and on project creation; the membership checks and the workspace
 * boundary still hold. Runs against the test database.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { buildRunContext } from "../../context.js";
import { CANNOT_CHANGE_THIS_TASK, itemTaskFor } from "../task-common.js";
import { contextFor, seedWork, type Seeded } from "./action-fixtures.js";
import { eventFor } from "./create-actions-fixtures.js";

let world: TwoWorkspaceWorld;
let seed: Seeded;
/** A member of workspace B whose role sees every project and changes no task. */
let readerId: string;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  seed = await seedWork(world);
  const user = await prisma.user.create({
    data: { clerkId: `reader_${seed.ownerId}`, email: `reader-${seed.ownerId}@local`, name: "Reader" },
  });
  const role = await prisma.workspaceRole.create({
    data: { workspaceId: seed.workspaceId, name: "Reader", capabilities: { view_projects: "workspace", edit_tasks: "none" } },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: seed.workspaceId, userId: user.id, role: "MEMBER", roleId: role.id, isActive: true },
  });
  readerId = user.id;
});

const approval = { kind: "approved-workflow" as const, approvalId: "approval-1" };

describe("approved authority on the item task (T088)", () => {
  it("without an approval, an owner whose role changes no task is refused", async () => {
    const ctx = await contextFor(seed, {}, { ownerId: readerId });

    const found = await itemTaskFor(ctx);

    expect(found).toEqual({ ok: false, outcome: { status: "failed", plainReason: CANNOT_CHANGE_THIS_TASK } });
  });

  it("with an approval, the scope check is skipped and the item task is the one the event names", async () => {
    const ctx = await contextFor(seed, {}, { ownerId: readerId, approvedAuthority: approval });

    const found = await itemTaskFor(ctx);

    expect(found.ok).toBe(true);
    if (found.ok) expect(found.value.id).toBe(seed.taskId);
  });

  it("with an approval, a step with no item task still fails: there is no task to change", async () => {
    const base = await contextFor(seed, {}, { ownerId: readerId, approvedAuthority: approval, task: null });

    const found = await itemTaskFor(base);

    expect(found.ok).toBe(false);
  });

  it("the workspace boundary holds: an event naming another workspace's task gives the run no item task", async () => {
    const projectA = await prisma.project.create({
      data: { workspaceId: world.a.workspace.id, name: "Other project", slug: `other-${Math.random().toString(36).slice(2, 9)}` },
    });
    const taskA = await prisma.task.create({
      data: {
        projectId: projectA.id,
        workspaceId: world.a.workspace.id,
        title: "Other workspace task",
        status: "todo",
        priority: "MEDIUM",
        creatorId: world.a.owner.id,
      },
    });
    // The run context loads the event's item only inside the step's workspace (context.ts scopes by workspaceId).
    const context = await buildRunContext(prisma, {
      rule: { trigger: { type: "task.created", config: {} } },
      workflow: { name: "Boundary", workspaceId: seed.workspaceId },
      event: eventFor(seed.workspaceId, seed.ownerId, { kind: "task", id: taskA.id }),
    });

    expect(context.task).toBeUndefined();
  });
});
