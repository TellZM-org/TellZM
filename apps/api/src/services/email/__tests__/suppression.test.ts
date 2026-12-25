/**
 * Email opt-out and suppression (spec 078 phase 9, T152/T154/T155, R39).
 *
 * Cases:
 *   - an opted-out category sends no email but still creates the in-app
 *     notification (dispatcher level);
 *   - billing and security categories ignore opt-out — on the dispatcher,
 *     at send time in the worker, and on the reading side even when a
 *     corrupt/legacy preference row carries them;
 *   - a suppressed address gets no non-essential mail — a hard bounce blocks
 *     even essential mail (it cannot arrive); a complaint blocks only
 *     non-essential mail;
 *   - a soft/transient bounce suppresses nothing;
 *   - demo addresses get no mail;
 *   - the unsubscribe token verifies, is idempotent, is user-bound, refuses
 *     tampering and truncation, and the routes never reveal whether a user
 *     or address exists;
 *   - the provider webhook refuses a missing, wrong or stale signature and
 *     writes nothing; a bounce for `User@Example.com` suppresses
 *     `user@example.com`;
 *   - non-essential mail carries the unsubscribe link and the
 *     List-Unsubscribe headers; billing and invite mail do not.
 *
 * The queue is spied (never a real enqueue) and the Resend transport is
 * mocked — the cases measure what WOULD be sent.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { HAS_CLOUD_TREE } from "../../../__tests__/edition-presence.js";
import Fastify from "fastify";
import rateLimit from "@fastify/rate-limit";
import { Webhook } from "svix";
import { createHmac } from "node:crypto";

process.env["ENCRYPTION_KEY"] ??=
  "b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9";
process.env["RESEND_API_KEY"] ??= "re_test_suppression_mock";
process.env["EMAIL_WEBHOOK_SECRET"] ??=
  `whsec_${Buffer.from("test-email-webhook-secret").toString("base64")}`;
process.env["APP_URL"] ??= "https://app.test";
process.env["FILE_PUBLIC_BASE_URL"] ??= "https://api.test";

// ─── Mock the Resend transport before the worker module is imported ──
const resendSendMock = vi.hoisted(() => vi.fn());
vi.mock("resend", () => ({
  Resend: class {
    emails = { send: resendSendMock };
  },
}));

import { prisma, resetDb } from "../../../__tests__/setup.js";
import { emailsQueue } from "../../../lib/queues.js";
import { dispatchNotification } from "../../notification-dispatcher.service.js";
import { processEmailJob } from "../../../workers/email.worker.js";
import {
  unsubscribeTokenFor,
  verifyUnsubscribeToken,
  shouldSendEmail,
  readOptOutCategories,
} from "../suppression.service.js";
import userPreferencesRoute from "../../../routes/user-preferences.route.js";
import emailWebhookRoute from "../../../routes/email-webhook.route.js";

const queueAddSpy = vi.spyOn(emailsQueue, "add").mockResolvedValue({ id: "spied" } as never);

let seq = 0;
function uniqueEmail(label: string): string {
  seq += 1;
  return `${label}-${Date.now()}-${seq}@example.com`;
}

async function seedUser(opts?: { email?: string; demo?: boolean }) {
  const email = opts?.email ?? uniqueEmail("sup");
  return prisma.user.create({
    data: {
      clerkId: `user_sup_${Date.now()}_${seq}`,
      email,
      name: "Suppression Test",
      ...(opts?.demo ? { isDemoUser: true } : {}),
    },
  });
}

async function seedChannels() {
  // upsert: the channel table is NOT truncated between tests (key is unique).
  for (const key of ["in_app", "email"] as const) {
    await prisma.communicationChannel.upsert({
      where: { key },
      create: { key, name: key === "email" ? "Email" : "In-app", isEnabled: true },
      update: { isEnabled: true },
    });
  }
}

async function setOptOut(userId: string, categories: string[]) {
  await prisma.userPreference.upsert({
    where: { userId_key: { userId, key: "email.optOut" } },
    create: { userId, key: "email.optOut", value: categories },
    update: { value: categories },
  });
}

async function suppress(email: string, reason: "BOUNCE" | "COMPLAINT" | "MANUAL") {
  await prisma.emailSuppression.create({ data: { email: email.toLowerCase(), reason } });
}

beforeEach(async () => {
  await resetDb();
  queueAddSpy.mockClear();
  resendSendMock.mockReset().mockResolvedValue({ data: { id: "re_mock_1" }, error: null });
  await seedChannels();
});

// ─── 1. The signed unsubscribe token ────────────────────────────

describe("unsubscribe token", () => {
  it("verifies a minted token back to its user and category", () => {
    const token = unsubscribeTokenFor("user_1", "work")!;
    const parsed = verifyUnsubscribeToken(token);
    expect(parsed).toEqual({ userId: "user_1", category: "work" });
  });

  it("refuses a tampered token", () => {
    const token = unsubscribeTokenFor("user_1", "work")!;
    const flipped = token.slice(0, -3) + (token.endsWith("aaa") ? "bbb" : "aaa");
    expect(verifyUnsubscribeToken(flipped)).toBeNull();
  });

  it("refuses a truncated token", () => {
    const token = unsubscribeTokenFor("user_1", "work")!;
    expect(verifyUnsubscribeToken(token.slice(0, Math.floor(token.length / 2)))).toBeNull();
    expect(verifyUnsubscribeToken("not-a-token")).toBeNull();
  });

  it("refuses a token minted for another purpose's key (cross-domain)", () => {
    // A token from a DIFFERENT derivation label must not verify.
    const raw = Buffer.from(process.env["ENCRYPTION_KEY"]!, "hex");
    const forged = createHmac("sha256", raw).update("internal-token-v1").digest();
    const payload = Buffer.from(JSON.stringify({ userId: "user_1", category: "work" }), "utf8").toString("base64url");
    const sig = createHmac("sha256", forged).update(payload).digest("hex");
    expect(verifyUnsubscribeToken(`${payload}.${sig}`)).toBeNull();
  });
});

// ─── 2. shouldSendEmail — the single decision both callers use ──

describe("shouldSendEmail", () => {
  it("allows essential categories even when the preference row carries them (reading side defence)", async () => {
    const user = await seedUser();
    // A corrupt/legacy row that opted the user out of billing: the reading
    // side must ignore essential categories whatever a row says.
    await setOptOut(user.id, ["billing", "security", "work"]);
    await expect(
      shouldSendEmail(prisma, { userId: user.id, email: user.email, category: "billing" }),
    ).resolves.toEqual({ send: true });
    await expect(
      shouldSendEmail(prisma, { userId: user.id, email: user.email, category: "security" }),
    ).resolves.toEqual({ send: true });
  });

  it("stops a non-essential category the user opted out of", async () => {
    const user = await seedUser();
    await setOptOut(user.id, ["work"]);
    await expect(
      shouldSendEmail(prisma, { userId: user.id, email: user.email, category: "work" }),
    ).resolves.toEqual({ send: false, reason: "opted_out" });
  });

  it("ignores an opt-out for an invite (transactional account mail)", async () => {
    const user = await seedUser();
    await setOptOut(user.id, ["membership"]);
    await expect(
      shouldSendEmail(prisma, {
        userId: user.id,
        email: user.email,
        category: "membership",
        type: "workspace_invite",
      }),
    ).resolves.toEqual({ send: true });
  });

  it("stops non-essential mail to a suppressed address (complaint)", async () => {
    const email = uniqueEmail("complained");
    await suppress(email, "COMPLAINT");
    await expect(
      shouldSendEmail(prisma, { email, category: "work" }),
    ).resolves.toEqual({ send: false, reason: "suppressed" });
  });

  it("stops even essential mail to a hard-bounced address (it cannot arrive)", async () => {
    const email = uniqueEmail("bounced");
    await suppress(email, "BOUNCE");
    await expect(
      shouldSendEmail(prisma, { email, category: "billing" }),
    ).resolves.toEqual({ send: false, reason: "suppressed_bounce" });
  });

  it("does not let a complaint block billing mail", async () => {
    const email = uniqueEmail("complained_billing");
    await suppress(email, "COMPLAINT");
    await expect(
      shouldSendEmail(prisma, { email, category: "billing" }),
    ).resolves.toEqual({ send: true });
  });

  it("matches the suppression address case-insensitively", async () => {
    const email = uniqueEmail("cased");
    await suppress(email.toUpperCase(), "BOUNCE");
    await expect(
      shouldSendEmail(prisma, { email: email.toUpperCase(), category: "work" }),
    ).resolves.toEqual({ send: false, reason: "suppressed_bounce" });
  });

  it("stops a demo user", async () => {
    const user = await seedUser({ demo: true });
    await expect(
      shouldSendEmail(prisma, { userId: user.id, email: user.email, category: "work" }),
    ).resolves.toEqual({ send: false, reason: "demo_user" });
  });

  it("answers no_recipient when there is no address", async () => {
    await expect(
      shouldSendEmail(prisma, { email: null, category: "work" }),
    ).resolves.toEqual({ send: false, reason: "no_recipient" });
  });
});

// ─── 3. The dispatcher: opt-out sends no email, in-app still lands ──

describe("dispatcher × opt-out", () => {
  it("an opted-out category sends no email but still creates the in-app notification", async () => {
    const user = await seedUser();
    await setOptOut(user.id, ["work"]);
    const result = await dispatchNotification(prisma, {
      typeKey: "task_overdue",
      userId: user.id,
      workspaceId: null,
      about: null,
      title: "Task overdue",
    });
    const notifications = await prisma.notification.findMany({ where: { userId: user.id } });
    expect(notifications).toHaveLength(1);
    expect(notifications[0]!.type).toBe("task_overdue");
    expect(queueAddSpy).not.toHaveBeenCalled();
    expect(result.channelsSkipped.some((s) => s.channel === "email" && s.reason.includes("opt"))).toBe(true);
  });

  it("billing and security categories ignore opt-out", async () => {
    const user = await seedUser();
    await setOptOut(user.id, ["work", "process", "membership", "system"]);
    for (const typeKey of ["billing.payment_failed", "legal.policy_update"]) {
      queueAddSpy.mockClear();
      await dispatchNotification(prisma, {
        typeKey,
        userId: user.id,
        workspaceId: null,
        about: null,
        title: "Notice",
      });
      expect(queueAddSpy).toHaveBeenCalledTimes(1);
      const [name, payload] = queueAddSpy.mock.calls[0]!;
      expect(name).toBe("send-email");
      expect((payload as Record<string, unknown>)["userId"]).toBe(user.id);
    }
  });

  it("a suppressed address gets no non-essential mail but the in-app row still lands", async () => {
    const user = await seedUser();
    await suppress(user.email, "BOUNCE");
    await dispatchNotification(prisma, {
      typeKey: "task_overdue",
      userId: user.id,
      workspaceId: null,
      about: null,
      title: "Task overdue",
    });
    expect(queueAddSpy).not.toHaveBeenCalled();
    expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(1);
  });

  it("a demo user gets no email", async () => {
    const user = await seedUser({ demo: true });
    const result = await dispatchNotification(prisma, {
      typeKey: "task_overdue",
      userId: user.id,
      workspaceId: null,
      about: null,
      title: "Task overdue",
    });
    expect(queueAddSpy).not.toHaveBeenCalled();
    expect(result.channelsSkipped.some((s) => s.channel === "email" && s.reason.includes("demo"))).toBe(true);
  });
});

// ─── 4. The worker: the send-time gate ──────────────────────────

describe.skipIf(!HAS_CLOUD_TREE)("email worker × suppression", () => {
  it("stops a job queued before the opt-out at send time", async () => {
    const user = await seedUser();
    const job = {
      type: "task_overdue",
      userId: user.id,
      to: user.email,
      title: "Task overdue",
      body: "It is late",
    };
    // Enqueue-time decision would have been allow; the preference lands
    // before the worker picks the job up.
    await setOptOut(user.id, ["work"]);
    const result = await processEmailJob(job);
    expect(result.sent).toBe(false);
    expect(result.skipped).toBe("opted_out");
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("still sends an invite and a billing email to a suppressed-by-opt-out user", async () => {
    const user = await seedUser();
    await setOptOut(user.id, ["membership", "billing"]);
    const invite = await processEmailJob({
      type: "workspace_invite",
      to: user.email,
      inviterName: "Alice",
      workspaceName: "Acme",
      joinUrl: "https://app.test/invite/tok",
    });
    expect(invite.sent).toBe(true);
    const billing = await processEmailJob({
      type: "billing.subscription_started",
      to: user.email,
      title: "Subscription started",
    });
    expect(billing.sent).toBe(true);
    expect(resendSendMock).toHaveBeenCalledTimes(2);
  });

  it("sends NOTHING non-essential to an address on the suppression list", async () => {
    const email = uniqueEmail("suppressed_worker");
    await suppress(email, "COMPLAINT");
    for (const job of [
      { type: "task_assigned", userId: "user_x", to: email, taskTitle: "T", projectName: "P", assignerName: "A", taskUrl: "u" },
      { type: "account.welcome", userId: "user_x", to: email, appUrl: "https://app.test" },
      { type: "task_overdue", userId: "user_x", to: email, title: "overdue" },
    ]) {
      resendSendMock.mockClear();
      const result = await processEmailJob(job);
      expect(result.sent).toBe(false);
      expect(result.skipped).toBe("suppressed");
      expect(resendSendMock).not.toHaveBeenCalled();
    }
  });

  it("a hard bounce stops even billing mail; a complaint does not", async () => {
    const bounced = uniqueEmail("worker_bounce");
    await suppress(bounced, "BOUNCE");
    const bounceResult = await processEmailJob({
      type: "billing.subscription_started",
      to: bounced,
      title: "Subscription started",
    });
    expect(bounceResult.sent).toBe(false);
    expect(bounceResult.skipped).toBe("suppressed_bounce");

    const complained = uniqueEmail("worker_complaint");
    await suppress(complained, "COMPLAINT");
    const complaintResult = await processEmailJob({
      type: "billing.subscription_started",
      to: complained,
      title: "Subscription started",
    });
    expect(complaintResult.sent).toBe(true);
  });

  it("carries the unsubscribe link and List-Unsubscribe headers on non-essential mail only", async () => {
    const user = await seedUser();
    await processEmailJob({
      type: "task_overdue",
      userId: user.id,
      to: user.email,
      title: "Task overdue",
    });
    expect(resendSendMock).toHaveBeenCalledTimes(1);
    const essentialCall = resendSendMock.mock.calls[0]![0] as Record<string, unknown>;
    // The body link goes to the web confirmation page; where the header
    // points depends on whether the API origin is known (review cases below).
    expect(String(essentialCall["html"])).toContain("/email/unsubscribed?token=");
    const headers = essentialCall["headers"] as Record<string, string>;
    expect(headers["List-Unsubscribe"]).toMatch(/^<https:\/\/[^/]+\/email\/unsubscribed?\?token=/);

    resendSendMock.mockClear();
    await processEmailJob({
      type: "billing.subscription_started",
      userId: user.id,
      to: user.email,
      title: "Subscription started",
    });
    const billingCall = resendSendMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(String(billingCall["html"])).not.toContain("/email/unsubscribe");
    expect(billingCall["headers"]).toBeUndefined();

    resendSendMock.mockClear();
    await processEmailJob({
      type: "workspace_invite",
      to: user.email,
      inviterName: "Alice",
      workspaceName: "Acme",
      joinUrl: "https://app.test/invite/tok",
    });
    const inviteCall = resendSendMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(String(inviteCall["html"])).not.toContain("/email/unsubscribe");
    expect(inviteCall["headers"]).toBeUndefined();
  });
});

// ─── Review cases (orchestrator, 2026-12-12) ────────────────────

describe("review cases: complaint and invites, and where the unsubscribe link points", () => {
  const saved: Record<string, string | undefined> = {};
  beforeEach(() => {
    for (const k of ["FILE_PUBLIC_BASE_URL", "APP_URL"]) saved[k] = process.env[k];
  });
  afterEach(() => {
    for (const k of ["FILE_PUBLIC_BASE_URL", "APP_URL"]) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  });

  it("an invite is not sent to an address that filed a complaint", async () => {
    const email = uniqueEmail("complained_invite");
    await suppress(email, "COMPLAINT");

    await expect(
      shouldSendEmail(prisma, { email, category: "membership", type: "workspace_invite" }),
    ).resolves.toEqual({ send: false, reason: "suppressed" });

    await processEmailJob({
      type: "workspace_invite",
      to: email,
      inviterName: "Alice",
      workspaceName: "Acme",
      joinUrl: "https://app.test/invite/tok",
    });
    expect(resendSendMock).not.toHaveBeenCalled();
  });

  it("CONTROL: an invite is still sent to a person who only opted out of a category", async () => {
    const user = await seedUser();
    await setOptOut(user.id, ["membership", "work"]);
    await processEmailJob({
      type: "workspace_invite",
      to: user.email,
      inviterName: "Alice",
      workspaceName: "Acme",
      joinUrl: "https://app.test/invite/tok",
    });
    expect(resendSendMock).toHaveBeenCalledTimes(1);
  });

  it("without an API origin the link goes to the web confirmation page, never to a path the web app does not have", async () => {
    delete process.env["FILE_PUBLIC_BASE_URL"];
    process.env["APP_URL"] = "https://app.test";
    const user = await seedUser();

    await processEmailJob({ type: "task_overdue", userId: user.id, to: user.email, title: "Task overdue" });

    const call = resendSendMock.mock.calls[0]![0] as Record<string, unknown>;
    const html = String(call["html"]);
    expect(html).toContain("https://app.test/email/unsubscribed?token=");
    expect(html).not.toContain("/email/unsubscribe?token=");
    const headers = call["headers"] as Record<string, string>;
    expect(headers["List-Unsubscribe"]).toMatch(/^<https:\/\/app\.test\/email\/unsubscribed\?token=/);
    // One-click needs an address that accepts POST: that is the API, which is unknown here.
    expect(headers["List-Unsubscribe-Post"]).toBeUndefined();
  });

  it("with an API origin the one-click header points at the API and the body link at the web page", async () => {
    process.env["FILE_PUBLIC_BASE_URL"] = "https://api.test";
    process.env["APP_URL"] = "https://app.test";
    const user = await seedUser();

    await processEmailJob({ type: "task_overdue", userId: user.id, to: user.email, title: "Task overdue" });

    const call = resendSendMock.mock.calls[0]![0] as Record<string, unknown>;
    expect(String(call["html"])).toContain("https://app.test/email/unsubscribed?token=");
    const headers = call["headers"] as Record<string, string>;
    expect(headers["List-Unsubscribe"]).toMatch(/^<https:\/\/api\.test\/email\/unsubscribe\?token=/);
    expect(headers["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  });
});

// ─── 5. The unsubscribe routes ──────────────────────────────────

describe("unsubscribe routes", () => {
  let actingUserId: string | null = null;
  let actingAuthKind: "clerk" | "machine" | null = null;

  beforeEach(() => {
    actingUserId = null;
    actingAuthKind = null;
  });

  async function buildApp() {
    const app = Fastify();
    app.decorate("prisma", prisma);
    app.decorate("redis", { get: vi.fn().mockResolvedValue(null), set: vi.fn().mockResolvedValue("OK") } as never);
    app.decorateRequest("user", null);
    app.decorateRequest("authKind", null);
    app.addHook("onRequest", async (request) => {
      request.user = actingUserId
        ? await prisma.user.findUnique({ where: { id: actingUserId } })
        : null;
      request.authKind = request.user ? actingAuthKind : null;
    });
    await app.register(rateLimit, { max: 1000, timeWindow: "1 minute" });
    await app.register(userPreferencesRoute);
    await app.ready();
    return app;
  }

  it("GET does not change anything and redirects to the confirmation page", async () => {
    const user = await seedUser();
    const app = await buildApp();
    const token = unsubscribeTokenFor(user.id, "work")!;
    const res = await app.inject({ method: "GET", url: `/email/unsubscribe?token=${encodeURIComponent(token)}` });
    expect(res.statusCode).toBe(302);
    expect(res.headers.location).toContain("https://app.test/email/unsubscribed?token=");
    expect(await readOptOutCategories(prisma, user.id)).toEqual([]);
  });

  it("POST unsubscribes the category and is idempotent", async () => {
    const user = await seedUser();
    const app = await buildApp();
    const token = unsubscribeTokenFor(user.id, "work")!;
    const url = `/email/unsubscribe?token=${encodeURIComponent(token)}`;
    const first = await app.inject({ method: "POST", url });
    expect(first.statusCode).toBe(200);
    expect(first.json()).toEqual(first.json()); // stable shape
    const second = await app.inject({ method: "POST", url });
    expect(second.statusCode).toBe(200);
    expect(second.body).toBe(first.body);
    expect(await readOptOutCategories(prisma, user.id)).toEqual(["work"]);
  });

  it("POST with the token in the body works the same", async () => {
    const user = await seedUser();
    const app = await buildApp();
    const token = unsubscribeTokenFor(user.id, "process")!;
    const res = await app.inject({ method: "POST", url: "/email/unsubscribe", payload: { token } });
    expect(res.statusCode).toBe(200);
    expect(await readOptOutCategories(prisma, user.id)).toEqual(["process"]);
  });

  it("a token for user A cannot change user B's preferences", async () => {
    const userA = await seedUser();
    const userB = await seedUser();
    const app = await buildApp();
    const tokenA = unsubscribeTokenFor(userA.id, "work")!;
    const res = await app.inject({
      method: "POST",
      url: `/email/unsubscribe?token=${encodeURIComponent(tokenA)}`,
    });
    expect(res.statusCode).toBe(200);
    expect(await readOptOutCategories(prisma, userA.id)).toEqual(["work"]);
    expect(await readOptOutCategories(prisma, userB.id)).toEqual([]);
  });

  it("never says whether an address or user exists", async () => {
    const user = await seedUser();
    const app = await buildApp();
    const live = unsubscribeTokenFor(user.id, "work")!;
    const ghost = unsubscribeTokenFor("user_ghost_does_not_exist", "work")!;
    const liveRes = await app.inject({ method: "POST", url: `/email/unsubscribe?token=${encodeURIComponent(live)}` });
    const ghostRes = await app.inject({ method: "POST", url: `/email/unsubscribe?token=${encodeURIComponent(ghost)}` });
    expect(ghostRes.statusCode).toBe(liveRes.statusCode);
    expect(ghostRes.body).toBe(liveRes.body);
    // And a ghost token wrote nothing (no preference row for a missing user):
    expect(await prisma.userPreference.count({ where: { userId: "user_ghost_does_not_exist" } })).toBe(0);
  });

  it("refuses an invalid token with 400 and writes nothing", async () => {
    const user = await seedUser();
    const app = await buildApp();
    const res = await app.inject({ method: "POST", url: "/email/unsubscribe?token=garbage" });
    expect(res.statusCode).toBe(400);
    expect(await readOptOutCategories(prisma, user.id)).toEqual([]);
    const missing = await app.inject({ method: "POST", url: "/email/unsubscribe" });
    expect(missing.statusCode).toBe(400);
  });

  it("an essential-category token does not opt the user out of anything", async () => {
    const user = await seedUser();
    const app = await buildApp();
    const token = unsubscribeTokenFor(user.id, "billing")!;
    const res = await app.inject({ method: "POST", url: `/email/unsubscribe?token=${encodeURIComponent(token)}` });
    expect(res.statusCode).toBe(200);
    expect(await readOptOutCategories(prisma, user.id)).toEqual([]);
  });

  it("POST is rate-limited 30 a minute per client address", async () => {
    const user = await seedUser();
    const app = await buildApp();
    let saw429 = false;
    for (let i = 0; i < 35; i++) {
      const res = await app.inject({
        method: "POST",
        url: `/email/unsubscribe?token=${encodeURIComponent(unsubscribeTokenFor(user.id, "work")!)}`,
      });
      if (res.statusCode === 429) {
        saw429 = true;
        break;
      }
    }
    expect(saw429).toBe(true);
  });

  it("PUT /users/me/email-preferences is clerk-only, refuses essential categories, and GET reports always-on", async () => {
    const user = await seedUser();
    const app = await buildApp();

    actingUserId = null;
    actingAuthKind = null;
    const anon = await app.inject({ method: "PUT", url: "/users/me/email-preferences", payload: { optOut: ["work"] } });
    expect(anon.statusCode).toBe(401);

    actingUserId = user.id;
    actingAuthKind = "machine";
    const machine = await app.inject({ method: "PUT", url: "/users/me/email-preferences", payload: { optOut: ["work"] } });
    expect(machine.statusCode).toBe(403);

    actingAuthKind = "clerk";
    const essential = await app.inject({
      method: "PUT",
      url: "/users/me/email-preferences",
      payload: { optOut: ["work", "billing"] },
    });
    expect(essential.statusCode).toBe(400);
    const essentialSecurity = await app.inject({
      method: "PUT",
      url: "/users/me/email-preferences",
      payload: { optOut: ["security"] },
    });
    expect(essentialSecurity.statusCode).toBe(400);

    const ok = await app.inject({
      method: "PUT",
      url: "/users/me/email-preferences",
      payload: { optOut: ["work", "process"] },
    });
    expect(ok.statusCode).toBe(200);
    expect(await readOptOutCategories(prisma, user.id)).toEqual(["work", "process"]);

    const get = await app.inject({ method: "GET", url: "/users/me/email-preferences" });
    expect(get.statusCode).toBe(200);
    const body = get.json() as { data: { optOut: string[]; alwaysOn: string[] } };
    expect(body.data.optOut).toEqual(["work", "process"]);
    expect(body.data.alwaysOn).toEqual(["billing", "security"]);
  });

  it("the generic preference route cannot write essential categories into email.optOut", async () => {
    const user = await seedUser();
    const app = await buildApp();
    actingUserId = user.id;
    actingAuthKind = "clerk";
    const res = await app.inject({
      method: "PUT",
      url: "/user-preferences/email.optOut",
      payload: { value: ["billing"] },
    });
    expect(res.statusCode).toBe(400);
  });
});

// ─── 6. The provider webhook ────────────────────────────────────

describe("POST /webhooks/email", () => {
  // Svix secrets are base64 after the whsec_ prefix — the route reads the
  // same process.env value.
  const secret = process.env["EMAIL_WEBHOOK_SECRET"]!;
  const wh = new Webhook(secret);

  async function buildApp() {
    const app = Fastify();
    app.decorate("prisma", prisma);
    app.decorate("redis", { get: vi.fn().mockResolvedValue(null), set: vi.fn().mockResolvedValue("OK") } as never);
    await app.register(emailWebhookRoute);
    await app.ready();
    return app;
  }

  function signedHeaders(payload: string, timestamp = new Date()) {
    const msgId = `msg_${Math.random().toString(36).slice(2)}`;
    const signature = wh.sign(msgId, timestamp, payload);
    return {
      "content-type": "application/json",
      "svix-id": msgId,
      "svix-timestamp": String(Math.floor(timestamp.getTime() / 1000)),
      "svix-signature": signature,
    };
  }

  // Payload shape as the provider documents it (resend.com/docs/webhooks/
  // emails/bounced, read 2026-12-12): the kind of bounce is in
  // data.bounce.type — Permanent, Transient or Undetermined — and `to` is a list.
  function bouncedPayload(to: string, bounce: { type?: string; subType?: string } | undefined, messageId = "msg-1") {
    return JSON.stringify({
      type: "email.bounced",
      created_at: new Date().toISOString(),
      data: { email_id: "em-1", message_id: messageId, to: [to], ...(bounce ? { bounce } : {}) },
    });
  }

  async function postEvent(payload: string) {
    const app = await buildApp();
    return app.inject({ method: "POST", url: "/webhooks/email", headers: signedHeaders(payload), payload });
  }

  it("a bounce for User@Example.com suppresses user@example.com", async () => {
    const res = await postEvent(bouncedPayload("User@Example.com", { type: "Permanent", subType: "General" }));
    expect(res.statusCode).toBe(200);
    const row = await prisma.emailSuppression.findUnique({ where: { email: "user@example.com" } });
    expect(row).not.toBeNull();
    expect(row!.reason).toBe("BOUNCE");
    expect(row!.detail).toMatchObject({ messageId: "msg-1", bounceType: "Permanent" });
  });

  it.each([
    ["a transient bounce (full mailbox)", { type: "Transient", subType: "MailboxFull" }],
    ["an undetermined bounce", { type: "Undetermined", subType: "Undetermined" }],
    ["a bounce that does not say its kind", undefined],
  ])("%s does NOT suppress", async (_label, bounce) => {
    const res = await postEvent(bouncedPayload(uniqueEmail("soft"), bounce, "msg-2"));
    expect(res.statusCode).toBe(200);
    expect(await prisma.emailSuppression.count()).toBe(0);
  });

  it("a complaint suppresses with reason COMPLAINT", async () => {
    const app = await buildApp();
    const email = uniqueEmail("complaint_webhook");
    const payload = JSON.stringify({ type: "email.complained", data: { message_id: "msg-3", to: email } });
    const res = await app.inject({ method: "POST", url: "/webhooks/email", headers: signedHeaders(payload), payload });
    expect(res.statusCode).toBe(200);
    const row = await prisma.emailSuppression.findUnique({ where: { email: email.toLowerCase() } });
    expect(row?.reason).toBe("COMPLAINT");
  });

  it("refuses a missing signature and writes nothing", async () => {
    const app = await buildApp();
    const payload = JSON.stringify({ type: "email.bounced", data: { to: uniqueEmail("nosig") } });
    const res = await app.inject({ method: "POST", url: "/webhooks/email", headers: { "content-type": "application/json" }, payload });
    expect(res.statusCode).toBe(401);
    expect(await prisma.emailSuppression.count()).toBe(0);
  });

  it("refuses a wrong signature and writes nothing", async () => {
    const app = await buildApp();
    const payload = JSON.stringify({ type: "email.bounced", data: { to: uniqueEmail("badsig") } });
    const otherWh = new Webhook(`whsec_${Buffer.from("a-completely-different-email-secret").toString("base64")}`);
    const msgId = "msg_wrong";
    const headers = {
      "content-type": "application/json",
      "svix-id": msgId,
      "svix-timestamp": String(Math.floor(Date.now() / 1000)),
      "svix-signature": otherWh.sign(msgId, new Date(), payload),
    };
    const res = await app.inject({ method: "POST", url: "/webhooks/email", headers, payload });
    expect(res.statusCode).toBe(401);
    expect(await prisma.emailSuppression.count()).toBe(0);
  });

  it("refuses a stale signature and writes nothing", async () => {
    const app = await buildApp();
    const payload = JSON.stringify({ type: "email.bounced", data: { to: uniqueEmail("stale") } });
    const stale = new Date(Date.now() - 30 * 60 * 1000);
    const res = await app.inject({
      method: "POST",
      url: "/webhooks/email",
      headers: signedHeaders(payload, stale),
      payload,
    });
    expect(res.statusCode).toBe(401);
    expect(await prisma.emailSuppression.count()).toBe(0);
  });

  it("answers 503 and writes nothing when the signing secret is unset", async () => {
    const app = await buildApp();
    const original = process.env["EMAIL_WEBHOOK_SECRET"];
    delete process.env["EMAIL_WEBHOOK_SECRET"];
    try {
      const payload = JSON.stringify({ type: "email.bounced", data: { to: uniqueEmail("nosecret") } });
      const res = await app.inject({ method: "POST", url: "/webhooks/email", headers: signedHeaders(payload), payload });
      expect(res.statusCode).toBe(503);
    } finally {
      process.env["EMAIL_WEBHOOK_SECRET"] = original;
    }
    expect(await prisma.emailSuppression.count()).toBe(0);
  });

  it("never logs an email address", async () => {
    const app = await buildApp();
    const email = uniqueEmail("nolog");
    const payload = JSON.stringify({ type: "email.bounced", data: { message_id: "m", to: email } });
    const logSpy = vi.spyOn(app.log, "info").mockImplementation(() => {});
    const warnSpy = vi.spyOn(app.log, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(app.log, "error").mockImplementation(() => {});
    await app.inject({ method: "POST", url: "/webhooks/email", headers: signedHeaders(payload), payload });
    // Only THIS route's own log lines are in scope — Fastify's built-in
    // incoming-request serializer includes the raw request and is not ours.
    const routeLogs = [...logSpy.mock.calls, ...warnSpy.mock.calls, ...errorSpy.mock.calls]
      .filter((call) => call.some((a) => typeof a === "string" && a.includes("email-provider webhook")))
      .map((call) => JSON.stringify(call));
    expect(routeLogs.length).toBeGreaterThan(0);
    expect(routeLogs.join(" ")).not.toContain(email.toLowerCase());
    expect(routeLogs.join(" ")).not.toContain(email);
    logSpy.mockRestore();
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
