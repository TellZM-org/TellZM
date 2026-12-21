import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import {
  seedTwoWorkspaces,
  teardownAuthzHarness,
  type TwoWorkspaceWorld,
} from "../../routes/__tests__/authz-harness.js";
import { dispatchNotification } from "../notification-dispatcher.service.js";
import { createComment, updateComment } from "../comment.service.js";
import { createTask } from "../task.service.js";

vi.mock("../notification-dispatcher.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../notification-dispatcher.service.js")>();
  return {
    ...actual,
    dispatchNotification: vi.fn(async () => ({
      channelsAttempted: [],
      channelsSent: [],
      channelsSkipped: [],
      channelsFailed: [],
    })),
  };
});

afterAll(async () => {
  await teardownAuthzHarness();
});

beforeEach(() => {
  vi.mocked(dispatchNotification).mockClear();
});

async function makeProject(world: TwoWorkspaceWorld): Promise<string> {
  const p = await prisma.project.create({
    data: {
      workspaceId: world.a.workspace.id,
      name: "Mentions",
      slug: `mentions-${Math.random().toString(36).slice(2, 7)}`,
    },
  });
  return p.id;
}

const mentioning = (...userIds: string[]) => ({
  type: "doc",
  content: [{ type: "paragraph", content: userIds.map((id) => ({ type: "mention", attrs: { kind: "user", id, label: "Name" } })) }],
});
const told = () => vi.mocked(dispatchNotification).mock.calls.map(([, notice]) => [notice.typeKey, notice.userId]);

describe("mentions in a task comment", () => {
  it("reach the member once, also one who follows the task; not the author and nobody from outside", async () => {
    const world = await seedTwoWorkspaces();
    const { owner, member } = world.a;
    const projectId = await makeProject(world);
    const taskId = (await createTask(prisma, owner.id, { projectId, title: "Discuss", status: "todo" })).data!.id;
    await prisma.taskWatcher.createMany({ data: [{ taskId, userId: member.id }], skipDuplicates: true });
    vi.mocked(dispatchNotification).mockClear();

    const added = await createComment(prisma, taskId, owner.id, mentioning(member.id, member.id, owner.id, world.b.owner.id));
    expect(told()).toEqual([["comment_mention", member.id]]);

    vi.mocked(dispatchNotification).mockClear();
    if (!("data" in added) || !added.data) throw new Error("no comment");
    await updateComment(prisma, added.data.id, owner.id, mentioning(member.id));
    expect(told()).toEqual([]);
  });

  it("added while editing reach the new person only", async () => {
    const world = await seedTwoWorkspaces();
    const { owner, member } = world.a;
    const projectId = await makeProject(world);
    const taskId = (await createTask(prisma, owner.id, { projectId, title: "Discuss", status: "todo" })).data!.id;
    const added = await createComment(prisma, taskId, owner.id, "without a name");
    if (!("data" in added) || !added.data) throw new Error("no comment");
    vi.mocked(dispatchNotification).mockClear();

    await updateComment(prisma, added.data.id, owner.id, mentioning(member.id));
    expect(told()).toEqual([["comment_mention", member.id]]);
  });
});
