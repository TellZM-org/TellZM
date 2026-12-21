/**
 * MCP tool invocation audit logging.
 *
 * Every tool call is recorded to `MCPToolInvocation`. Per FR-021 sensitive
 * content (task titles, descriptions, data point values) MUST NEVER be
 * logged — this module enforces an allowlist of safe parameter keys.
 */
import type { PrismaClient, Prisma } from "@prisma/client";

const SAFE_PARAM_KEYS = new Set([
  "projectId",
  "taskId",
  "routineId",
  "routineTaskId",
  "runId",
  "sectionId",
  "subSectionId",
  "parentTaskId",
  "assigneeId",
  "status",
  "priority",
  "limit",
  "cursor",
  "from",
  "to",
  "dueBefore",
  "dueAfter",
  "includeSubtasks",
  "search",
  "pageId",
  "blockId",
  "templateId",
  "blockType",
  "commentId",
  "query",
  "locale",
  "category",
  "layout",
  "tableId",
  "reportId",
  "spaceId",
  "dry_run",
  "idempotency_key",
  "mode",
  "afterBlockId",
  "editMode",
  "routineId",
]);

export function scrubParams(params: unknown): Record<string, unknown> {
  if (!params || typeof params !== "object") return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(params as Record<string, unknown>)) {
    if (!SAFE_PARAM_KEYS.has(k)) continue;
    // Only scalar values; skip any nested objects to avoid accidental leakage.
    if (
      v === null ||
      typeof v === "string" ||
      typeof v === "number" ||
      typeof v === "boolean"
    ) {
      out[k] = v;
    }
  }
  return out;
}

export type InvocationRecord = {
  connectionId: string;
  userId: string;
  workspaceId: string;
  assistantVendor: string;
  toolName: string;
  params: unknown;
  resultStatus: "ok" | "error" | "forbidden" | "rate_limited" | "insufficient_scope";
  errorCode?: string;
  durationMs: number;
};

export async function recordInvocation(
  prisma: PrismaClient,
  rec: InvocationRecord,
): Promise<void> {
  try {
    await prisma.mCPToolInvocation.create({
      data: {
        connectionId: rec.connectionId,
        userId: rec.userId,
        workspaceId: rec.workspaceId,
        assistantVendor: rec.assistantVendor,
        toolName: rec.toolName,
        paramsSummary: scrubParams(rec.params) as Prisma.InputJsonValue,
        resultStatus: rec.resultStatus,
        errorCode: rec.errorCode ?? null,
        durationMs: rec.durationMs,
      },
    });
  } catch (err) {
    // Audit failure MUST NOT cascade into client-visible errors.
    // eslint-disable-next-line no-console
    console.warn("MCP audit write failed", { tool: rec.toolName, err });
  }
}
