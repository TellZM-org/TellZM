import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { dispatchNotification, listChannels, updateChannel } from "../notification-dispatcher.service.js";
import { seedTwoWorkspaces, teardownAuthzHarness } from "../../routes/__tests__/authz-harness.js";

afterAll(async () => {
  await teardownAuthzHarness();
});

beforeEach(async () => {
  await prisma.communicationChannel.deleteMany({});
});

describe("notification dispatcher default channels (081 T086)", () => {
  it("listChannels returns every catalogue key with in_app and email enabled when no rows exist", async () => {
    const rows = await listChannels(prisma);
    expect(rows.map((r) => r.key).sort()).toEqual(
      ["email", "in_app", "push", "slack", "sms", "webhook", "whatsapp"].sort(),
    );
    const byKey = new Map(rows.map((r) => [r.key, r.isEnabled]));
    expect(byKey.get("in_app")).toBe(true);
    expect(byKey.get("email")).toBe(true);
    expect(byKey.get("slack")).toBe(false);
  });

  it("dispatchNotification delivers in_app without CommunicationChannel rows", async () => {
    const world = await seedTwoWorkspaces();
    const result = await dispatchNotification(prisma, {
      typeKey: "task_assigned",
      userId: world.a.member.id,
      workspaceId: world.a.workspace.id,
      about: { workspaceId: world.a.workspace.id },
      title: "Test",
      body: "Body",
      data: { taskId: "t1" },
    });
    expect(result.channelsSent).toContain("in_app");
    const row = await prisma.notification.findFirst({
      where: { userId: world.a.member.id, type: "task_assigned" },
    });
    expect(row).not.toBeNull();
  });

  it("updateChannel creates a row on first toggle", async () => {
    const saved = await updateChannel(prisma, "slack", { isEnabled: true });
    expect(saved.key).toBe("slack");
    expect(saved.isEnabled).toBe(true);
    expect(await prisma.communicationChannel.count({ where: { key: "slack" } })).toBe(1);
  });
});