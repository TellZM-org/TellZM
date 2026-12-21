/**
 * T112 / R23 — the digest job's `to` field (spec 078).
 *
 * sendProcessNotification enqueues the digest leg as a "digest-item" job on
 * the emails queue. The emails worker (email.worker.ts) reads ONLY `data.to`
 * to address the send — a digest job without `to` goes out with an undefined
 * recipient and fails (or worse). These cases pin the contract: every job
 * the notification service enqueues carries `to` set to the recipient's
 * email address. The queue is spied, so nothing touches Redis or the network.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { emailsQueue } from "../../../lib/queues.js";
import { sendProcessNotification } from "../notification.service.js";

const addSpy = vi.spyOn(emailsQueue, "add").mockResolvedValue({ id: "spied" } as never);

async function seedUserWithChannel(channel: string | null): Promise<{ userId: string; email: string }> {
  const email = `digest-${channel ?? "default"}-${Date.now()}@example.com`;
  const user = await prisma.user.create({
    data: { clerkId: `user_digest_${Date.now()}_${Math.random()}`, email, name: "Digest User" },
  });
  if (channel) {
    await prisma.userPreference.create({
      data: { userId: user.id, key: "form_process_notifications", value: { channel } },
    });
  }
  return { userId: user.id, email };
}

function payloadFor(userId: string) {
  return {
    userId,
    type: "process_notification",
    title: "Stage ready",
    body: "Please review the current stage",
    instanceId: "instance-1",
    instanceName: "Onboarding",
    statusPageUrl: "https://tellzm.com/ws/processes/instances/instance-1",
  };
}

describe("sendProcessNotification — email job addressing (T112)", () => {
  beforeEach(() => {
    addSpy.mockClear();
  });

  afterEach(() => {
    addSpy.mockClear();
  });

  it("digest channel — the digest-item job carries `to` with the recipient's email", async () => {
    const { userId, email } = await seedUserWithChannel("digest");
    await sendProcessNotification(prisma, payloadFor(userId));
    const digestCalls = addSpy.mock.calls.filter(([name]) => name === "digest-item");
    expect(digestCalls).toHaveLength(1);
    const data = digestCalls[0]![1] as Record<string, unknown>;
    expect(data["to"]).toBe(email);
    expect(data["email"]).toBe(email);
    expect(data["type"]).toBe("process_notification");
    // no direct email on the digest channel — the digest item is the email leg
    expect(addSpy.mock.calls.some(([name]) => name === "send-email")).toBe(false);
  });

  it("email_only channel — the send-email job carries `to` (control)", async () => {
    const { userId, email } = await seedUserWithChannel("email_only");
    await sendProcessNotification(prisma, payloadFor(userId));
    const sendCalls = addSpy.mock.calls.filter(([name]) => name === "send-email");
    expect(sendCalls).toHaveLength(1);
    expect((sendCalls[0]![1] as Record<string, unknown>)["to"]).toBe(email);
    expect(addSpy.mock.calls.some(([name]) => name === "digest-item")).toBe(false);
  });

  it("default channel (both) — the send-email job carries `to` (control)", async () => {
    const { userId, email } = await seedUserWithChannel(null);
    await sendProcessNotification(prisma, payloadFor(userId));
    const sendCalls = addSpy.mock.calls.filter(([name]) => name === "send-email");
    expect(sendCalls).toHaveLength(1);
    expect((sendCalls[0]![1] as Record<string, unknown>)["to"]).toBe(email);
  });
});
