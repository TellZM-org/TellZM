import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { ensureInstallationState } from "../installation-state.service.js";

const row = () => prisma.installationState.findUniqueOrThrow({ where: { id: 1 } });

beforeEach(async () => {
  await prisma.installationState.deleteMany();
  vi.stubEnv("ENCRYPTION_KEY", "a".repeat(64));
});

describe("ensureInstallationState", () => {
  it("keeps one row, the first version, and the version that runs now", async () => {
    await ensureInstallationState(prisma, "1.0.0");
    const first = await row();
    expect(first).toMatchObject({ firstVersion: "1.0.0", currentVersion: "1.0.0", setupCodeHash: null });
    await ensureInstallationState(prisma, "1.1.0");
    expect(await row()).toMatchObject({ firstVersion: "1.0.0", currentVersion: "1.1.0", encryptionCheck: first.encryptionCheck });
  });

  it("lets processes of one first start succeed together", async () => {
    await Promise.all(Array.from({ length: 8 }, () => ensureInstallationState(prisma, "1.0.0")));
    expect(await prisma.installationState.count()).toBe(1);
  });

  it("stops with another key, changes nothing, and goes on when the old key is back", async () => {
    await ensureInstallationState(prisma, "1.0.0");
    const before = await row();
    vi.stubEnv("ENCRYPTION_KEY", "b".repeat(64));
    await expect(ensureInstallationState(prisma, "1.1.0")).rejects.toThrow(/Put the old key back/);
    expect(await row()).toEqual(before);
    vi.stubEnv("ENCRYPTION_KEY", "a".repeat(64));
    await ensureInstallationState(prisma, "1.1.0");
  });

  it("does not write anything without a usable key", async () => {
    vi.stubEnv("ENCRYPTION_KEY", "");
    await expect(ensureInstallationState(prisma, "1.0.0")).rejects.toThrow(/ENCRYPTION_KEY/);
    expect(await prisma.installationState.count()).toBe(0);
  });
});
