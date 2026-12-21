/**
 * The code that opens the first setup of an installation (spec 081, FR-015). Apart from setup.service.ts
 * because the `tellzm` command uses it and must not load the job queues.
 */
import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import type { Prisma, PrismaClient } from "@prisma/client";
import { appUrl } from "../lib/public-urls.js";
import { addBuiltInOAuthClients } from "./oauth/seed-oauth-clients.service.js";

/** InstallationState has this one row. */
export const INSTALLATION_ROW_ID = 1;
const SETUP_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz";
const CODE_LENGTH = 20;
const GROUP_SIZE = 5;

export function normalizeSetupCode(raw: string): string {
  return raw.replace(/[\s-]+/g, "").toLowerCase();
}

function hashSetupCode(normalized: string): string {
  return createHash("sha256").update(normalized, "utf8").digest("hex");
}

export function codesMatch(storedHash: string | null | undefined, normalized: string): boolean {
  if (!storedHash || !normalized) return false;
  const attempt = Buffer.from(hashSetupCode(normalized), "hex");
  const expected = Buffer.from(storedHash, "hex");
  if (attempt.length !== expected.length) return false;
  return timingSafeEqual(attempt, expected);
}

function generateSetupCode(): { display: string; normalized: string } {
  const chars: string[] = [];
  for (let i = 0; i < CODE_LENGTH; i++) {
    chars.push(SETUP_ALPHABET[randomInt(SETUP_ALPHABET.length)]!);
  }
  const normalized = chars.join("");
  const display = normalized.match(new RegExp(`.{1,${GROUP_SIZE}}`, "g"))!.join("-");
  return { display, normalized };
}

/** Deleted ones count too: an installation that once had a company never opens again. */
export async function hasCompany(db: Prisma.TransactionClient): Promise<boolean> {
  return (await db.company.findFirst({ select: { id: true } })) !== null;
}

/** Setup is open only while setupCompletedAt is null and no company exists yet. */
export async function isSetupRequired(db: PrismaClient): Promise<boolean> {
  const row = await db.installationState.findUnique({ where: { id: INSTALLATION_ROW_ID } });
  if (!row || row.setupCompletedAt) return false;
  return !(await hasCompany(db));
}

async function closeLegacySetupIfNeeded(db: PrismaClient): Promise<void> {
  const row = await db.installationState.findUnique({ where: { id: INSTALLATION_ROW_ID } });
  if (!row || row.setupCompletedAt) return;
  if (!(await hasCompany(db))) return;
  await db.installationState.update({
    where: { id: INSTALLATION_ROW_ID },
    data: { setupCompletedAt: new Date(), setupCodeHash: null },
  });
}

/** Makes a new setup code while setup is open. Only its hash is kept, so the one before stops working. */
export async function rotateSetupCode(db: PrismaClient): Promise<{ code: string } | { done: true }> {
  await closeLegacySetupIfNeeded(db);
  if (!(await isSetupRequired(db))) return { done: true };
  const { display, normalized } = generateSetupCode();
  await db.installationState.update({
    where: { id: INSTALLATION_ROW_ID },
    data: { setupCodeHash: hashSetupCode(normalized) },
  });
  return { code: display };
}

/** At every start of an installation, once its InstallationState row is there. */
export async function openSetup(db: PrismaClient): Promise<void> {
  await addBuiltInOAuthClients(db);
  const result = await rotateSetupCode(db);
  if ("done" in result) return;
  const line = "=".repeat(64);
  console.log(
    `\n${line}\n  TellZM is ready to be set up. Open ${appUrl()}/setup\n\n  Setup code: ${result.code}\n\n` +
      `  Each start makes a new code; the ones before stop working.\n${line}\n`,
  );
}
