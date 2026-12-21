/**
 * Who gets an invitation link in the answer (spec 081, T045): the community edition, once, at creation,
 * resend and a changed pending e-mail. The cloud's answers have no such field.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { findInviteByToken } from "../../services/invite.service.js";
import { randomUUID } from "node:crypto";
import { createWorkspace } from "../../services/workspace.service.js";
import { insertCompany } from "../../services/company-insert.service.js";
import { isServiceError } from "../../lib/service-result.js";
import companiesRoute from "../companies.route.js";
import workspacesRoute from "../workspaces.route.js";

const edition = vi.hoisted(() => ({ localAccounts: true, installation: true }));
vi.mock("../../edition/registry.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../edition/registry.js")>();
  return {
    ...actual,
    getPort: (name: Parameters<typeof actual.getPort>[0]) => {
      if (name === "auth") return { ...actual.getPort("auth"), localAccounts: edition.localAccounts };
      if (name === "companies") {
        return {
          ...actual.getPort("companies"),
          createsCompanyForNewUser: () => !edition.installation,
        };
      }
      return actual.getPort(name);
    },
  };
});

const sendEmail = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("../../lib/queues.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/queues.js")>();
  return { ...actual, emailsQueue: { ...actual.emailsQueue, add: sendEmail } };
});

const LINK = /^https:\/\/app\.example\.test\/invite\/([\w-]{43})$/;

const redisUrl = process.env["REDIS_URL"];
if (!redisUrl) throw new Error("REDIS_URL comes from the test setup");
const redis = new Redis(redisUrl);
let app: FastifyInstance;
let ownerId: string;
let companyId: string;
let workspaceId: string;

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  app.decorateRequest("user", null);
  app.addHook("onRequest", async (request) => {
    request.user = await prisma.user.findUniqueOrThrow({ where: { id: ownerId } });
    request.authKind = "clerk";
  });
  await app.register(companiesRoute);
  await app.register(workspacesRoute);
});
afterAll(async () => {
  await app.close();
  await redis.quit();
});

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("APP_URL", "https://app.example.test");
  sendEmail.mockClear();
  edition.localAccounts = true;
  edition.installation = true;
  const owner = await prisma.user.create({
    data: { clerkId: "local_iu_owner", email: "iu-owner@example.test", name: "Owner" },
  });
  let resolvedCompanyId: string;
  if (edition.installation) {
    const co = await prisma.$transaction((tx) =>
      insertCompany(tx, { name: "IU Co", slug: `iu-co-${randomUUID().slice(0, 8)}` }, owner.id),
    );
    if (isServiceError(co)) throw new Error("setup failed");
    resolvedCompanyId = co.data.id;
  } else {
    resolvedCompanyId = "";
  }
  const created = await createWorkspace(prisma, owner.id, {
    name: "Ws",
    slug: `iu-ws-${randomUUID().slice(0, 8)}`,
    ...(edition.installation ? { companyId: resolvedCompanyId } : {}),
  });
  if (isServiceError(created) || !created.data.companyId) throw new Error("setup failed");
  [ownerId, workspaceId, companyId] = [owner.id, created.data.id, created.data.companyId];
});
afterEach(() => vi.unstubAllEnvs());

type Answer = { inviteUrl?: string; email?: string; emailQueued?: boolean };

async function call(method: "POST" | "PATCH", url: string, payload?: Record<string, unknown>): Promise<Answer> {
  const res = await app.inject({ method, url, ...(payload ? { payload } : {}) });
  expect(res.statusCode, res.body).toBeLessThan(300);
  return res.json<{ data: Answer }>().data;
}

/** Runs each of the five actions once and returns its answer, in order. */
async function allActions(): Promise<Record<string, Answer>> {
  const answers: Record<string, Answer> = {};
  answers["workspace invite"] = await call("POST", `/workspaces/${workspaceId}/invite`, { email: "a@example.test" });
  const invited = await prisma.workspaceMember.findFirstOrThrow({ where: { user: { email: "a@example.test" } } });
  answers["workspace resend"] = await call("POST", `/workspaces/${workspaceId}/members/${invited.id}/resend-invite`);
  answers["changed e-mail"] = await call("PATCH", `/workspaces/${workspaceId}/members/${invited.userId}/profile`, {
    email: "right@example.test",
  });
  answers["company invite"] = await call("POST", `/companies/${companyId}/invite`, {
    email: "b@example.test",
    role: "MEMBER",
  });
  const person = await prisma.user.findUniqueOrThrow({ where: { email: "b@example.test" } });
  answers["company resend"] = await call("POST", `/companies/${companyId}/members/${person.id}/resend-invite`);
  return answers;
}

describe("inviteUrl in the answers", () => {
  it("workspace invite to a placeholder hides the link from a workspace-only admin when mail is off", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const wsAdmin = await prisma.user.create({
      data: { clerkId: "local_ws_admin", email: "ws-admin@example.test", name: "Ws Admin" },
    });
    await prisma.companyMember.create({
      data: { companyId, userId: wsAdmin.id, role: "MEMBER", isActive: true },
    });
    const adminRole = await prisma.workspaceRole.findUnique({
      where: { workspaceId_name: { workspaceId, name: "Admin" } },
      select: { id: true },
    });
    await prisma.workspaceMember.create({
      data: {
        workspaceId,
        userId: wsAdmin.id,
        role: "ADMIN",
        isActive: true,
        ...(adminRole ? { roleId: adminRole.id } : {}),
      },
    });
    const priorOwner = ownerId;
    ownerId = wsAdmin.id;
    const blocked = await app.inject({
      method: "POST",
      url: `/workspaces/${workspaceId}/invite`,
      payload: { email: "nobody-new@example.test" },
    });
    expect(blocked.statusCode).toBe(403);
    expect(blocked.json().error.code).toBe("INVITE_NEEDS_ADMIN");
    ownerId = priorOwner;
    vi.unstubAllEnvs();

    // The same admin corrects an address: the answer has no link, and the mail to the person has one that opens.
    await call("POST", `/workspaces/${workspaceId}/invite`, { email: "typo@example.test" });
    const invited = await prisma.user.findUniqueOrThrow({ where: { email: "typo@example.test" } });
    sendEmail.mockClear();
    ownerId = wsAdmin.id;
    vi.stubEnv("APP_URL", "https://app.example.test");
    const changed = await call("PATCH", `/workspaces/${workspaceId}/members/${invited.id}/profile`, {
      email: "right@example.test",
    });
    ownerId = priorOwner;
    expect(changed).not.toHaveProperty("inviteUrl");
    const [, mail] = sendEmail.mock.calls[0] as unknown as [string, { joinUrl: string }];
    expect(mail.joinUrl).toMatch(LINK);
    expect(await findInviteByToken(prisma, LINK.exec(mail.joinUrl)?.[1] ?? "")).not.toBeNull();
  });

  it("only an owner renews the invitation of an owner: an admin would see a link that makes them one", async () => {
    await call("POST", `/companies/${companyId}/invite`, { email: "co-owner@example.test", role: "OWNER" });
    const coOwner = await prisma.user.findUniqueOrThrow({ where: { email: "co-owner@example.test" } });
    const admin = await prisma.user.create({ data: { clerkId: "local_co_admin", email: "co-admin@example.test" } });
    await prisma.companyMember.create({ data: { companyId, userId: admin.id, role: "ADMIN", isActive: true } });
    const url = `/companies/${companyId}/members/${coOwner.id}/resend-invite`;
    const before = await prisma.companyMember.findFirstOrThrow({ where: { userId: coOwner.id } });

    const owner = ownerId;
    ownerId = admin.id;
    const refused = await app.inject({ method: "POST", url });
    ownerId = owner;
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.body).not.toContain("/invite/");
    expect((await prisma.companyMember.findFirstOrThrow({ where: { userId: coOwner.id } })).inviteTokenHash).toBe(
      before.inviteTokenHash,
    );
    expect((await call("POST", url)).inviteUrl).toMatch(LINK);
  });

  it("community: every action returns a new link, the same as the one in the e-mail", async () => {
    const answers = await allActions();
    const tokens = Object.entries(answers).map(([action, answer]) => {
      expect(answer.inviteUrl, action).toMatch(LINK);
      return LINK.exec(answer.inviteUrl ?? "")?.[1] ?? "";
    });
    expect(new Set(tokens).size).toBe(5);
    expect(sendEmail.mock.calls.map(([, mail]) => (mail as { joinUrl: string }).joinUrl)).toEqual(
      Object.values(answers).map((answer) => answer.inviteUrl),
    );
    // Only the newest link of each person opens something.
    const open = await Promise.all(tokens.map(async (token) => (await findInviteByToken(prisma, token)) !== null));
    expect(open).toEqual([false, false, true, false, true]);
    expect(await prisma.securityEvent.count({ where: { type: "invitation_link_created", actorId: ownerId } })).toBe(5);
  });

  it("without mail every action still returns and records its link, and says that no mail went out", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const { "changed e-mail": changed, ...answers } = await allActions();
    expect(sendEmail).not.toHaveBeenCalled();
    expect(changed?.inviteUrl).toMatch(LINK);
    for (const answer of Object.values(answers)) {
      expect(answer).toMatchObject({ emailQueued: false, inviteUrl: expect.stringMatching(LINK) });
    }
    expect(await prisma.securityEvent.count({ where: { type: "invitation_link_created", actorId: ownerId } })).toBe(5);
  });

  it("cloud: no answer has the field, and nothing is recorded", async () => {
    edition.localAccounts = false;
    edition.installation = false;
    const answers = await allActions();
    for (const [action, answer] of Object.entries(answers)) {
      expect(Object.keys(answer), action).not.toContain("inviteUrl");
      expect(JSON.stringify(answer), action).not.toContain("/invite/");
    }
    expect(answers["workspace resend"]).toEqual({ ok: true, email: "a@example.test", emailQueued: true });
    expect(await prisma.securityEvent.count()).toBe(0);
  });

  it("a list of members never holds a link or a token", async () => {
    const answer = await call("POST", `/workspaces/${workspaceId}/invite`, { email: "a@example.test" });
    const token = LINK.exec(answer.inviteUrl ?? "")?.[1] ?? "missing";
    const list = await app.inject({ method: "GET", url: `/workspaces/${workspaceId}/members` });
    expect(list.statusCode).toBe(200);
    expect(list.body).toContain("a@example.test");
    expect(list.body).not.toContain(token);
    expect(list.body).not.toContain("inviteTokenHash");
  });
});
