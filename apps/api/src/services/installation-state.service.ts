import type { PrismaClient } from "@prisma/client";
import { prisma } from "@axon/db";
import { decryptString, encryptString } from "../lib/crypto.js";
import { packageVersion } from "../lib/version.js";
import { openSetup } from "./setup-code.service.js";

const ROW_ID = 1;
const KNOWN_TEXT = "tellzm-installation-encryption-check-v1";

function opensWith(encrypted: string, key: string): boolean {
  try {
    return decryptString(encrypted, key) === KNOWN_TEXT;
  } catch {
    return false;
  }
}

/**
 * The single row about this installation. A known text, encrypted at the first start, tells at
 * every later start whether ENCRYPTION_KEY is still the same: with another key every stored
 * credential would be unreadable, and new ones would be written with the wrong key.
 */
export async function ensureInstallationState(db: PrismaClient, version: string): Promise<void> {
  const key = process.env["ENCRYPTION_KEY"] ?? "";
  // Not an upsert: two processes of one first start must both succeed, and one of them wins.
  await db.installationState.createMany({
    data: [{ id: ROW_ID, firstVersion: version, currentVersion: version, encryptionCheck: encryptString(KNOWN_TEXT, key) }],
    skipDuplicates: true,
  });
  const row = await db.installationState.findUniqueOrThrow({ where: { id: ROW_ID } });
  if (!opensWith(row.encryptionCheck, key)) {
    throw new Error(
      "ENCRYPTION_KEY is not the key this database was set up with. Put the old key back (it is in the settings file of your backup) and start again.",
    );
  }
  if (row.currentVersion !== version) {
    await db.installationState.update({ where: { id: ROW_ID }, data: { currentVersion: version } });
  }
}

/** At the start of the program: without a right key nothing may run, so the process ends here. */
export async function checkInstallation(): Promise<void> {
  try {
    await ensureInstallationState(prisma, packageVersion());
    await openSetup(prisma);
  } catch (err) {
    console.error(`TellZM cannot start. ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
