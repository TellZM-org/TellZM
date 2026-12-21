import { Queue } from "bullmq";
import type { DuplicateRequest, JobState } from "./types.js";

const connectionUrl = process.env["REDIS_URL"];
if (!connectionUrl) {
  // Lazy import path — the queue may be referenced from code paths that
  // never enqueue (tests, scripts). Defer the actual connection until
  // .add() / .getJob() is called. BullMQ throws on first use if the URL
  // is missing, which is the right failure mode.
}

export const workspaceDuplicationQueue = new Queue<DuplicateRequest, JobState>(
  "workspace-duplication",
  { connection: { url: connectionUrl ?? "redis://localhost:6379" } },
);
