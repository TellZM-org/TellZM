/**
 * Review round R3 (spec 078 T076, F3) — draft co-edit rooms must be tied to
 * the socket's workspace AND to the same access rule the REST draft routes
 * use (`openDraft` in services/form-process/draft-access.ts).
 *
 * Before the fix a socket connected for workspace B could emit
 * `draft:join { draftId: <A's draft> }` and be joined to `draft:<id>` —
 * receiving `draft:updated` (full field values), `draft:submitted`,
 * `draft:discarded`, `draft:revision_restored` — and could relay
 * `draft:typing` into that room without ever being admitted.
 *
 * Booted like socket-whiteboard-room.test.ts: real plugin + real HTTP server +
 * real socket.io-client, verifyToken mocked to a real user's clerkId, plus the
 * REST drafts route in the same app so a legitimate member's PATCH drives a
 * real `draft:updated` emission into the room.
 *
 * A refused join acks FALSE only — no difference between a missing and a
 * foreign draft (both ack false, both receive nothing).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { installAuthPortSessionStub, verifySessionTokenMock } from "../../__tests__/auth-test-port.js";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import socketPlugin from "../socket.plugin.js";
import processInstanceDraftsRoute from "../../routes/process-instance-drafts.route.js";
import { projectAccessChanged } from "../../services/project-access/index.js";
import { seedTwoWorkspaces } from "../../routes/__tests__/authz-harness.js";


process.env["CLERK_SECRET_KEY"] ??= "sk_test_socket_draft_room_suite";

function json(v: unknown): Prisma.InputJsonValue {
  return v as Prisma.InputJsonValue;
}

const sfx = (): string => Math.random().toString(36).slice(2, 9);

// Who the socket handshake resolves to (clerkId): the mock mirrors the token,
// so each connection carries its own identity in `auth.token`.
let restUserId: string | null = null;

let app: FastifyInstance;
let port: number;
let secret: string;
let aWorkspaceId = "";
let bWorkspaceId = "";
let aDraftId = "";
let aOwnerId = "";
let aOwnerClerkId = "";
let aMemberClerkId = "";
let bOwnerClerkId = "";
let bothClerkId = "";
let aMemberId = "";
let aGuestClerkId = "";

let attacker: ClientSocket | null = null;
let insider: ClientSocket | null = null;
let second: ClientSocket | null = null;

beforeEach(async () => {
  installAuthPortSessionStub();
  verifySessionTokenMock.mockClear();

    
  // Seeded through the authz harness so the built-in WorkspaceRole rows exist
  // and the capability checks on the REST PATCH route resolve exactly as in
  // production (createWorkspace wires the owner's membership to the Owner role).
  const world = await seedTwoWorkspaces();
  secret = world.secret;
  aOwnerId = world.a.owner.id;
  aWorkspaceId = world.a.workspace.id;
  bWorkspaceId = world.b.workspace.id;

  // A user holding memberships in BOTH workspaces (role rows included, so the
  // REST routes would legitimately admit them on A).
  const both = await prisma.user.create({
    data: { clerkId: `sock_both_${sfx()}`, email: `sock-both-${sfx()}@local`, name: "Member of both" },
  });
  bothClerkId = both.clerkId;
  aOwnerClerkId = world.a.owner.clerkId;
  aMemberClerkId = world.a.member.clerkId;
  aMemberId = world.a.member.id;
  aGuestClerkId = world.a.guest.clerkId;
  bOwnerClerkId = world.b.owner.clerkId;
  const aMemberRole = await prisma.workspaceRole.findUniqueOrThrow({
    where: { workspaceId_name: { workspaceId: aWorkspaceId, name: "Member" } },
  });
  const bOwnerRole = await prisma.workspaceRole.findUniqueOrThrow({
    where: { workspaceId_name: { workspaceId: bWorkspaceId, name: "Owner" } },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: aWorkspaceId, userId: both.id, role: "MEMBER", isActive: true, roleId: aMemberRole.id } });
  await prisma.workspaceMember.create({ data: { workspaceId: bWorkspaceId, userId: both.id, role: "OWNER", isActive: true, roleId: bOwnerRole.id } });

  const wsA = { id: aWorkspaceId };

  // Draft scaffolding: BaseTable → Form → FormProcessTemplate → draft with the secret.
  const masterTable = await prisma.baseTable.create({
    data: { workspaceId: wsA.id, name: `${secret} master`, createdById: world.a.owner.id },
  });
  const form = await prisma.form.create({
    data: {
      workspaceId: wsA.id, slug: `sock-form-${sfx()}`, name: "Trigger form",
      tableId: masterTable.id, fields: json([]), fieldMappings: json({}), createdById: world.a.owner.id,
    },
  });
  const template = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: wsA.id, name: `${secret} process`, status: "PUBLISHED",
      triggerFormId: form.id, triggerFormRef: "trigger", masterTableId: masterTable.id,
      nodes: json([{ ref: "stageA", formId: form.id, label: "Stage A", ownerResolver: { type: "user", userId: world.a.owner.id } }]),
      edges: json([]),
      createdById: world.a.owner.id,
    },
  });
  const draft = await prisma.processInstanceDraft.create({
    data: {
      workspaceId: wsA.id, templateId: template.id,
      values: json({ stageA: { note: secret } }),
      createdById: world.a.owner.id, lastEditedById: world.a.owner.id,
    },
  });
  aDraftId = draft.id;

  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorateRequest("user", null);
  app.decorateRequest("authKind", null);
  app.addHook("onRequest", async (request) => {
    request.user = restUserId ? await prisma.user.findUnique({ where: { id: restUserId } }) : null;
  });
  await app.register(socketPlugin);
  await app.register(processInstanceDraftsRoute);
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("failed to bind test server");
  port = address.port;
});

afterEach(async () => {
  attacker?.disconnect();
  insider?.disconnect();
  second?.disconnect();
  attacker = insider = second = null;
  await app.close();
  restUserId = null;
});

/** Connect a socket whose handshake resolves to `clerkId`, joining workspace `wsId`. */
function connect(clerkId: string, wsId: string): Promise<ClientSocket> {
  return new Promise((resolve, reject) => {
    const client = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: clerkId },
      query: { workspaceId: wsId },
      reconnection: false,
      timeout: 2000,
      transports: ["websocket"],
    });
    let settled = false;
    const settle = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) resolve(client);
      else reject(new Error("expected socket to connect and stay connected"));
    };
    const timer = setTimeout(() => settle(client.connected === true), 800);
    client.on("disconnect", () => settle(false));
    client.on("connect_error", () => settle(false));
  });
}

function joinDraft(client: ClientSocket, draftId: string): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("draft:join ack timed out")), 2000);
    client.emit("draft:join", { draftId }, (ok: boolean) => {
      clearTimeout(timer);
      resolve(ok);
    });
  });
}

function onceEvent<T>(client: ClientSocket, event: string, timeoutMs = 900): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), timeoutMs);
    client.once(event, (payload: T) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

/** Legitimate member edit that drives a real draft:updated into the room. */
async function patchDraftAsOwner(value: string): Promise<void> {
  restUserId = aOwnerId;
  const res = await app.inject({
    method: "PATCH",
    url: `/drafts/${aDraftId}/fields`,
    payload: { fields: [{ stageRef: "stageA", fieldKey: "note", value }] },
  });
  expect(res.statusCode, res.body).toBe(200);
  restUserId = null;
}

describe("draft rooms — foreign workspaces are refused (F3)", () => {
  it("draft:join refuses a draft from another workspace; no draft:updated leaks", async () => {
    attacker = await connect(bOwnerClerkId, bWorkspaceId);

    const ack = await joinDraft(attacker, aDraftId);
    expect(ack, "a foreign-workspace socket must NOT be joined to A's draft room").toBe(false);

    // A legitimate edit fires draft:updated into the room — the attacker must
    // receive nothing, and the field value must not appear anywhere.
    const leaked = onceEvent<{ fieldUpdates: Array<{ value: unknown }> }>(attacker, "draft:updated");
    await patchDraftAsOwner(`edited-${sfx()}`);
    const received = await leaked;
    expect(received, "attacker received draft:updated for a draft it was refused").toBeUndefined();
  });

  it("draft:join acks false for a MISSING draft the same as for a foreign one", async () => {
    attacker = await connect(bOwnerClerkId, bWorkspaceId);
    const ack = await joinDraft(attacker, "nonexistent-draft-id");
    expect(ack).toBe(false);
  });

  it("a member of BOTH workspaces cannot join A's draft from a socket connected to B", async () => {
    attacker = await connect(bothClerkId, bWorkspaceId);
    const ack = await joinDraft(attacker, aDraftId);
    expect(ack, "the draft must belong to the socket's workspace, even for a cross-member").toBe(false);
  });

  it("draft:typing from a foreign workspace is not relayed into A's draft room", async () => {
    insider = await connect(aOwnerClerkId, aWorkspaceId);
    expect(await joinDraft(insider, aDraftId)).toBe(true);

    attacker = await connect(bOwnerClerkId, bWorkspaceId);

    const insiderReceived = onceEvent<{ draftId: string; by: { id: string } }>(insider, "draft:typing");
    attacker.emit("draft:typing", {
      draftId: aDraftId, stageRef: "stageA", fieldKey: "note", isTyping: true,
    });
    const received = await insiderReceived;
    expect(received, "insider received draft:typing relayed from a foreign-workspace socket").toBeUndefined();
  });

  it("a guest without \"Trigger Processes\" does not join a draft of their own workspace (spec 088)", async () => {
    attacker = await connect(aGuestClerkId, aWorkspaceId);
    expect(await joinDraft(attacker, aDraftId)).toBe(false);
    const leaked = onceEvent(attacker, "draft:updated");
    await patchDraftAsOwner(`edited-${sfx()}`);
    expect(await leaked).toBeUndefined();
  });

  it("somebody who loses \"Trigger Processes\" leaves the room at once (spec 088)", async () => {
    second = await connect(aMemberClerkId, aWorkspaceId);
    expect(await joinDraft(second, aDraftId)).toBe(true);
    const guestRole = await prisma.workspaceRole.findUniqueOrThrow({ where: { workspaceId_name: { workspaceId: aWorkspaceId, name: "Guest" } } });
    await prisma.workspaceMember.updateMany({ where: { workspaceId: aWorkspaceId, userId: aMemberId }, data: { roleId: guestRole.id } });
    await projectAccessChanged({ workspaceId: aWorkspaceId, userIds: [aMemberId], rights: true });
    const leaked = onceEvent(second, "draft:updated");
    await patchDraftAsOwner(`edited-${sfx()}`);
    expect(await leaked).toBeUndefined();
  });

  it("CONTROL — an A member joins A's draft and receives draft:updated", async () => {
    insider = await connect(aOwnerClerkId, aWorkspaceId);
    const ack = await joinDraft(insider, aDraftId);
    expect(ack, "CONTROL FAILED — A's owner must keep joining its own draft").toBe(true);

    const update = onceEvent<{ fieldUpdates: Array<{ value: unknown }> }>(insider, "draft:updated");
    const marker = `control-${sfx()}`;
    await patchDraftAsOwner(marker);
    const received = await update;
    expect(received).toBeDefined();
    expect(received?.fieldUpdates?.[0]?.value).toBe(marker);
  });

  it("CONTROL — draft:typing is relayed between two admitted members", async () => {
    insider = await connect(aOwnerClerkId, aWorkspaceId);
    second = await connect(aMemberClerkId, aWorkspaceId);
    expect(await joinDraft(insider, aDraftId)).toBe(true);
    expect(await joinDraft(second, aDraftId)).toBe(true);

    const secondReceived = onceEvent<{ by: { id: string }; isTyping: boolean }>(second, "draft:typing");
    insider.emit("draft:typing", {
      draftId: aDraftId, stageRef: "stageA", fieldKey: "note", isTyping: true,
    });
    const received = await secondReceived;
    expect(received, "CONTROL FAILED — admitted members must keep exchanging typing presence").toBeDefined();
    expect(received?.by?.id).toBe(aOwnerId);
    expect(received?.isTyping).toBe(true);
  });
});
