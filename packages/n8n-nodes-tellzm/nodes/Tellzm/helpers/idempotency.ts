// Deterministic idempotency key derived from the n8n execution context.
// When n8n retries a workflow execution (e.g. on a transient failure), the
// same key is produced so the platform's MCP idempotency cache returns the
// original result instead of re-executing.

import type { IExecuteFunctions } from "n8n-workflow";
import { createHash } from "node:crypto";

export function deriveIdempotencyKey(
  ctx: IExecuteFunctions,
  itemIndex: number,
  operation: string,
): string {
  const workflow = ctx.getWorkflow();
  const node = ctx.getNode();
  const executionId = ctx.getExecutionId();
  const seed = `${workflow.id ?? "wf"}|${executionId}|${node.name}|${operation}|${itemIndex}`;
  return createHash("sha256").update(seed).digest("hex").slice(0, 32);
}
