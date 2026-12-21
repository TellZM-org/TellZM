/**
 * Built-in sign-in retention (spec 081): security events, ended sessions and
 * finished password resets.
 */
import { prisma } from "@axon/db";
import { fireAndForget } from "../lib/fire-and-forget.js";
import { authCleanupQueue } from "../lib/queues.js";
import { createWorker } from "../lib/worker-factory.js";
import { runAuthCleanupSweep, type AuthCleanupCounts } from "../services/auth/auth-cleanup.service.js";

const REPEAT_EVERY_MS = 24 * 60 * 60 * 1000;

export async function runAuthCleanupSweepNow(): Promise<AuthCleanupCounts> {
  const result = await runAuthCleanupSweep(prisma);
  if (result.securityEvents + result.sessions + result.passwordResets > 0) {
    // eslint-disable-next-line no-console
    console.log("[auth-cleanup] swept:", result);
  }
  return result;
}

const worker = createWorker("auth-cleanup", async () => runAuthCleanupSweepNow());

fireAndForget(
  authCleanupQueue.add(
    "auth-cleanup-daily",
    { kind: "sweep" },
    {
      jobId: "auth-cleanup-daily",
      repeat: { every: REPEAT_EVERY_MS },
      removeOnComplete: 100,
      removeOnFail: 100,
    },
  ),
  "auth-cleanup:boot-schedule",
);

export default worker;