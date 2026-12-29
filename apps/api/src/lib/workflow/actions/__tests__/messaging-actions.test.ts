/**
 * The messaging action modules (spec 080, T040): notification.send, email.send and webhook.deliver.
 * Recipients are members only; each step is idempotent (a notification once per step, email and
 * webhook jobs keyed by the run and step); job ids never contain ":" (workflowJobId); a link that is
 * javascript:, data: or vbscript: is refused, named character references included; a demo sandbox
 * sends nothing outbound. Runs against the test database, with the queues and the live socket
 * replaced by spies.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { workflowV2 } from "@axon/shared-types";
import { prisma } from "../../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../../routes/__tests__/authz-harness.js";
import { workflowJobId } from "../../job-ids.js";
import { notificationSend } from "../notification-send.js";
import { emailSend, hasUnsafeLink } from "../email-send.js";
import { webhookDeliver } from "../webhook-deliver.js";
import { contextFor, seedWork, sfx, type Seeded } from "./action-fixtures.js";

const spies = vi.hoisted(() => ({
  emails: { add: vi.fn() },
  webhooks: { add: vi.fn() },
  rules: { addBulk: vi.fn() },
  socket: { emitToUser: vi.fn() },
  demo: { sandbox: false, user: false },
}));

vi.mock("../../../queues.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../queues.js")>()),
  emailsQueue: spies.emails,
  webhooksQueue: spies.webhooks,
  workflowRulesQueue: spies.rules,
}));

vi.mock("../../../realtime-slot.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../realtime-slot.js")>()),
  getRealtimeSocketService: () => spies.socket,
}));

vi.mock("../../../../edition/demo.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../../edition/demo.js")>()),
  isDemoWorkspace: async () => spies.demo.sandbox,
  isDemoUser: async () => spies.demo.user,
}));

let world: TwoWorkspaceWorld;
let seed: Seeded;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  seed = await seedWork(world);
  spies.emails.add.mockReset();
  spies.webhooks.add.mockReset();
  spies.rules.addBulk.mockReset();
  spies.socket.emitToUser.mockReset();
  spies.demo.sandbox = false;
  spies.demo.user = false;
  // The in-app channel is a registered, enabled channel; the dispatcher skips it otherwise.
  await prisma.communicationChannel.upsert({
    where: { key: "in_app" },
    update: { isEnabled: true },
    create: { key: "in_app", name: "In-app", isEnabled: true },
  });
});

describe("notification.send", () => {
  it("notifies the member through the dispatcher and emits notification:new to them", async () => {
    const result = await notificationSend.run(
      await contextFor(seed, { recipients: [{ kind: "user", userId: seed.ownerId }], title: "Hello team" }),
    );

    expect(result).toMatchObject({ status: "succeeded", details: { notified: [seed.ownerId] } });
    const rows = await prisma.notification.findMany({ where: { userId: seed.ownerId, type: "workflow.message" } });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.title).toBe("Hello team");
    expect(spies.socket.emitToUser).toHaveBeenCalledWith(
      seed.ownerId,
      "notification:new",
      expect.objectContaining({ notification: expect.objectContaining({ title: "Hello team", type: "workflow.message" }) }),
    );
  });

  it("a resumed step notifies nobody again: the step's marker is written after it notifies", async () => {
    const config = { recipients: [{ kind: "user", userId: seed.ownerId }], title: "Once" };

    const first = await notificationSend.run(await contextFor(seed, config, { stepId: "notify-once" }));
    const second = await notificationSend.run(await contextFor(seed, config, { stepId: "notify-once" }));

    expect(first).toMatchObject({ status: "succeeded", details: { notified: [seed.ownerId] } });
    expect(second).toMatchObject({ status: "succeeded", details: { notified: [], alreadyNotified: true } });
    expect(await prisma.notification.count({ where: { userId: seed.ownerId, type: "workflow.message" } })).toBe(1);
    const marker = await prisma.workflowStepEffect.findUniqueOrThrow({
      where: { runId_stepId: { runId: seed.runId, stepId: `notify-once#${seed.ownerId}` } },
    });
    expect(marker).toMatchObject({ itemKind: "notification", itemId: seed.runId });
  });

  it("names a person who is not a member, leaves them out, and still notifies the members", async () => {
    const result = await notificationSend.run(
      await contextFor(seed, {
        recipients: [{ kind: "user", userId: world.a.member.id }, { kind: "user", userId: seed.ownerId }],
        title: "Mixed",
      }),
    );

    expect(result).toMatchObject({ status: "succeeded", details: { notified: [seed.ownerId] } });
    expect(result.status === "succeeded" && result.details?.["skipped"]).toEqual([
      { kind: "user", userId: world.a.member.id, reason: "Not a member of this workspace" },
    ]);
    expect(await prisma.notification.count({ where: { userId: world.a.member.id } })).toBe(0);
  });

  it("when no recipient is a member, the step is skipped and nothing is sent", async () => {
    const result = await notificationSend.run(
      await contextFor(seed, { recipients: [{ kind: "user", userId: world.a.member.id }], title: "Nobody" }),
    );

    expect(result).toMatchObject({ status: "skipped", plainReason: "No recipient is a member of this workspace" });
    expect(spies.socket.emitToUser).not.toHaveBeenCalled();
  });

  it("the assignee and the triggering person resolve from the task and the actor", async () => {
    await prisma.task.update({ where: { id: seed.taskId }, data: { assigneeId: seed.ownerId } });

    const result = await notificationSend.run(
      await contextFor(seed, { recipients: [{ kind: "assignee" }, { kind: "triggering_person" }], title: "Both" }),
    );

    expect(result).toMatchObject({ status: "succeeded", details: { notified: [seed.ownerId] } });
  });

  // Spec 086, R8: a message of a workflow is about the item of its run.
  it("somebody who cannot open the item gets neither notification nor email, and the step says how many", async () => {
    const role = await prisma.workspaceRole.create({
      data: { workspaceId: seed.workspaceId, name: "Limited", capabilities: { view_projects: "own" } },
    });
    const user = await prisma.user.create({ data: { clerkId: `c-${sfx()}`, email: `limited-${sfx()}@example.test`, name: "Lena" } });
    await prisma.workspaceMember.create({ data: { workspaceId: seed.workspaceId, userId: user.id, role: "MEMBER", roleId: role.id } });
    const both = [user.id, seed.ownerId].map((userId) => ({ kind: "user", userId }));
    const leftOut = {
      plainReason: "1 person was left out, because they cannot open what this run is about",
      details: { skipped: [{ kind: "user", userId: user.id, reason: "Cannot open what this run is about" }] },
    };

    expect(await notificationSend.run(await contextFor(seed, { recipients: both, title: "T" }))).toMatchObject({
      status: "succeeded", ...leftOut,
    });
    expect(await emailSend.run(await contextFor(seed, { recipients: both, subject: "S", body: "B" }, { stepId: "mail" }))).toMatchObject({
      status: "succeeded", ...leftOut,
    });
    expect(await prisma.notification.count({ where: { userId: user.id } })).toBe(0);
    expect(spies.emails.add.mock.calls.map(([, job]) => job.userId)).toEqual([seed.ownerId]);
    expect(await notificationSend.run(await contextFor(seed, { recipients: both.slice(0, 1), title: "T" }, { stepId: "alone" }))).toMatchObject({
      status: "skipped", plainReason: "No recipient can open what this run is about",
    });
  });

  it("a dry run writes nothing", async () => {
    const result = await notificationSend.plan(
      await contextFor(seed, { recipients: [{ kind: "user", userId: seed.ownerId }], title: "Dry" }),
    );

    expect(result).toMatchObject({ status: "succeeded", details: { dryRun: true } });
    expect(await prisma.notification.count({ where: { type: "workflow.message" } })).toBe(0);
  });
});

describe("email.send", () => {
  it("queues one job per member, with an idempotent job id, and the subject as plain text", async () => {
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: seed.ownerId } });

    const result = await emailSend.run(
      await contextFor(seed, {
        recipients: [{ kind: "user", userId: seed.ownerId }],
        subject: "Weekly\nsummary <b>",
        body: "<p>Done</p>",
      }),
    );

    expect(result.status).toBe("succeeded");
    expect(spies.emails.add).toHaveBeenCalledTimes(1);
    expect(spies.emails.add).toHaveBeenCalledWith(
      "send-email",
      { type: "workflow_email", to: owner.email, userId: seed.ownerId, about: { workspaceId: seed.workspaceId, projectId: seed.projectId, taskId: seed.taskId }, title: "Weekly summary <b>", body: "<p>Done</p>" },
      { jobId: workflowJobId("email", seed.runId, "step-1", seed.ownerId) },
    );
    const jobId = (spies.emails.add.mock.calls[0]?.[2] as { jobId: string }).jobId;
    expect(jobId).not.toContain(":");
  });

  it("a body that reaches the template as text arrives unescaped once: the catalogue does not escape it", async () => {
    const owner = await prisma.user.findUniqueOrThrow({ where: { id: seed.ownerId } });
    const body = workflowV2.ACTIONS["email.send"].configFields.find((field) => field.key === "body");
    expect(body?.escape).toBe("none");

    const rendered = workflowV2.renderTemplate("{{task.title}}", { task: { title: "Tom's & co" } }, { escape: body?.escape ?? "none" });
    expect(rendered).toBe("Tom's & co");

    await emailSend.run(
      await contextFor(seed, { recipients: [{ kind: "user", userId: seed.ownerId }], subject: "S", body: rendered }),
    );
    expect(spies.emails.add).toHaveBeenCalledWith(
      "send-email",
      expect.objectContaining({ to: owner.email, body: "Tom's & co" }),
      expect.any(Object),
    );
  });

  it("a javascript: link in the body is refused, and nothing is queued", async () => {
    const result = await emailSend.run(
      await contextFor(seed, {
        recipients: [{ kind: "user", userId: seed.ownerId }],
        subject: "Link",
        body: '<a href="javascript:alert(1)">open</a>',
      }),
    );

    expect(result).toEqual({ status: "failed", plainReason: "The email contains a link that is not allowed" });
    expect(spies.emails.add).not.toHaveBeenCalled();
  });

  it("a link with spaces and mixed case inside its scheme is refused too", async () => {
    const result = await emailSend.run(
      await contextFor(seed, {
        recipients: [{ kind: "user", userId: seed.ownerId }],
        subject: "Link",
        body: '<a href=" JaVa\tScript:alert(1)">open</a>',
      }),
    );

    expect(result).toMatchObject({ status: "failed" });
    expect(spies.emails.add).not.toHaveBeenCalled();
  });

  it("a named character reference inside the scheme is refused: java&Tab;script:", async () => {
    const result = await emailSend.run(
      await contextFor(seed, {
        recipients: [{ kind: "user", userId: seed.ownerId }],
        subject: "Link",
        body: '<a href="java&Tab;script:alert(1)">open</a>',
      }),
    );

    expect(result).toEqual({ status: "failed", plainReason: "The email contains a link that is not allowed" });
    expect(spies.emails.add).not.toHaveBeenCalled();
  });

  it("hasUnsafeLink: refuses javascript:, data: and vbscript: in href or src, and allows ordinary links", () => {
    expect(hasUnsafeLink("<a href='JAVASCRIPT:x'>")).toBe(true);
    expect(hasUnsafeLink('<img src="data:image/png;base64,AAAA">')).toBe(true);
    expect(hasUnsafeLink('<a href="vbscript:msgbox">')).toBe(true);
    expect(hasUnsafeLink('<a href="&#106;avascript:x">')).toBe(true);
    expect(hasUnsafeLink('<a href="https://example.com/x?y=javascript:1">ok</a>')).toBe(false);
    expect(hasUnsafeLink("<p>plain text, no links</p>")).toBe(false);
  });

  it("hasUnsafeLink: decodes named entities and numeric ones without a semicolon", () => {
    expect(hasUnsafeLink('<a href="java&Tab;script:x">')).toBe(true);
    expect(hasUnsafeLink('<a href="java&NewLine;script:x">')).toBe(true);
    expect(hasUnsafeLink('<a href="javascript&colon;x">')).toBe(true);
    expect(hasUnsafeLink('<a href="&#x6A;avascript:x">')).toBe(true);
    expect(hasUnsafeLink('<a href="&#X6A;avascript:x">')).toBe(true);
    expect(hasUnsafeLink('<a href="https&colon;//example.com">')).toBe(false);
    expect(hasUnsafeLink('<a href="&unknownname;javascript:x">')).toBe(false);
  });

  it("a recipient who is not a member is refused and named; nothing is queued", async () => {
    const result = await emailSend.run(
      await contextFor(seed, { recipients: [{ kind: "user", userId: world.a.member.id }], subject: "S", body: "B" }),
    );

    expect(result).toMatchObject({ status: "skipped", plainReason: "No recipient is a member of this workspace" });
    expect(spies.emails.add).not.toHaveBeenCalled();
  });

  it("a demo sandbox sends no email", async () => {
    spies.demo.sandbox = true;

    const result = await emailSend.run(
      await contextFor(seed, { recipients: [{ kind: "user", userId: seed.ownerId }], subject: "S", body: "B" }),
    );

    expect(result).toMatchObject({ status: "skipped", details: { reason: "demo_sandbox_restricted" } });
    expect(spies.emails.add).not.toHaveBeenCalled();
  });
});

describe("webhook.deliver", () => {
  async function endpoint(
    workspaceId: string,
    extra: { isInbound?: boolean; isActive?: boolean; disabledAt?: Date; url?: string | null } = {},
  ): Promise<string> {
    const row = await prisma.webhookEndpoint.create({
      data: {
        workspaceId,
        name: `Hook ${sfx()}`,
        secret: "secret",
        url: extra.url === undefined ? "https://hooks.example.com/in" : extra.url,
        isInbound: extra.isInbound ?? false,
        isActive: extra.isActive ?? true,
        disabledAt: extra.disabledAt ?? null,
        events: [],
      },
    });
    return row.id;
  }

  it("queues the delivery with the payload as a parsed object, and a job id that names the run and step", async () => {
    const endpointId = await endpoint(seed.workspaceId);

    const result = await webhookDeliver.run(
      await contextFor(seed, { endpointId, payload: '{"a":1}' }, { stepId: "hook" }),
    );

    expect(result).toMatchObject({ status: "succeeded" });
    expect(spies.webhooks.add).toHaveBeenCalledWith(
      "deliver-webhook",
      { endpointId, workspaceId: seed.workspaceId, addressHash: expect.any(String), payload: { a: 1 } },
      { jobId: workflowJobId("webhook", seed.runId, "hook") },
    );
    const data = spies.webhooks.add.mock.calls[0]?.[1] as { payload: unknown };
    expect(typeof data.payload).toBe("object");
    const jobId = (spies.webhooks.add.mock.calls[0]?.[2] as { jobId: string }).jobId;
    expect(jobId).not.toContain(":");
  });

  it("a payload that is not JSON fails with a plain reason, and nothing is queued", async () => {
    const endpointId = await endpoint(seed.workspaceId);

    const result = await webhookDeliver.run(await contextFor(seed, { endpointId, payload: "{not json" }));

    expect(result).toEqual({ status: "failed", plainReason: "The payload is not valid JSON" });
    expect(spies.webhooks.add).not.toHaveBeenCalled();
  });

  it("an inbound endpoint and a switched-off endpoint are skipped, not delivered to", async () => {
    const inbound = await endpoint(seed.workspaceId, { isInbound: true });
    const off = await endpoint(seed.workspaceId, { disabledAt: new Date() });

    expect(await webhookDeliver.run(await contextFor(seed, { endpointId: inbound }))).toMatchObject({ status: "skipped" });
    expect(await webhookDeliver.run(await contextFor(seed, { endpointId: off }))).toMatchObject({ status: "skipped" });
    expect(spies.webhooks.add).not.toHaveBeenCalled();
  });

  it("a paused endpoint (isActive false) is skipped with the plain reason 'The endpoint is paused'", async () => {
    const paused = await endpoint(seed.workspaceId, { isActive: false });

    const result = await webhookDeliver.run(await contextFor(seed, { endpointId: paused }));

    expect(result).toEqual({
      status: "skipped",
      plainReason: "The endpoint is paused",
      details: { reason: "endpoint_paused" },
    });
    expect(spies.webhooks.add).not.toHaveBeenCalled();
  });

  it("an endpoint of another workspace is refused as not in this workspace", async () => {
    const foreign = await endpoint(world.a.workspace.id);

    const result = await webhookDeliver.run(await contextFor(seed, { endpointId: foreign }));

    expect(result).toEqual({ status: "failed", plainReason: "That webhook is not in this workspace" });
    expect(spies.webhooks.add).not.toHaveBeenCalled();
  });

  it("refuses a private destination before queueing", async () => {
    vi.stubEnv("OUTBOUND_ALLOWED_HOSTS", "");
    const endpointId = await endpoint(seed.workspaceId, { url: "http://127.0.0.1/hook" });

    expect(await webhookDeliver.run(await contextFor(seed, { endpointId }))).toEqual({
      status: "failed",
      plainReason: expect.stringMatching(/not allowed/i),
    });
    expect(spies.webhooks.add).not.toHaveBeenCalled();
  });

  it("an endpoint without an address fails at once instead of in the queue", async () => {
    const endpointId = await endpoint(seed.workspaceId, { url: null });

    expect(await webhookDeliver.run(await contextFor(seed, { endpointId }))).toEqual({
      status: "failed",
      plainReason: "That webhook has no destination address",
    });
    expect(spies.webhooks.add).not.toHaveBeenCalled();
  });

  it("an owner without manage_integrations is refused at authority, with the capability named", async () => {
    const decision = await webhookDeliver.authority({ prisma, ownerId: world.a.guest.id, workspaceId: seed.workspaceId }, {});

    expect(decision).toMatchObject({ allowed: false, requirement: "manage_integrations" });
  });
});
