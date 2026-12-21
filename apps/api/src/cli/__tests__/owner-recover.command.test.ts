import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { communityAuth } from "../../edition/community/auth.js";
import { resetEditionForTests, setEditionPorts } from "../../edition/registry.js";
import * as passwords from "../../services/auth/password.service.js";
import { resetPassword } from "../../services/auth/password-change.service.js";
import { createSession } from "../../services/auth/session.service.js";
import { runCli } from "../run.js";

const run = (...args: string[]) => runCli(prisma, ["owner-recover", ...args]);

let n = 0;
async function person(role: "OWNER" | "ADMIN" | "MEMBER", companyId: string, isActive = true) {
  n += 1;
  const email = `person-${n}@example.test`;
  const user = await prisma.user.create({ data: { clerkId: `local_${n}`, email, name: "P" } });
  await prisma.companyMember.create({ data: { companyId, userId: user.id, role, isActive } });
  return user;
}
async function company() {
  n += 1;
  return prisma.company.create({ data: { name: `Company ${n}`, slug: `company-${n}` } });
}
async function roleOf(userId: string) {
  return (await prisma.companyMember.findFirstOrThrow({ where: { userId } })).role;
}

beforeEach(async () => {
  await resetDb();
  await prisma.company.deleteMany();
  await prisma.securityEvent.deleteMany();
  vi.stubEnv("APP_URL", "https://app.example.test");
  resetEditionForTests();
  setEditionPorts({ auth: communityAuth }, "community");
  passwords.__setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
});

describe("tellzm", () => {
  it("explains itself, and answers 2 to a wrong call", async () => {
    expect(await runCli(prisma, ["--help"])).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("owner-recover") });
    expect(await run("--help")).toMatchObject({ exitCode: 0, stdout: expect.stringContaining("--make-owner") });
    for (const argv of [[], ["nonsense"], ["constructor"], ["owner-recover"], ["owner-recover", "--nope"], ["owner-recover", "--email"]]) {
      const r = await runCli(prisma, argv);
      expect(r.exitCode, argv.join(" ")).toBe(2);
      expect(r.stdout).toBeUndefined();
      expect(r.stderr).toContain("Usage:");
    }
  });
});

describe("tellzm owner-recover", () => {
  it("prints only a working link, ends sessions, turns two-step off and leaves a trace", async () => {
    const owner = await person("OWNER", (await company()).id);
    await prisma.localCredential.create({
      data: {
        userId: owner.id,
        passwordHash: await passwords.hashPassword("the old password 1"),
        totpSecretEnc: "x",
        totpEnabledAt: new Date(),
      },
    });
    await prisma.recoveryCode.create({ data: { userId: owner.id, codeHash: "h" } });
    await createSession(prisma, { userId: owner.id, secondFactorAt: new Date(), userAgent: null, ipAddress: null });

    const r = await run("--email", `  ${owner.email.toUpperCase()} `);
    expect(r).toMatchObject({ exitCode: 0 });
    expect(r.stdout).toMatch(/^https:\/\/app\.example\.test\/sign-in\/reset#token=[\w-]{43}$/);
    expect(r.stderr).not.toContain(r.stdout!);

    const credential = await prisma.localCredential.findUniqueOrThrow({ where: { userId: owner.id } });
    expect(credential).toMatchObject({ totpSecretEnc: null, totpEnabledAt: null });
    expect(await prisma.recoveryCode.count({ where: { userId: owner.id } })).toBe(0);
    expect(await prisma.localSession.count({ where: { userId: owner.id, endedAt: null } })).toBe(0);
    expect(await prisma.securityEvent.findMany()).toMatchObject([
      { type: "owner_restored_from_server", actorId: null, subjectUserId: owner.id },
    ]);

    const token = r.stdout!.split("#token=")[1]!;
    const reset = await resetPassword(prisma, null, { token, next: "a brand new password", ipAddress: "203.0.113.5" });
    expect(reset).toEqual({ data: { changed: true } });
  });

  it("works for an owner who never had a password here", async () => {
    const owner = await person("OWNER", (await company()).id);
    const token = (await run("--email", owner.email)).stdout!.split("#token=")[1]!;
    await resetPassword(prisma, null, { token, next: "a brand new password", ipAddress: "203.0.113.5" });
    const credential = await prisma.localCredential.findUniqueOrThrow({ where: { userId: owner.id } });
    expect(await passwords.verifyPassword("a brand new password", credential.passwordHash)).toBeTruthy();
  });

  it("refuses a person who is no owner, and makes one only when asked", async () => {
    const { id, name } = await company();
    const owner = await person("OWNER", id);
    const member = await person("MEMBER", id);
    const refused = await run("--email", member.email);
    expect(refused).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("--make-owner") });
    expect(refused.stdout).toBeUndefined();
    expect(await prisma.passwordReset.count()).toBe(0);

    const made = await run("--email", member.email, "--make-owner");
    expect(made).toMatchObject({ exitCode: 0, stderr: expect.stringContaining(name) });
    expect(await roleOf(member.id)).toBe("OWNER");
    expect(await roleOf(owner.id)).toBe("OWNER");
  });

  it("asks which company when there are several", async () => {
    const first = await company();
    const second = await company();
    const member = await person("MEMBER", first.id);
    await prisma.companyMember.create({ data: { companyId: second.id, userId: member.id, role: "MEMBER", isActive: true } });
    expect(await run("--email", member.email, "--make-owner")).toMatchObject({
      exitCode: 1,
      stderr: expect.stringContaining("--company"),
    });
    expect(await run("--email", member.email, "--make-owner", "--company", second.slug)).toMatchObject({ exitCode: 0 });
    const roles = await prisma.companyMember.findMany({ where: { userId: member.id, role: "OWNER" } });
    expect(roles.map((r) => r.companyId)).toEqual([second.id]);
  });

  it("does nothing for an unknown, switched-off or removed person", async () => {
    const { id } = await company();
    const off = await person("OWNER", id, false);
    const gone = await person("OWNER", id);
    await prisma.user.update({ where: { id: gone.id }, data: { deletedAt: new Date() } });
    for (const email of ["nobody@example.test", off.email, gone.email]) {
      expect(await run("--email", email, "--make-owner")).toMatchObject({ exitCode: 1 });
    }
    expect(await prisma.passwordReset.count()).toBe(0);
    expect(await prisma.securityEvent.count()).toBe(0);
  });

  it("refuses when sign-in belongs to another service", async () => {
    const owner = await person("OWNER", (await company()).id);
    setEditionPorts({ auth: { ...communityAuth, localAccounts: false } }, "cloud");
    expect(await run("--email", owner.email)).toMatchObject({ exitCode: 1 });
    expect(await prisma.passwordReset.count()).toBe(0);
  });
});
