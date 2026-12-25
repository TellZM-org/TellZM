/**
 * Built-in sign-in retention (spec 081): security events, ended sessions and
 * finished password resets.
 */
import { prisma } from "@axon/db";
import { createWorker } from "../lib/worker-factory.js";
import { runAuthCleanupSweep, type AuthCleanupCounts } from "../services/auth/auth-cleanup.service.js";

export async function runAuthCleanupSweepNow(): Promise<AuthCleanupCounts> {
  const result = await runAuthCleanupSweep(prisma);
  if (result.securityEvents + result.sessions + result.passwordResets > 0) {
    // eslint-disable-next-line no-console
    console.log("[auth-cleanup] swept:", result);
  }
  return result;
}

const worker = createWorker("auth-cleanup", async () => runAuthCleanupSweepNow());

// The schedule stands in lib/schedules.ts.

export default worker;