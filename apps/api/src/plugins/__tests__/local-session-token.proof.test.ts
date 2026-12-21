/**
 * Spec 081 T002 — proof that a locally signed 60-second HS256 session token can
 * stand in for Clerk's through the real auth plugin, socket plugin and page room
 * (research R3, contracts/local-auth-api.md). The auth port's verifySessionToken
 * is replaced to delegate to the signer in this file.
 */
import { createHmac, timingSafeEqual } from "node:crypto";
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { io as ioClient, type Socket as ClientSocket } from "socket.io-client";
import { Redis } from "ioredis";
import * as Y from "yjs";
import { applyServerOp, normalizeBlock } from "@axon/page-doc";
import { prisma } from "../../__tests__/setup.js";
import authPlugin from "../auth.plugin.js";
import socketPlugin from "../socket.plugin.js";
import policyEnforcementPlugin, { __resetPolicyExistsCacheForTests } from "../policy-enforcement.plugin.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../routes/__tests__/authz-harness.js";
import { getPort, setEditionPorts } from "../../edition/registry.js";

/** Mirrored from apps/web/src/lib/token-subject.ts (vitest can import it at runtime; api tsc cannot). */
function tokenSubject(token: string): string | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const segment = parts[1] ?? "";
  if (!/^[A-Za-z0-9_-]+$/.test(segment)) return null;
  try {
    const base64 = segment.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(segment.length / 4) * 4, "=");
    const binary = atob(base64);
    const bytes = Uint8Array.from(binary, (char) => char.charCodeAt(0));
    const payload: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (typeof payload !== "object" || payload === null || Array.isArray(payload) || !("sub" in payload)) return null;
    const sub: unknown = payload.sub;
    return typeof sub === "string" && sub !== "" ? sub : null;
  } catch {
    return null;
  }
}

process.env["CLERK_SECRET_KEY"] ??= "sk_test_local_session_token_proof";

const JWT_SECRET = "local-session-proof-secret-32-chars!";
const JWT_ISS = "tellzm-local-proof";

type SignedClaims = {
  sub: string;
  sid: string;
  fva: [number, number];
  iss?: string;
  iat?: number;
  exp?: number;
};

function b64url(value: Buffer | string): string {
  const buf = typeof value === "string" ? Buffer.from(value, "utf8") : value;
  return buf.toString("base64url");
}

function signLocalSessionToken(claims: SignedClaims, secret = JWT_SECRET): string {
  const header = b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const now = Math.floor(Date.now() / 1000);
  const payloadObj = {
    ...claims,
    iss: claims.iss ?? JWT_ISS,
    iat: claims.iat ?? now,
    exp: claims.exp ?? now + 60,
  };
  const payload = b64url(JSON.stringify(payloadObj));
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest();
  return `${header}.${payload}.${b64url(sig)}`;
}

function verifyLocalSessionToken(
  token: string,
  secret = JWT_SECRET,
): SignedClaims & { iss: string; iat: number; exp: number } {
  const parts = token.split(".");
  if (parts.length !== 3) throw new Error("malformed token");
  const headerB64 = parts[0] ?? "";
  const payloadB64 = parts[1] ?? "";
  const sigB64 = parts[2] ?? "";
  const header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8")) as { alg?: string };
  if (header.alg !== "HS256") throw new Error("unsupported alg");
  const expected = createHmac("sha256", secret).update(`${headerB64}.${payloadB64}`).digest();
  const actual = Buffer.from(sigB64, "base64url");
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    throw new Error("invalid signature");
  }
  const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as SignedClaims & {
    exp: number;
  };
  const now = Math.floor(Date.now() / 1000);
  if (typeof payload.exp !== "number" || payload.exp <= now) throw new Error("token expired");
  return payload as SignedClaims & { iss: string; iat: number; exp: number };
}

const SESSION_ID = "sess_proof_local";
const sfx = (): string => Math.random().toString(36).slice(2, 10);

let app: FastifyInstance;
let redis: Redis;
let port = 0;
let world: TwoWorkspaceWorld;
let pageId = "";
let blockIds: string[] = [];
let clerkId = "";
const clients: ClientSocket[] = [];

beforeEach(async () => {
  const editionAuth = getPort("auth");
  setEditionPorts(
    {
      auth: {
        ...editionAuth,
        localAccounts: true,
        isConfigured: () => true,
        verifySessionToken: async (token: string) => {
          const verified = verifyLocalSessionToken(token);
          return { sub: verified.sub, sid: verified.sid, fva: verified.fva };
        },
      },
    },
    "cloud",
  );
  __resetPolicyExistsCacheForTests();

  world = await seedTwoWorkspaces();
  clerkId = `local_${sfx()}`;
  await prisma.user.update({
    where: { id: world.a.owner.id },
    data: { clerkId },
  });
  world.a.owner.clerkId = clerkId;
  // A live connection of an installation stands only as long as its session does.
  const expiresAt = new Date(Date.now() + 3_600_000);
  await prisma.localSession.createMany({
    data: [
      { id: SESSION_ID, userId: world.a.owner.id, tokenHash: sfx(), expiresAt },
      { id: "sess_viewer", userId: world.a.member.id, tokenHash: sfx(), expiresAt },
    ],
  });

  const page = await prisma.page.create({
    data: { workspaceId: world.a.workspace.id, title: "Proof page", ownerId: world.a.owner.id },
  });
  pageId = page.id;
  blockIds = [];
  for (let i = 0; i < 2; i++) {
    const row = await prisma.pageBlock.create({
      data: {
        pageId,
        type: "paragraph",
        content: { type: "paragraph", content: [{ type: "text", text: `${world.secret} ${i}` }] },
        props: {},
        position: i + 1,
        direction: "auto",
        plainText: `${world.secret} ${i}`,
        createdById: world.a.owner.id,
      },
    });
    blockIds.push(row.id);
  }

  const redisUrl = process.env["REDIS_URL"];
  if (!redisUrl) throw new Error("REDIS_URL must come from the API test global-setup");
  redis = new Redis(redisUrl);
  await redis.flushdb();

  app = Fastify({ logger: false });
  app.decorate("prisma", prisma);
  app.decorate("redis", redis);
  await app.register(authPlugin);
  await app.register(policyEnforcementPlugin);
  await app.register(socketPlugin);
  app.get("/proof/local-session-claims", async (request, reply) => {
    if (!request.user) {
      return reply.status(401).send({ success: false, error: { code: "UNAUTHORIZED", message: "missing user" } });
    }
    return {
      clerkId: request.user.clerkId,
      sid: request.authClaims?.sid ?? null,
      fva: request.authClaims?.fva ?? null,
    };
  });
  await app.listen({ port: 0, host: "127.0.0.1" });
  const address = app.server.address();
  if (address === null || typeof address === "string") throw new Error("failed to bind");
  port = address.port;
});

afterEach(async () => {
  for (const c of clients.splice(0)) c.disconnect();
  await app.close();
  await redis.quit();
});

afterAll(() => {
  vi.restoreAllMocks();
});

function sessionToken(overrides: Partial<SignedClaims> = {}): string {
  return signLocalSessionToken({
    sub: clerkId,
    sid: SESSION_ID,
    fva: [2426, -1],
    ...overrides,
  });
}

/** Same header and signature, one altered payload character (signature no longer valid). */
function tokenWithTamperedPayloadMiddle(token: string): string {
  const parts = token.split(".");
  const payloadSeg = parts[1] ?? "";
  const chars = payloadSeg.split("");
  const mid = Math.max(1, Math.floor(chars.length / 2));
  const current = chars[mid] ?? "A";
  chars[mid] = current === "A" ? "B" : "A";
  return `${parts[0]}.${chars.join("")}.${parts[2]}`;
}

function connectSocket(token: string, workspaceId: string): Promise<{ ok: boolean }> {
  return new Promise((resolve) => {
    const client = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token },
      query: { workspaceId },
      reconnection: false,
      timeout: 2000,
      transports: ["websocket"],
    });
    clients.push(client);
    let settled = false;
    const settle = (ok: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ ok });
    };
    const timer = setTimeout(() => settle(client.connected === true), 800);
    client.on("disconnect", () => settle(false));
    client.on("connect_error", () => settle(false));
  });
}

type Ack = Record<string, unknown>;

function socketRequest(client: ClientSocket, event: string, payload: unknown): Promise<Ack> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} ack timed out`)), 5000);
    client.emit(event, payload, (ack: Ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

function docFromJoinState(state: Uint8Array): Y.Doc {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  return doc;
}

function buildClientUpdate(doc: Y.Doc, text: string): Uint8Array {
  let captured: Uint8Array | null = null;
  const listener = (update: Uint8Array): void => {
    captured = update;
  };
  doc.on("update", listener);
  const block = normalizeBlock({ id: `proof-${sfx()}`, type: "paragraph", content: text, props: {} });
  const result = applyServerOp(doc, { op: "insert", index: 0, block }, "proof-test");
  doc.off("update", listener);
  if (!result.ok || captured === null) throw new Error("failed to build update");
  return captured;
}

describe("local session token proof (T002)", () => {
  it("verifier refuses wrong alg, bad signature and expired tokens", () => {
    const good = sessionToken();
    expect(verifyLocalSessionToken(good).sub).toBe(clerkId);

    const parts = good.split(".");
    const noneHeader = b64url(JSON.stringify({ alg: "none", typ: "JWT" }));
    expect(() => verifyLocalSessionToken(`${noneHeader}.${parts[1]}.${parts[2]}`)).toThrow();

    expect(() => verifyLocalSessionToken(`${parts[0]}.${parts[1]}.${parts[2]}x`)).toThrow();
    expect(() => verifyLocalSessionToken(tokenWithTamperedPayloadMiddle(good))).toThrow();
    expect(() =>
      verifyLocalSessionToken(
        signLocalSessionToken({ sub: clerkId, sid: "other", fva: [1, -1] }, "another-secret-32-bytes-long!!!"),
      ),
    ).toThrow();

    const expired = signLocalSessionToken({
      sub: clerkId,
      sid: "sess_expired",
      fva: [1, -1],
      exp: Math.floor(Date.now() / 1000) - 10,
    });
    expect(() => verifyLocalSessionToken(expired)).toThrow();
  });

  it("REST: a valid token reaches a protected route with sid and fva on authClaims", async () => {
    const token = sessionToken();
    const res = await app.inject({
      method: "GET",
      url: "/proof/local-session-claims",
      headers: { authorization: `Bearer ${token}` },
    });
    expect(res.statusCode).toBe(200);
    const body = res.json() as { clerkId: string; sid: string | null; fva: [number, number] | null };
    expect(body.clerkId).toBe(clerkId);
    expect(body.sid).toBe("sess_proof_local");
    expect(body.fva).toEqual([2426, -1]);
  });

  it("REST: expired, wrongly signed and alg:none tokens get 401", async () => {
    const good = sessionToken();
    const parts = good.split(".");
    const expired = signLocalSessionToken({
      sub: clerkId,
      sid: "x",
      fva: [1, -1],
      exp: Math.floor(Date.now() / 1000) - 5,
    });
    const noneHeader = b64url(JSON.stringify({ alg: "none", typ: "JWT" }));
    const algNone = `${noneHeader}.${parts[1]}.${parts[2]}`;
    const badSig = `${parts[0]}.${parts[1]}.${parts[2]}zz`;
    const tamperedPayload = tokenWithTamperedPayloadMiddle(good);
    const wrongSecret = signLocalSessionToken(
      { sub: clerkId, sid: "sess_wrong_key", fva: [1, -1] },
      "another-secret-32-bytes-long!!!",
    );

    for (const token of [expired, badSig, algNone, tamperedPayload, wrongSecret]) {
      const res = await app.inject({
        method: "GET",
        url: "/proof/local-session-claims",
        headers: { authorization: `Bearer ${token}` },
      });
      expect(res.statusCode, token.slice(0, 24)).toBe(401);
    }
  });

  it("socket: connects with a good token and refuses bad, expired and wrongly signed tokens", async () => {
    const good = sessionToken();
    const parts = good.split(".");
    const expired = signLocalSessionToken({
      sub: clerkId,
      sid: "sock_exp",
      fva: [1, -1],
      exp: Math.floor(Date.now() / 1000) - 5,
    });
    const badSig = `${parts[0]}.${parts[1]}.${parts[2]}zz`;

    expect((await connectSocket(good, world.a.workspace.id)).ok).toBe(true);
    expect((await connectSocket("not-a-jwt", world.a.workspace.id)).ok).toBe(false);
    expect((await connectSocket(expired, world.a.workspace.id)).ok).toBe(false);
    expect((await connectSocket(badSig, world.a.workspace.id)).ok).toBe(false);
  });

  it("page room: an editor's update is relayed to another member", async () => {
    const editor = ioClient(`http://127.0.0.1:${port}`, {
      auth: { token: sessionToken() },
      query: { workspaceId: world.a.workspace.id },
      reconnection: false,
      timeout: 2000,
      transports: ["websocket"],
    });
    const viewer = ioClient(`http://127.0.0.1:${port}`, {
      auth: {
        token: signLocalSessionToken({
          sub: world.a.member.clerkId,
          sid: "sess_viewer",
          fva: [0, -1],
        }),
      },
      query: { workspaceId: world.a.workspace.id },
      reconnection: false,
      timeout: 2000,
      transports: ["websocket"],
    });
    clients.push(editor, viewer);

    await Promise.all([
      new Promise<void>((resolve, reject) => {
        editor.once("connect", () => resolve());
        editor.once("connect_error", () => reject(new Error("editor connect failed")));
      }),
      new Promise<void>((resolve, reject) => {
        viewer.once("connect", () => resolve());
        viewer.once("connect_error", () => reject(new Error("viewer connect failed")));
      }),
    ]);

    const editorJoin = await socketRequest(editor, "page:join", { pageId });
    expect(editorJoin["ok"]).toBe(true);
    const viewerJoin = await socketRequest(viewer, "page:join", { pageId });
    expect(viewerJoin["ok"]).toBe(true);
    const epoch = String(editorJoin["epoch"]);

    const relayed: Array<{ pageId: string; update: Uint8Array }> = [];
    viewer.on("page:update", (payload: { pageId: string; update: Uint8Array }) => {
      relayed.push(payload);
    });

    const state = editorJoin["state"] as Uint8Array;
    const update = buildClientUpdate(docFromJoinState(state), "local-session-proof");
    const ack = await socketRequest(editor, "page:update", { pageId, epoch, update });
    expect(ack["ok"]).toBe(true);

    const deadline = Date.now() + 5000;
    while (relayed.length < 1 && Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(relayed).toHaveLength(1);
    expect(relayed[0]?.pageId).toBe(pageId);
    expect(Buffer.from(relayed[0]!.update).equals(Buffer.from(update))).toBe(true);
  });

  it("tokenSubject returns the clerkId from our signed token", () => {
    const token = sessionToken();
    expect(tokenSubject(token)).toBe(clerkId);
  });
});