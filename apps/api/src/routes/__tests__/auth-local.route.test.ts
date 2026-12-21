/**
 * The built-in sign-in through its routes. A small stand-in for the auth plugin checks the Bearer
 * token with the community port, as the real plugin does.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { communityAuth } from "../../edition/community/auth.js";
import { resetEditionForTests, setEditionPorts } from "../../edition/registry.js";
import authLocalRoute from "../auth-local.route.js";
import { __resetAttemptLimitMemoryForTests } from "../../services/auth/attempt-limit.service.js";
import { PasswordVerifyBusyError } from "../../services/auth/errors.js";
import * as passwords from "../../services/auth/password.service.js";
import { createPasswordResetLink } from "../../services/auth/password-change.service.js";
import * as mail from "../../services/mail/transport.js";
import { generateTotpCodeForSecret } from "../../services/auth/totp.service.js";

const ORIGIN = "https://app.example.test";
const COOKIE = "__Host-tellzm_session";
const PASSWORD = "tulip-ladder-42";
const NEXT = "copper-window-77";
const HOUR = 3_600_000;

let app: FastifyInstance;
let serial = 0;
const spies: Array<{ mockRestore: () => void }> = [];

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", null as never);
  app.addHook("onRequest", async (request) => {
    const bearer = request.headers.authorization?.replace("Bearer ", "");
    if (!bearer) return;
    if (bearer.startsWith("machine:")) {
      request.user = await prisma.user.findUniqueOrThrow({ where: { id: bearer.slice(8) } });
      request.authKind = "machine";
      return;
    }
    const claims = await communityAuth.verifySessionToken(bearer).catch(() => null);
    if (!claims) return;
    request.user = await prisma.user.findUniqueOrThrow({ where: { clerkId: claims.sub } });
    request.authKind = "clerk";
    request.authClaims = { fva: claims.fva, sid: claims.sid };
  });
  await app.register(authLocalRoute);
});
afterAll(() => app.close());

beforeEach(() => {
  vi.stubEnv("APP_URL", ORIGIN);
  vi.stubEnv("AUTH_SECRET", "test-auth-secret-at-least-32-characters-long");
  vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
  passwords.__setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
  __resetAttemptLimitMemoryForTests();
  resetEditionForTests();
});
afterEach(() => {
  for (const spy of spies.splice(0)) spy.mockRestore();
  vi.unstubAllEnvs();
  resetEditionForTests();
});

async function member(): Promise<{ id: string; email: string }> {
  serial += 1;
  const email = `member-${serial}-${Date.now()}@example.test`;
  const user = await prisma.user.create({ data: { clerkId: `local_${serial}_${Date.now()}`, email, name: "Member" } });
  await prisma.localCredential.create({ data: { userId: user.id, passwordHash: await passwords.hashPassword(PASSWORD) } });
  return { id: user.id, email };
}

type Options = { cookie?: string; bearer?: string; origin?: string | null; type?: string; ip?: string };

async function call(method: "GET" | "POST" | "DELETE", url: string, payload?: object, options: Options = {}) {
  const headers: Record<string, string> = {};
  if (options.origin !== null) headers["origin"] = options.origin ?? ORIGIN;
  if (payload) headers["content-type"] = options.type ?? "application/json";
  if (options.cookie) headers["cookie"] = `${COOKIE}=${options.cookie}`;
  if (options.bearer) headers["authorization"] = `Bearer ${options.bearer}`;
  const response = await app.inject({
    method,
    url,
    headers,
    remoteAddress: options.ip ?? "198.51.100.7",
    ...(payload ? { payload: JSON.stringify(payload) } : {}),
  });
  const line = response.headers["set-cookie"];
  const body = response.json<{ data?: Record<string, unknown>; error?: { code: string; details?: unknown } }>();
  return {
    status: response.statusCode,
    code: body.error?.code,
    data: body.data ?? {},
    body: response.body,
    setCookie: typeof line === "string" ? line : undefined,
    cookie: typeof line === "string" ? line.split(";")[0]!.split("=")[1]! : "",
    headers: response.headers,
  };
}

const signIn = (email: string, password = PASSWORD, options: Options = {}) =>
  call("POST", "/auth/sign-in", { email, password }, options);

async function bearerFor(cookie: string): Promise<string> {
  const token = await call("POST", "/auth/token", {}, { cookie });
  expect(token.status).toBe(200);
  return token.data["token"] as string;
}

async function signedIn(email: string, options: Options = {}): Promise<{ cookie: string; bearer: string }> {
  const { cookie } = await signIn(email, PASSWORD, options);
  return { cookie, bearer: await bearerFor(cookie) };
}

function secretOf(base32: string): Buffer {
  const bits = [...base32].map((c) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567".indexOf(c).toString(2).padStart(5, "0")).join("");
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
}

/** Turns two-step on; `code(n)` is the code of the nth step after the one used here. */
async function withTwoStep(email: string) {
  const session = await signedIn(email);
  const started = await call("POST", "/auth/totp/start", { password: PASSWORD }, session);
  const secret = secretOf(started.data["secretBase32"] as string);
  const at = Date.now() - 30_000;
  const confirmed = await call("POST", "/auth/totp/confirm", { code: generateTotpCodeForSecret(secret, at) }, session);
  expect(confirmed.status).toBe(200);
  return {
    ...session,
    recoveryCodes: confirmed.data["recoveryCodes"] as string[],
    code: (n: number) => generateTotpCodeForSecret(secret, at + n * 30_000),
  };
}

describe("sign-in", () => {
  it("sets the cookie, gives a token for it, and ends with sign-out", async () => {
    const { email } = await member();
    const first = await signIn(` ${email.toUpperCase()} `);
    expect(first.status).toBe(200);
    expect(first.data).toEqual({ signedIn: true });
    expect(first.setCookie).toMatch(
      /^__Host-tellzm_session=[\w-]{43}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=7776000; Secure$/,
    );
    expect(first.headers["cache-control"]).toBe("no-store");
    expect(first.body).not.toContain(first.cookie);

    const bearer = await bearerFor(first.cookie);
    expect((await call("GET", "/auth/sessions", undefined, { bearer })).status).toBe(200);

    const out = await call("POST", "/auth/sign-out", {}, { cookie: first.cookie });
    expect(out.setCookie).toContain("Max-Age=0");
    expect((await call("GET", "/auth/sessions", undefined, { bearer })).status).toBe(401); // at once
    const again = await call("POST", "/auth/token", {}, { cookie: first.cookie });
    expect([again.status, again.code]).toEqual([401, "AUTH_NO_SESSION"]);
    expect(again.setCookie).toContain("Max-Age=0");
    expect((await call("POST", "/auth/sign-out", {}, {})).status).toBe(200);
  });

  it("answers the same, at the same cost, for a wrong password and for every kind of missing account", async () => {
    const known = await member();
    const removed = await member();
    await prisma.user.update({ where: { id: removed.id }, data: { deletedAt: new Date() } });
    const placeholder = await member();
    await prisma.localCredential.delete({ where: { userId: placeholder.id } });
    const real = vi.spyOn(passwords, "verifyPassword");
    const dummy = vi.spyOn(passwords, "verifyAgainstNothing");
    spies.push(real, dummy);

    const answers = [];
    for (const [i, email] of [known.email, removed.email, placeholder.email, "nobody@example.test"].entries()) {
      const password = email === known.email ? "wrong-password-1" : PASSWORD;
      const { status, body, setCookie } = await signIn(email, password, { ip: `203.0.113.${i + 1}` });
      answers.push({ status, body, setCookie });
    }
    expect(new Set(answers.map((a) => JSON.stringify(a))).size).toBe(1);
    expect(answers[0]!.status).toBe(401);
    expect(real).toHaveBeenCalledTimes(1);
    expect(dummy).toHaveBeenCalledTimes(3);
  });

  it("says busy in the same way for known and unknown accounts", async () => {
    const { email } = await member();
    const busy = () => Promise.reject(new PasswordVerifyBusyError());
    spies.push(
      vi.spyOn(passwords, "verifyPassword").mockImplementation(busy),
      vi.spyOn(passwords, "verifyAgainstNothing").mockImplementation(busy),
    );
    const answers = [await signIn(email), await signIn("nobody@example.test")];
    for (const a of answers) expect([a.status, a.code, a.headers["retry-after"]]).toEqual([503, "AUTH_BUSY", "5"]);
    expect(answers[0]!.body).toBe(answers[1]!.body);
  });

  it("stops after five tries, before any password work, and writes one line in the security log", async () => {
    const { id, email } = await member();
    for (let i = 0; i < 5; i += 1) expect((await signIn(email, "wrong-password-1")).status).toBe(401);
    const check = vi.spyOn(passwords, "verifyPassword");
    spies.push(check);
    for (let i = 0; i < 4; i += 1) {
      const blocked = await signIn(email);
      expect([blocked.status, blocked.code]).toEqual([429, "AUTH_TOO_MANY_ATTEMPTS"]);
      expect(Number(blocked.headers["retry-after"])).toBeGreaterThan(0);
    }
    expect(check).not.toHaveBeenCalled();
    expect(await prisma.securityEvent.count({ where: { subjectUserId: id } })).toBe(1);
    expect((await signIn(email, PASSWORD, { ip: "198.51.100.8" })).status).toBe(200); // elsewhere
  });

  it("renews a hash made with older parameters", async () => {
    const { id, email } = await member();
    const before = await prisma.localCredential.findUniqueOrThrow({ where: { userId: id } });
    expect((await signIn(email)).status).toBe(200);
    const after = await prisma.localCredential.findUniqueOrThrow({ where: { userId: id } });
    expect(after.passwordHash).not.toBe(before.passwordHash);
    expect(after.passwordChangedAt).toEqual(before.passwordChangedAt);
    expect((await signIn(email)).status).toBe(200);
  });

  it.each([
    ["/auth/sign-in", { email: "a@example.test", password: PASSWORD }],
    ["/auth/sign-in/second-factor", { challenge: "x", code: "1" }],
    ["/auth/token", {}],
    ["/auth/sign-out", {}],
    ["/auth/password/forgot", { email: "a@example.test" }],
    ["/auth/password/reset", { token: "x", next: NEXT }],
  ])("%s refuses another site and a form", async (url, payload) => {
    const { email } = await member();
    const { cookie, bearer } = await signedIn(email);
    for (const origin of ["https://evil.example.test", null]) {
      const refused = await call("POST", url, payload, { cookie, origin });
      expect([refused.status, refused.code]).toEqual([403, "AUTH_WRONG_ORIGIN"]);
    }
    expect((await call("POST", url, payload, { cookie, type: "text/plain" })).status).toBe(415);
    expect((await call("GET", "/auth/sessions", undefined, { bearer })).status).toBe(200); // nothing happened
  });
});

describe("second factor", () => {
  it("gives no session before the code, takes a code or recovery code once, and marks the session", async () => {
    const { email } = await member();
    const { code, recoveryCodes } = await withTwoStep(email);
    const step = await signIn(email);
    expect(step.setCookie).toBeUndefined();
    const challenge = step.data["challenge"] as string;
    const send = (value: string) => call("POST", "/auth/sign-in/second-factor", { challenge, code: value });

    const twice = await Promise.all([send(code(1)), send(code(1))]);
    expect(twice.map((r) => r.status).sort()).toEqual([200, 401]);
    const done = twice.find((r) => r.status === 200)!;
    const payload = (await bearerFor(done.cookie)).split(".")[1]!;
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString()) as { fva: number[] };
    expect(claims.fva[1]).toBeGreaterThanOrEqual(0);

    const recovery = await Promise.all([send(recoveryCodes[0]!), send(recoveryCodes[0]!)]);
    expect(recovery.map((r) => r.status).sort()).toEqual([200, 401]);
  });

  it("does not give endless tries at the code to someone who knows the password", async () => {
    const { email } = await member();
    await withTwoStep(email);
    const statuses: number[] = [];
    for (let i = 0; i < 4; i += 1) {
      const step = await signIn(email);
      statuses.push(step.status);
      if (step.status !== 200) break;
      const wrong = await call("POST", "/auth/sign-in/second-factor", { challenge: step.data["challenge"], code: "000000" });
      statuses.push(wrong.status);
    }
    expect(statuses).toEqual([200, 401, 200, 401, 200, 429, 429]);
  });

  it("refuses a challenge after the password changed, and anything that is not a challenge", async () => {
    const { id, email } = await member();
    const { code, bearer } = await withTwoStep(email);
    const challenge = (await signIn(email)).data["challenge"];
    await prisma.localCredential.update({ where: { userId: id }, data: { passwordHash: await passwords.hashPassword(NEXT) } });
    for (const value of [challenge, bearer, "x.y.z"]) {
      const refused = await call("POST", "/auth/sign-in/second-factor", { challenge: value, code: code(1) });
      expect([refused.status, refused.code]).toEqual([401, "AUTH_CHALLENGE_EXPIRED"]);
    }
    expect((await call("GET", "/auth/sessions", undefined, { bearer: challenge as string })).status).toBe(401);
  });
});

describe("password", () => {
  it("changes it, ends the other sessions, and cancels an open reset link", async () => {
    const { id, email } = await member();
    const here = await signedIn(email);
    const there = await signedIn(email, { ip: "198.51.100.8" });
    const link = await createPasswordResetLink(prisma, { userId: id, createdById: null, validForMs: HOUR });

    const weak = await call("POST", "/auth/password", { current: PASSWORD, next: "Password2031!" }, here);
    expect([weak.status, weak.code]).toEqual([422, "AUTH_PASSWORD_REJECTED"]);
    const wrong = await call("POST", "/auth/password", { current: NEXT, next: NEXT }, here);
    expect(wrong.status).toBe(401);
    expect((await call("POST", "/auth/password", { current: PASSWORD, next: NEXT }, here)).status).toBe(200);

    expect((await call("GET", "/auth/sessions", undefined, here)).data["sessions"]).toHaveLength(1);
    expect((await call("GET", "/auth/sessions", undefined, there)).status).toBe(401);
    expect((await signIn(email)).status).toBe(401);
    expect((await signIn(email, NEXT)).status).toBe(200);
    const reset = await call("POST", "/auth/password/reset", { token: link.split("token=")[1], next: "another-good-one-5" });
    expect(reset.code).toBe("AUTH_LINK_INVALID");
  });

  it("asking for the password in the settings is limited, and a correct one does not use up tries", async () => {
    const { email } = await member();
    const here = await signedIn(email);
    for (let i = 0; i < 8; i += 1) {
      expect((await call("POST", "/auth/totp/start", { password: PASSWORD }, here)).status).toBe(200);
    }
    const guesses = [];
    for (let i = 0; i < 6; i += 1) {
      guesses.push((await call("POST", "/auth/password", { current: `wrong-guess-${i}x`, next: NEXT }, here)).status);
    }
    expect(guesses).toEqual([401, 401, 401, 401, 401, 429]);
  });

  it("resets with a link once: a weak password does not use it up, two at once have one winner", async () => {
    const { id, email } = await member();
    const here = await signedIn(email);
    const workspace = await prisma.workspace.create({
      data: { name: "W", slug: `w-${id}`, company: { create: { name: "C", slug: `c-${id}` } } },
    });
    const assistant = await prisma.assistantConnection.create({
      data: {
        userId: id,
        workspaceId: workspace.id,
        oauthClientId: (await prisma.oAuthClient.create({ data: { clientId: `c-${id}`, name: "An assistant", vendor: "test", redirectUris: [] } })).id,
        accessTokenHash: `a-${id}`,
        refreshTokenHash: `r-${id}`,
        accessTokenExpiresAt: new Date(Date.now() + HOUR),
        scopes: [],
      },
    });
    const old = await createPasswordResetLink(prisma, { userId: id, createdById: null, validForMs: HOUR });
    const link = await createPasswordResetLink(prisma, { userId: id, createdById: null, validForMs: HOUR });
    expect(link).toMatch(/^https:\/\/app\.example\.test\/sign-in\/reset#token=[\w-]{43}$/);
    const use = (url: string, next = NEXT) => call("POST", "/auth/password/reset", { token: url.split("token=")[1], next });

    expect((await use(old)).code).toBe("AUTH_LINK_INVALID");
    expect((await use(link, "short")).status).toBe(422);
    const both = await Promise.all([use(link), use(link, "another-good-one-5")]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    expect(both.every((r) => r.setCookie === undefined)).toBe(true);
    expect((await call("GET", "/auth/sessions", undefined, here)).status).toBe(401);
    expect((await prisma.assistantConnection.findUniqueOrThrow({ where: { id: assistant.id } })).revokedAt).not.toBeNull();

    const expired = await createPasswordResetLink(prisma, { userId: id, createdById: null, validForMs: -1 });
    expect((await use(expired)).code).toBe("AUTH_LINK_INVALID");
  });

  it("a forgotten password: the same answer for everyone, a mail only to a member", async () => {
    const { id, email } = await member();
    const send = vi.spyOn(mail, "sendMail").mockResolvedValue("id");
    const answers = [
      await call("POST", "/auth/password/forgot", { email }),
      await call("POST", "/auth/password/forgot", { email: "nobody@example.test" }),
    ];
    expect(answers.map((a) => a.status)).toEqual([200, 200]);
    expect(answers[0]!.body).toBe(answers[1]!.body);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1), { timeout: 10_000 });
    expect(send.mock.calls[0]![0].to).toEqual([email]);
    const token = /token=([\w-]{43})/.exec(send.mock.calls[0]![0].html)![1];
    const row = await prisma.passwordReset.findFirstOrThrow({ where: { userId: id } });
    expect(JSON.stringify(row)).not.toContain(token);
    expect((await call("POST", "/auth/password/reset", { token, next: NEXT })).status).toBe(200);
  });

  it("without mail, a stranger's request does not cancel the link an admin handed over", async () => {
    vi.stubEnv("RESEND_API_KEY", "");
    const { id, email } = await member();
    const link = await createPasswordResetLink(prisma, { userId: id, createdById: null, validForMs: HOUR });
    const statuses = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await call("POST", "/auth/password/forgot", { email })).status);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    const reset = await call("POST", "/auth/password/reset", { token: link.split("token=")[1], next: NEXT });
    expect(reset.status).toBe(200);
  });
});

describe("two-step settings and sessions", () => {
  it("needs the password to start and to turn off, and says when the state does not fit", async () => {
    const { email } = await member();
    const plain = await signedIn(email);
    expect((await call("POST", "/auth/totp/start", { password: NEXT }, plain)).status).toBe(401);
    expect((await call("POST", "/auth/totp/confirm", { code: "123456" }, plain)).status).toBe(409);
    expect((await call("POST", "/auth/recovery-codes", { password: PASSWORD }, plain)).status).toBe(409);

    const on = await withTwoStep(email);
    expect((await call("POST", "/auth/totp/start", { password: PASSWORD }, on)).code).toBe("AUTH_TWO_STEP_STATE");
    const renewed = await call("POST", "/auth/recovery-codes", { password: PASSWORD }, on);
    expect(renewed.data["recoveryCodes"]).toHaveLength(10);
    const challenge = (await signIn(email)).data["challenge"];
    const old = await call("POST", "/auth/sign-in/second-factor", { challenge, code: on.recoveryCodes[0] });
    expect(old.code).toBe("AUTH_INVALID_CODE");

    expect((await call("DELETE", "/auth/totp", { password: NEXT }, on)).status).toBe(401);
    expect((await call("DELETE", "/auth/totp", { password: PASSWORD }, on)).status).toBe(200);
    expect((await signIn(email)).data).toEqual({ signedIn: true });
  });

  it("lists live sessions, ends one or all others, and never someone else's", async () => {
    const mine = await member();
    const other = await member();
    const here = await signedIn(mine.email);
    const there = await signedIn(mine.email, { ip: "198.51.100.8" });
    const stranger = await signedIn(other.email);
    const list = async () =>
      (await call("GET", "/auth/sessions", undefined, here)).data["sessions"] as Array<{ id: string; current: boolean }>;
    const before = await list();
    expect(before).toHaveLength(2);
    expect(JSON.stringify(before)).not.toMatch(/tokenHash/);
    const foreign = await prisma.localSession.findFirstOrThrow({ where: { userId: other.id } });
    expect((await call("DELETE", `/auth/sessions/${foreign.id}`, undefined, here)).status).toBe(404);
    expect((await call("GET", "/auth/sessions", undefined, stranger)).status).toBe(200);

    expect((await call("DELETE", `/auth/sessions/${before.find((s) => !s.current)!.id}`, undefined, here)).status).toBe(200);
    expect((await call("GET", "/auth/sessions", undefined, there)).status).toBe(401);
    await signedIn(mine.email, { ip: "198.51.100.9" });
    expect((await call("DELETE", "/auth/sessions", undefined, here)).data).toEqual({ ended: 1 });
    expect((await list()).map((s) => s.current)).toEqual([true]);
  });

  it.each([
    ["GET", "/auth/sessions"], ["DELETE", "/auth/sessions"], ["DELETE", "/auth/sessions/x"], ["POST", "/auth/password"],
    ["POST", "/auth/totp/start"], ["POST", "/auth/totp/confirm"], ["DELETE", "/auth/totp"], ["POST", "/auth/recovery-codes"],
  ] as const)("%s %s refuses the cookie alone and an assistant's token", async (method, url) => {
    const { id, email } = await member();
    const { cookie } = await signedIn(email);
    const payload = method === "GET" ? undefined : { password: PASSWORD };
    expect((await call(method, url, payload, { cookie })).status).toBe(401);
    expect((await call(method, url, payload, { bearer: `machine:${id}` })).status).toBe(403);
  });
});
