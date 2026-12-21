import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { communityAuth } from "../../edition/community/auth.js";
import { resetEditionForTests, setEditionPorts } from "../../edition/registry.js";
import { __resetAttemptLimitMemoryForTests } from "../auth/attempt-limit.service.js";
import * as passwords from "../auth/password.service.js";
import * as sessionService from "../auth/session.service.js";
import { signIn } from "../auth/sign-in.service.js";
import { SETUP_CODE_INVALID } from "@axon/shared-types";
import { completeSetup } from "../setup.service.js";
import { isSetupRequired, normalizeSetupCode, openSetup, rotateSetupCode } from "../setup-code.service.js";

const PASSWORD = "correct horse battery staple";
const IP = "198.51.100.11";
const IP_OTHER = "198.51.100.12";

async function seedInstallationState() {
  await prisma.installationState.create({
    data: {
      id: 1,
      firstVersion: "1.0.0",
      currentVersion: "1.0.0",
      encryptionCheck: "cipher-text",
    },
  });
}

async function freshCode(): Promise<string> {
  const r = await rotateSetupCode(prisma);
  if ("done" in r) throw new Error("setup should be open");
  return r.code;
}

const setupBody = (code: string, overrides: Partial<Record<string, string>> = {}) => ({
  code,
  name: "Owner Person",
  email: "owner@example.test",
  password: PASSWORD,
  companyName: "Acme Org",
  workspaceName: "Main Team",
  ...overrides,
});

beforeEach(async () => {
  await resetDb();
  await prisma.oAuthClient.deleteMany({});
  vi.stubEnv("APP_URL", "https://app.example.test");
  vi.stubEnv("ENCRYPTION_KEY", "0123456789abcdef".repeat(4));
  vi.stubEnv("AUTH_SECRET", "test-auth-secret-at-least-32-characters-long");
  passwords.__setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
  __resetAttemptLimitMemoryForTests();
  resetEditionForTests();
  setEditionPorts({ auth: communityAuth }, "community");
  await seedInstallationState();
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("first-time setup", () => {
  it("completes setup, signs in with the same password, and lists workspaces", async () => {
    const code = await freshCode();
    const done = await completeSetup(prisma, null, setupBody(code), { ipAddress: IP, userAgent: "vitest" });
    const first = await prisma.workspace.findFirstOrThrow({ where: { isPersonal: false } });
    expect(done).toMatchObject({ ok: true, slug: first.slug });

    expect(await prisma.company.count()).toBe(1);
    expect(await prisma.user.count()).toBe(1);
    const owner = await prisma.user.findFirstOrThrow();
    expect(owner.isSystemAdmin).toBe(true);
    expect(await prisma.workspace.count()).toBe(2);
    expect(await prisma.localCredential.count()).toBe(1);
    expect(await prisma.installationState.findUniqueOrThrow({ where: { id: 1 } })).toMatchObject({
      setupCompletedAt: expect.any(Date),
      setupCodeHash: null,
    });
    expect(await prisma.securityEvent.count({ where: { type: "setup_completed" } })).toBe(1);

    const again = await completeSetup(prisma, null, setupBody(code), { ipAddress: IP, userAgent: "vitest" });
    expect(again).toMatchObject({ error: "NOT_FOUND" });

    const sign = await signIn(prisma, null, {
      email: "owner@example.test",
      password: PASSWORD,
      ipAddress: IP,
      userAgent: "vitest",
    });
    expect(sign).toMatchObject({ data: { kind: "session", sessionToken: expect.any(String) } });

    const workspaces = await prisma.workspaceMember.findMany({
      where: { userId: owner.id, isActive: true },
      include: { workspace: true },
    });
    expect(workspaces).toHaveLength(2);
    expect(workspaces.some((m) => m.workspace.isPersonal)).toBe(true);
    expect(workspaces.some((m) => !m.workspace.isPersonal)).toBe(true);

    // The page gallery has templates, and no category that is empty.
    const categories = await prisma.pageTemplateCategory.findMany({ select: { _count: { select: { templates: true } } } });
    expect(categories.length).toBeGreaterThan(0);
    expect(categories.every((category) => category._count.templates > 0)).toBe(true);
  });

  it("rejects a wrong code and accepts normalised typing", async () => {
    const code = await freshCode();
    const wrong = await completeSetup(prisma, null, setupBody("aaaa-bbbb-cccc-dddd-eeee"), {
      ipAddress: IP,
      userAgent: null,
    });
    expect(wrong).toMatchObject({ error: SETUP_CODE_INVALID });
    expect(await prisma.company.count()).toBe(0);

    const spaced = await completeSetup(
      prisma,
      null,
      setupBody(code.toUpperCase().replace(/-/g, "  ")),
      { ipAddress: IP, userAgent: null },
    );
    expect(spaced).toMatchObject({ ok: true });
  });

  it("limits tries per address but allows another address", async () => {
    const code = await freshCode();
    for (let i = 0; i < 10; i++) {
      const r = await completeSetup(prisma, null, setupBody("wrong-code-aaaa-bbbb-cccc"), {
        ipAddress: IP,
        userAgent: null,
      });
      expect(r).toMatchObject({ error: SETUP_CODE_INVALID });
    }
    const blocked = await completeSetup(prisma, null, setupBody(code), { ipAddress: IP, userAgent: null });
    expect(blocked).toMatchObject({ error: "AUTH_TOO_MANY_ATTEMPTS" });
    expect(await prisma.company.count()).toBe(0);

    const ok = await completeSetup(prisma, null, setupBody(code), { ipAddress: IP_OTHER, userAgent: null });
    expect(ok).toMatchObject({ ok: true });
  });

  it("leaves setup open when the password is refused", async () => {
    const code = await freshCode();
    const weak = await completeSetup(prisma, null, setupBody(code, { password: "short" }), {
      ipAddress: IP,
      userAgent: null,
    });
    expect(weak).toMatchObject({ error: "AUTH_PASSWORD_REJECTED" });
    expect(await prisma.user.count()).toBe(0);
    const ok = await completeSetup(prisma, null, setupBody(code), { ipAddress: IP, userAgent: null });
    expect(ok).toMatchObject({ ok: true });
  });

  it("lets only one person finish when two try at once", async () => {
    const code = await freshCode();
    const [a, b] = await Promise.all([
      completeSetup(prisma, null, setupBody(code), { ipAddress: IP, userAgent: "a" }),
      completeSetup(prisma, null, setupBody(code), { ipAddress: IP_OTHER, userAgent: "b" }),
    ]);
    const wins = [a, b].filter((r) => "ok" in r && r.ok);
    const losses = [a, b].filter((r) => !("ok" in r && r.ok));
    expect(wins).toHaveLength(1);
    expect(losses).toHaveLength(1);
    expect(await prisma.company.count()).toBe(1);
    expect(await prisma.user.count()).toBe(1);
  });

  it("rolls back everything when the last step fails", async () => {
    const code = await freshCode();
    const spy = vi.spyOn(sessionService, "createSession").mockRejectedValueOnce(new Error("session failed"));
    await expect(completeSetup(prisma, null, setupBody(code), { ipAddress: IP, userAgent: null })).rejects.toThrow(
      "session failed",
    );
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.company.count()).toBe(0);
    spy.mockRestore();
    const ok = await completeSetup(prisma, null, setupBody(code), { ipAddress: IP, userAgent: null });
    expect(ok).toMatchObject({ ok: true });
  });

  it("accepts names without Latin letters", async () => {
    const code = await freshCode();
    const done = await completeSetup(
      prisma,
      null,
      setupBody(code, { name: "مالك", companyName: "شركة", workspaceName: "مساحة" }),
      { ipAddress: IP, userAgent: null },
    );
    expect(done).toMatchObject({ ok: true, slug: expect.stringMatching(/^workspace-[0-9a-f]{6}$/) });
    const company = await prisma.company.findFirstOrThrow();
    expect(company).toMatchObject({ name: "شركة", slug: expect.stringMatching(/^company-[0-9a-f]{6}$/) });
  });

  it("closes legacy databases that already have a company", async () => {
    await prisma.company.create({
      data: {
        name: "Legacy",
        slug: `legacy-${Date.now()}`,
        effectivePlanKey: "FREE",
        effectivePlanSource: "FREE",
        billingState: "OK",
      },
    });
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((line: string) => {
      logs.push(line);
    });
    await openSetup(prisma);
    logSpy.mockRestore();
    expect(await isSetupRequired(prisma)).toBe(false);
    expect(await prisma.installationState.findUniqueOrThrow({ where: { id: 1 } })).toMatchObject({
      setupCompletedAt: expect.any(Date),
      setupCodeHash: null,
    });
    expect(logs.join("\n")).not.toMatch(/setup code/i);
    const rotated = await rotateSetupCode(prisma);
    expect(rotated).toEqual({ done: true });
  });

  it("stays closed after the only company was deleted", async () => {
    await completeSetup(prisma, null, setupBody(await freshCode()), { ipAddress: IP, userAgent: null });
    await prisma.company.updateMany({ data: { deletedAt: new Date() } });
    await prisma.installationState.update({ where: { id: 1 }, data: { setupCompletedAt: null } });
    expect(await isSetupRequired(prisma)).toBe(false);
  });

  it("prints the address and the code once at the start, and leaves a switched-off assistant off", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await openSetup(prisma);
    expect(await prisma.oAuthClient.count({ where: { isEnabled: true } })).toBe(2);
    await prisma.oAuthClient.updateMany({ where: { vendor: "claude" }, data: { isEnabled: false } });
    await openSetup(prisma);
    const printed = log.mock.calls.map((call) => String(call[0]));
    log.mockRestore();
    expect(await prisma.oAuthClient.count({ where: { isEnabled: true } })).toBe(1);
    expect(printed).toHaveLength(2);
    expect(printed[1]).toContain("https://app.example.test/setup");
    const code = /Setup code: (\S+)/.exec(printed[1]!)![1]!;
    expect(await completeSetup(prisma, null, setupBody(code), { ipAddress: IP, userAgent: null })).toMatchObject({ ok: true });
  });

  it("keeps only the newest code after two starts", async () => {
    const first = await rotateSetupCode(prisma);
    const second = await rotateSetupCode(prisma);
    if ("done" in first || "done" in second) throw new Error("expected open");
    expect(normalizeSetupCode(first.code)).not.toBe(normalizeSetupCode(second.code));
    const stale = await completeSetup(prisma, null, setupBody(first.code), { ipAddress: IP, userAgent: null });
    expect(stale).toMatchObject({ error: SETUP_CODE_INVALID });
    const ok = await completeSetup(prisma, null, setupBody(second.code), { ipAddress: IP, userAgent: null });
    expect(ok).toMatchObject({ ok: true });
  });
});
