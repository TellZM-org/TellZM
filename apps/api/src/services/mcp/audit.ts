/**
 * MCP tool invocation audit logging.
 *
 * Every tool call is recorded to `MCPToolInvocation`. Per FR-021 sensitive
 * content (task titles, descriptions, data point values) MUST NEVER be
 * logged — this module enforces an allowlist of safe parameter keys.
 */
import type { PrismaClient, Prisma } from "@prisma/client";
import { hasCapability } from "../permission-resolver.service.js";
import { canOpen, getProjectAccess, taskWhere } from "../project-access/index.js";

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

// ─── Reading the calls ───────────────────────────────────────────────────────

/**
 * Parameters that say nothing about a project. A person who does not see every project gets only these, the ids of open
 * projects and tasks, and the words of their own searches: anything else could be about a closed one.
 */
const NEUTRAL_PARAM_KEYS = new Set([
  "assigneeId", "status", "priority", "limit", "from", "to", "dueBefore", "dueAfter", "includeSubtasks", "blockType",
  "locale", "category", "layout", "tableId", "reportId", "spaceId", "routineId", "routineTaskId", "dry_run", "mode", "editMode",
]);
const OWN_WORDS = new Set(["search", "query"]);

/**
 * Calls of the assistants, newest first. The calls of other people only for somebody who may read the log of this
 * workspace. A call stays in the list; what it says about something closed is left out.
 */
export async function listInvocations(
  prisma: PrismaClient,
  { readerId, workspaceId }: { readerId: string; workspaceId: string },
  where: Omit<Prisma.MCPToolInvocationWhereInput, "workspaceId">,
  limit: number,
) {
  const onlyOwnCalls = !(await hasCapability(prisma, readerId, workspaceId, "view_audit_log"));
  const rows = await prisma.mCPToolInvocation.findMany({
    where: { AND: [where, { workspaceId, ...(onlyOwnCalls ? { userId: readerId } : {}) }] },
    orderBy: { createdAt: "desc" },
    take: limit,
    select: {
      id: true,
      connectionId: true,
      userId: true,
      assistantVendor: true,
      toolName: true,
      paramsSummary: true,
      resultStatus: true,
      errorCode: true,
      durationMs: true,
      createdAt: true,
    },
  });

  const readable = await paramsReader(prisma, readerId, workspaceId, rows.map((row) => paramsOf(row.paramsSummary)));
  const items = rows.map((row) => ({ ...row, paramsSummary: readable(paramsOf(row.paramsSummary), row.userId === readerId) }));
  return { items, onlyOwnCalls };
}

function paramsOf(summary: Prisma.JsonValue): Prisma.JsonObject {
  return summary !== null && typeof summary === "object" && !Array.isArray(summary) ? summary : {};
}

async function paramsReader(prisma: PrismaClient, readerId: string, workspaceId: string, calls: Prisma.JsonObject[]) {
  const access = await getProjectAccess(prisma, readerId, workspaceId);
  if (access.all) return (params: Prisma.JsonObject) => params;
  const taskIds = calls.flatMap((params) => [params.taskId, params.parentTaskId]).filter((id) => typeof id === "string");
  const tasks = await prisma.task.findMany({ where: taskWhere(access, { assigned: true }, { id: { in: taskIds } }), select: { id: true } });
  const openTasks = new Set(tasks.map((task) => task.id));

  const isOpen = (key: string, value: Prisma.JsonValue | undefined) =>
    typeof value === "string" &&
    ((key === "projectId" && canOpen(access, { projectId: value })) || ((key === "taskId" || key === "parentTaskId") && openTasks.has(value)));
  return (params: Prisma.JsonObject, own: boolean): Prisma.JsonObject =>
    Object.fromEntries(
      Object.entries(params).filter(([key, value]) => NEUTRAL_PARAM_KEYS.has(key) || (own && OWN_WORDS.has(key)) || isOpen(key, value)),
    );
}
