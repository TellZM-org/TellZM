/**
 * Workflow job ids (delta 06e point 2). BullMQ 5 refuses a custom id that contains ":" unless
 * it splits into exactly three parts ("Custom Id cannot contain :"), so the ids are hashed.
 * The acceptance is proved against a real Queue in the test Redis, not by re-implementing the
 * check. The Redis URL comes from REDIS_URL only: tests must not fall back to localhost.
 */
import { describe, it, expect, afterAll } from "vitest";
import { Queue } from "bullmq";
import { workflowJobId, type WorkflowJobKind } from "../job-ids.js";

const KINDS: WorkflowJobKind[] = ["rule", "email", "webhook", "resume", "via"];

function redisConnection(): { host: string; port: number; username?: string; password?: string } {
  const url = process.env["REDIS_URL"];
  if (!url) throw new Error("REDIS_URL must be set for the workflow job id test");
  const parsed = new URL(url);
  return {
    host: parsed.hostname,
    port: Number(parsed.port) || 6379,
    username: parsed.username || undefined,
    password: parsed.password || undefined,
  };
}

// A queue of its own, so the probe jobs never reach a real workflow queue.
const queue = new Queue(`job-ids-test-${process.pid}`, { connection: redisConnection() });

afterAll(async () => {
  await queue.obliterate({ force: true });
  await queue.close();
});

describe("workflowJobId", () => {
  it.each(KINDS)("the %s id has no colon and is the kind, an underscore, and 40 hex characters", (kind) => {
    const id = workflowJobId(kind, "rule-1", "2026-12-17T10:00:00.000Z");

    expect(id).not.toContain(":");
    expect(id).toMatch(new RegExp(`^${kind}_[0-9a-f]{40}$`));
  });

  it("the same parts always give the same id", () => {
    expect(workflowJobId("rule", "r1", "e1")).toBe(workflowJobId("rule", "r1", "e1"));
  });

  it("different kinds with the same parts give different ids", () => {
    expect(workflowJobId("email", "r1", "e1")).not.toBe(workflowJobId("webhook", "r1", "e1"));
  });

  it("the parts are separated, so a colon or a split in a different place does not collide", () => {
    expect(workflowJobId("rule", "a:b", "c")).not.toBe(workflowJobId("rule", "a", "b:c"));
    expect(workflowJobId("rule", "ab", "c")).not.toBe(workflowJobId("rule", "a", "bc"));
  });

  it.each(KINDS)("BullMQ accepts a real %s job under its id", async (kind) => {
    const id = workflowJobId(kind, "rule:with:colons", "2026-12-17T10:00:00Z");

    const job = await queue.add("probe", {}, { jobId: id });

    expect(job.id).toBe(id);
  });

  it("the queue drops a second job with the same id (the dedupe the contract relies on)", async () => {
    const id = workflowJobId("rule", "dedupe-rule", "dedupe-event");

    const first = await queue.add("probe", { n: 1 }, { jobId: id });
    const second = await queue.add("probe", { n: 2 }, { jobId: id });

    expect(second.id).toBe(first.id);
    expect((await queue.getJob(id))?.data).toEqual({ n: 1 });
  });

  it("control: BullMQ does refuse the colon-joined form the ids replaced", async () => {
    await expect(queue.add("probe", {}, { jobId: "wf:rule-1:2026-12-17T10:00:00Z" })).rejects.toThrow(
      "Custom Id cannot contain :",
    );
  });
});
