/**
 * BullMQ worker for the workspace-duplication queue. Imports the cloner
 * registry by side-effect (`register-cloners.js`) so every cloner self-pushes
 * into the `cloners` array before runDuplication uses it.
 */
import { PrismaClient } from "@prisma/client";
import type { DuplicateRequest, JobState } from "../services/workspace-duplication/types.js";
import { runDuplication } from "../services/workspace-duplication/run.js";
import { createWorker } from "../lib/worker-factory.js";
import "../services/workspace-duplication/register-cloners.js";

const prisma = new PrismaClient();
const url = process.env["REDIS_URL"];

if (url) {
  // Failure reporting + shutdown registration live in the worker factory
  // (T101); the REDIS_URL gate is this worker's own boot contract (no Redis
  // configured → no duplication worker).
  createWorker<DuplicateRequest, JobState>(
    "workspace-duplication",
    async (job) => runDuplication(prisma, job),
  );
  // eslint-disable-next-line no-console
  console.log("[workspace-duplication] worker ready");
}
