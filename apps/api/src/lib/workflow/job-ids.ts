import { createHash } from "node:crypto";

/**
 * The kinds of workflow job, each with its own id space. `rule` is a run job for a rule and an
 * event; `wire` is a run job for an app wire and an event; `email` and `webhook` are the deliveries
 * of one step; `resume` is a wait step's delayed job; `via` is a run job a `workflow.run` step enqueued.
 */
export type WorkflowJobKind = "rule" | "wire" | "email" | "webhook" | "resume" | "via";

/**
 * A deterministic BullMQ job id for a workflow job: `<kind>_<40 hex chars>`, the hash of the
 * parts. The same parts always give the same id, which is how a repeated event or a re-run of
 * one step is deduplicated by the queue.
 *
 * BullMQ 5 refuses a custom id that contains ":" unless it splits into exactly three parts, and
 * our parts (ISO timestamps, event ids) contain colons, so the parts are hashed instead of joined.
 * The NUL separator keeps `("a:b", "c")` and `("a", "b:c")` apart.
 */
export function workflowJobId(kind: WorkflowJobKind, ...parts: string[]): string {
  const digest = createHash("sha256").update(parts.join("\u0000"), "utf8").digest("hex");
  return `${kind}_${digest.slice(0, 40)}`;
}
