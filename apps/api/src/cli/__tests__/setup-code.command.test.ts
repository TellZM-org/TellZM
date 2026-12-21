import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { runCli } from "../run.js";
import { completeSetup } from "../../services/setup.service.js";
import * as passwords from "../../services/auth/password.service.js";
import { packageVersion } from "../../lib/version.js";

const PASSWORD = "correct horse battery staple";

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("APP_URL", "https://app.example.test");
  passwords.__setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
  await prisma.installationState.create({
    data: { id: 1, firstVersion: "1", currentVersion: "1", encryptionCheck: "x" },
  });
});

describe("tellzm setup-code", () => {
  it("prints a new code while setup is open and refuses when complete", async () => {
    const first = await runCli(prisma, ["setup-code"]);
    expect(first).toMatchObject({ exitCode: 0, stdout: expect.stringMatching(/-/) });

    const second = await runCli(prisma, ["setup-code"]);
    expect(second.exitCode).toBe(0);
    expect(second.stdout).not.toBe(first.stdout);

    const code = second.stdout!;
    await completeSetup(
      prisma,
      null,
      {
        code,
        name: "O",
        email: "o@example.test",
        password: PASSWORD,
        companyName: "C",
        workspaceName: "W",
      },
      { ipAddress: "198.51.100.3", userAgent: null },
    );

    const done = await runCli(prisma, ["setup-code"]);
    expect(done).toMatchObject({ exitCode: 1, stderr: expect.stringContaining("already set up") });
  });
});

describe("tellzm version", () => {
  it("prints the package version", async () => {
    const r = await runCli(prisma, ["version"]);
    expect(r).toEqual({ exitCode: 0, stdout: packageVersion() });
  });
});
