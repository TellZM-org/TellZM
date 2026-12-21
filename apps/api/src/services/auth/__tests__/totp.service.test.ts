import { describe, it, expect, beforeAll } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { hashPassword, __setScryptParamsForTests } from "../password.service.js";
import {
  generateTotpCodeForSecret,
  startEnrolment,
  confirmEnrolment,
  verifySecondFactor,
  disableTwoStep,
  totpAt,
} from "../totp.service.js";

const RFC_SECRET = Buffer.from("12345678901234567890", "ascii");

const RFC_VECTORS: Array<{ timeSec: number; expected: string }> = [
  { timeSec: 59, expected: "94287082" },
  { timeSec: 1_111_111_109, expected: "07081804" },
  { timeSec: 1_111_111_111, expected: "14050471" },
  { timeSec: 1_234_567_890, expected: "89005924" },
  { timeSec: 2_000_000_000, expected: "69279037" },
  { timeSec: 20_000_000_000, expected: "65353130" },
];

function decodeBase32(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of input.toUpperCase()) {
    const idx = alphabet.indexOf(ch);
    if (idx < 0) continue;
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

beforeAll(() => {
  __setScryptParamsForTests({ N: 4096, r: 8, p: 1 });
  process.env["ENCRYPTION_KEY"] ??=
    "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
});

async function seedCredential(): Promise<{ userId: string }> {
  const n = Math.random().toString(36).slice(2, 10);
  const user = await prisma.user.create({
    data: { clerkId: `local_${n}`, email: `totp-${n}@example.test`, name: "Totp Tester" },
  });
  await prisma.localCredential.create({
    data: {
      userId: user.id,
      passwordHash: await hashPassword("initial-password-12"),
    },
  });
  return { userId: user.id };
}

describe("totp.service RFC 6238 vectors", () => {
  it("matches SHA-1 appendix B test vectors", () => {
    for (const { timeSec, expected } of RFC_VECTORS) {
      expect(generateTotpCodeForSecret(RFC_SECRET, timeSec * 1000, 8)).toBe(expected);
    }
  });
});

describe("totp enrolment and verification", () => {
  it("refuses start when two-step is already enabled", async () => {
    const { userId } = await seedCredential();
    const { secretBase32 } = await startEnrolment(prisma, userId);
    const now = new Date("2026-01-01T12:00:00Z");
    const secret = decodeBase32(secretBase32);
    const code = generateTotpCodeForSecret(secret, now.getTime());
    await confirmEnrolment(prisma, userId, code, now);
    await expect(startEnrolment(prisma, userId)).rejects.toMatchObject({ code: "already_enabled" });
  });

  it("confirms enrolment and accepts a code or recovery code only once under parallel calls", async () => {
    const { userId } = await seedCredential();
    const { secretBase32 } = await startEnrolment(prisma, userId);
    const secret = decodeBase32(secretBase32);
    const now = new Date("2026-02-01T09:30:00Z");
    const code = generateTotpCodeForSecret(secret, now.getTime());
    const recoveryCodes = await confirmEnrolment(prisma, userId, code, now);
    expect(recoveryCodes).toHaveLength(10);
    expect(totpAt(secret, now.getTime()).code).toBe(code);

    const nextStep = new Date(now.getTime() + 30_000);
    const nextCode = generateTotpCodeForSecret(secret, nextStep.getTime());
    const parallelTotp = await Promise.all([
      verifySecondFactor(prisma, userId, nextCode, nextStep),
      verifySecondFactor(prisma, userId, nextCode, nextStep),
    ]);
    expect(parallelTotp.filter(Boolean).length).toBe(1);

    const recovery = recoveryCodes[0]!;
    const parallelRecovery = await Promise.all([
      verifySecondFactor(prisma, userId, recovery, nextStep),
      verifySecondFactor(prisma, userId, recovery, nextStep),
    ]);
    expect(parallelRecovery.filter(Boolean).length).toBe(1);

    const typed = recoveryCodes[1]!.replace(/-/g, "").toUpperCase();
    expect(await verifySecondFactor(prisma, userId, typed, nextStep)).toBe(true);
    expect(await verifySecondFactor(prisma, userId, recoveryCodes[1]!, nextStep)).toBe(false);

    await disableTwoStep(prisma, userId);
    const row = await prisma.localCredential.findUnique({ where: { userId } });
    expect(row?.totpEnabledAt).toBeNull();
    expect(row?.totpSecretEnc).toBeNull();
  });

  it("never leaves two-step on with a secret the person was not shown as confirmed", async () => {
    for (let round = 0; round < 8; round += 1) {
      const { userId } = await seedCredential();
      const secret = decodeBase32((await startEnrolment(prisma, userId)).secretBase32);
      const now = new Date("2026-03-01T08:00:00Z");
      const [confirmed] = await Promise.allSettled([
        confirmEnrolment(prisma, userId, generateTotpCodeForSecret(secret, now.getTime()), now),
        startEnrolment(prisma, userId),
      ]);
      const row = await prisma.localCredential.findUniqueOrThrow({ where: { userId } });
      expect(row.totpEnabledAt !== null).toBe(confirmed.status === "fulfilled");
      if (row.totpEnabledAt === null) continue;
      const later = new Date(now.getTime() + 60_000);
      const code = generateTotpCodeForSecret(secret, later.getTime());
      expect(await verifySecondFactor(prisma, userId, code, later)).toBe(true);
    }
  });
});
