/**
 * Effects happen once, even when a step is retried (spec 080, SC-008, fix round 26a).
 *
 * - A failure to write the effect row after the item exists is reported and the step still succeeds: a
 *   temporary error there would retry the job and repeat the effect.
 * - A step that sends one message per recipient records each recipient, so a retry after a temporary error
 *   mid-loop sends to the recipients not yet recorded, and nobody twice.
 *
 * Runs against the test database. The queues, the demo check and the notification dispatcher are replaced by
 * spies; the dispatcher spy fails once on a chosen recipient.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { pageCreate } from "../page-create.js";
import { notificationSend } from "../notification-send.js";
import { emailSend } from "../email-send.js";
import { contextFor, addMember, seedWork, sfx, type Seeded } from "./action-fixtures.js";

const spies = vi.hoisted(() => ({
  emails: { add: vi.fn() },
  webhooks: { add: vi.fn() },
  rules: { addBulk: vi.fn() },
  report: vi.fn(),
  /** The recipient whose dispatch fails once, with a dropped connection. */
  failNotifyOnce: null as string | null,
  /** The recipient whose email queueing fails once. */
  failEmailOnce: null as string | null,
  demo: { sandbox: false, user: false },
}));

vi.mock("../../../queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../queues.js")>()),
  emailsQueue: spies.emails,
  webhooksQueue: spies.webhooks,
  workflowRulesQueue: spies.rules,
}));

vi.mock("../../../instrument.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../instrument.js")>()),
  reportError: spies.report,
}));

vi.mock("../../../../edition/demo.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../edition/demo.js")>()),
  isDemoWorkspace: async () => spies.demo.sandbox,
  isDemoUser: async () => spies.demo.user,
}));

vi.mock("../../../../services/notification-dispatcher.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../services/notification-dispatcher.service.js")>();
  return {
    ...actual,
    dispatchNotification: async (...args: Parameters<typeof actual.dispatchNotification>) => {
      const input = args[1];
      if (spies.failNotifyOnce !== null && input.userId === spies.failNotifyOnce) {
        spies.failNotifyOnce = null;
        throw Object.assign(new Error("connection lost"), { code: "P1017" });
      }
      return actual.dispatchNotification(...args);
    },
  };
});

/**
 * The database client, except that writing a step effect fails with a lost connection (P1017). Each
 * delegate is bound to its client, so the calls behave as they do on the real client.
 */
function withLostEffectWrites(): PrismaClient {
  const effects = new Proxy(prisma.workflowStepEffect, {
    get(target, property) {
      if (property === "upsert" || property === "create") {
        return async () => {
          throw Object.assign(new Error("connection lost"), { code: "P1017" });
        };
      }
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  return new Proxy(prisma, {
    get(target, property) {
      if (property === "workflowStepEffect") return effects;
      const value: unknown = Reflect.get(target, property, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
}

let world: TwoWorkspaceWorld;
let seed: Seeded;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  seed = await seedWork(world);
  spies.emails.add.mockReset();
  spies.webhooks.add.mockReset();
  spies.rules.addBulk.mockReset();
  spies.report.mockReset();
  spies.failNotifyOnce = null;
  spies.failEmailOnce = null;
  spies.demo.sandbox = false;
  spies.demo.user = false;
  await prisma.communicationChannel.upsert({
    where: { key: "in_app" },
    update: { isEnabled: true },
    create: { key: "in_app", name: "In-app", isEnabled: true },
  });
});

describe("a failure after the effect does not retry it (SC-008)", () => {
  it("a page created, then a lost effect write: the step succeeds, one page exists, and the failure is reported", async () => {
    const title = `Once ${sfx()}`;
    const ctx = await contextFor(seed, { title });
    const result = await pageCreate.run({ ...ctx, prisma: withLostEffectWrites() });

    expect(result).toMatchObject({ status: "succeeded" });
    expect(await prisma.page.count({ where: { workspaceId: seed.workspaceId, title } })).toBe(1);
    expect(spies.report).toHaveBeenCalledTimes(1);
    expect(await prisma.workflowStepEffect.count({ where: { runId: seed.runId } })).toBe(0);
  });
});

describe("notification.send records each recipient", () => {
  it("a temporary error after recipient 2 notifies recipient 1 once, and the retry notifies 2 and 3 once each", async () => {
    const second = await addMember(seed.workspaceId);
    const third = await addMember(seed.workspaceId);
    const recipients = [
      { kind: "user", userId: seed.ownerId },
      { kind: "user", userId: second },
      { kind: "user", userId: third },
    ];
    spies.failNotifyOnce = second;

    // The first attempt: the owner is notified, the second recipient's dispatch fails with a lost connection.
    await expect(notificationSend.run(await contextFor(seed, { recipients, title: "Retry me" }))).rejects.toThrow(
      "connection lost",
    );
    // The retry: only the recipients not yet recorded are notified.
    const retry = await notificationSend.run(await contextFor(seed, { recipients, title: "Retry me" }));

    expect(retry).toMatchObject({ status: "succeeded", details: { notified: [second, third] } });
    for (const userId of [seed.ownerId, second, third]) {
      expect(await prisma.notification.count({ where: { userId, type: "workflow.message" } }), `notices to ${userId}`).toBe(1);
    }
  });
});

describe("email.send records each recipient", () => {
  it("a temporary error after recipient 1 queues recipient 1 once, and the retry queues recipient 2 once", async () => {
    const second = await addMember(seed.workspaceId);
    const recipients = [
      { kind: "user", userId: seed.ownerId },
      { kind: "user", userId: second },
    ];
    spies.emails.add.mockImplementation(async (_name: string, data: { userId: string }) => {
      if (data.userId === second && spies.failEmailOnce === second) {
        spies.failEmailOnce = null;
        throw Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
      }
      return { id: `job-${data.userId}` };
    });
    spies.failEmailOnce = second;
    const config = { recipients, subject: "Once", body: "Sent once." };

    await expect(emailSend.run(await contextFor(seed, config))).rejects.toThrow("socket hang up");
    const retry = await emailSend.run(await contextFor(seed, config));

    expect(retry).toMatchObject({ status: "succeeded", details: { queued: [second] } });
    const queuedTo = spies.emails.add.mock.calls
      .map((call) => (call[1] as { userId: string }).userId);
    // The owner once (first attempt), the second recipient's failed call, then its one successful queueing.
    expect(queuedTo.filter((userId) => userId === seed.ownerId)).toHaveLength(1);
    expect(queuedTo.filter((userId) => userId === second)).toHaveLength(2);
    expect(await prisma.workflowStepEffect.count({ where: { runId: seed.runId } })).toBe(2);
  });
});
