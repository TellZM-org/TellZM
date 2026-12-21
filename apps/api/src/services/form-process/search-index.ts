/**
 * search-index.ts — maintains FormProcessInstance.activeAssigneeIds and
 * .searchBlob. Called by the engine after every nodeStates write. Out-of-band
 * rebuild (no transaction) — the engine doesn't run its writes inside a
 * Prisma.$transaction either, and a brief inconsistency window between the
 * core update and the index refresh is acceptable (search is eventually
 * consistent, same as Task.title).
 */
import type { PrismaClient } from "@prisma/client";
import type { NodeState } from "@axon/shared-types";

type RefreshInput = {
  instanceId: string;
};

/**
 * Recompute activeAssigneeIds and searchBlob from current row state and write
 * them in a single update. Reads:
 *   - the instance (for nodeStates, masterRecordId, templateId)
 *   - the template (for name, nameAr)
 *   - the master record (for sourceEntityName)
 *   - the assignee Users (for display names → blob)
 *   - every FormSubmission referenced in nodeStates (for value strings → blob)
 * Writes one UPDATE.
 */
export async function refreshIndexColumns(
  prisma: PrismaClient,
  { instanceId }: RefreshInput,
): Promise<void> {
  const instance = await prisma.formProcessInstance.findUnique({
    where: { id: instanceId },
    select: {
      nodeStates: true,
      masterRecordId: true,
      templateId: true,
    },
  });
  if (!instance) return;

  const nodeStates = (instance.nodeStates as unknown as NodeState[]) ?? [];

  // 1. activeAssigneeIds — deduped list of assignees on currently-active nodes
  const activeAssigneeIds = Array.from(
    new Set(
      nodeStates
        .filter((s) => s.status === "active" && s.assigneeId)
        .map((s) => s.assigneeId as string),
    ),
  );

  // 2. Gather all submissionIds referenced by completed nodes. Filter the
  //    "trigger" sentinel — those values are on the master record already and
  //    don't have a FormSubmission row.
  const submissionIds = nodeStates
    .flatMap((s) => s.submissions ?? [])
    .map((sub) => sub.submissionId)
    .filter((id) => id && id !== "trigger");

  const [template, masterRecord, assignees, submissions] = await Promise.all([
    prisma.formProcessTemplate.findUnique({
      where: { id: instance.templateId },
      select: { name: true, nameAr: true },
    }),
    prisma.baseRecord.findUnique({
      where: { id: instance.masterRecordId },
      select: { sourceEntityName: true, values: true },
    }),
    activeAssigneeIds.length > 0
      ? prisma.user.findMany({
          where: { id: { in: activeAssigneeIds } },
          select: { name: true },
        })
      : Promise.resolve([] as { name: string | null }[]),
    submissionIds.length > 0
      ? prisma.formSubmission.findMany({
          where: { id: { in: submissionIds } },
          select: { values: true },
        })
      : Promise.resolve([] as { values: unknown }[]),
  ]);

  // 3. Build the blob
  const parts: string[] = [];
  if (masterRecord?.sourceEntityName) parts.push(masterRecord.sourceEntityName);
  if (template?.name) parts.push(template.name);
  if (template?.nameAr) parts.push(template.nameAr);
  for (const a of assignees) {
    if (a.name) parts.push(a.name);
  }
  // Master record values (covers the trigger submission, which we excluded above)
  parts.push(...extractStrings(masterRecord?.values));
  // Every recorded submission's values
  for (const sub of submissions) {
    parts.push(...extractStrings(sub.values));
  }

  const searchBlob = parts.filter(Boolean).join(" | ").toLowerCase();

  await prisma.formProcessInstance.update({
    where: { id: instanceId },
    data: { activeAssigneeIds, searchBlob },
  });
}

/**
 * Non-throwing variant of refreshIndexColumns. The denormalized columns are
 * eventually consistent by design — a transient DB blip on the refresh must
 * not crash the primary transition, which has already committed. Callers in
 * the engine and workers use this variant; the strict variant is available
 * for backfill scripts and tests that actually want the error.
 */
export async function refreshIndexColumnsSafe(
  prisma: PrismaClient,
  input: RefreshInput,
  logger?: { error: (obj: Record<string, unknown>, msg: string) => void },
): Promise<void> {
  try {
    await refreshIndexColumns(prisma, input);
  } catch (err) {
    if (logger) {
      logger.error({ err, instanceId: input.instanceId }, "refreshIndexColumns failed");
    } else {
      // Fallback: we'd rather leave stale indexes than crash the transition.
      // The index will self-heal on the next successful refresh for this instance.
      console.error("[search-index] refreshIndexColumns failed", { instanceId: input.instanceId, err });
    }
  }
}

/**
 * Walk an unknown JSON value and return every string-coercible leaf. Numbers,
 * booleans, and date-like strings get included via String(v); arrays/objects
 * recurse. Null and undefined are skipped.
 *
 * Depth cap (32) and leaf cap (5000) guard against maliciously-deep or huge
 * submission payloads crashing the engine worker mid-transition.
 */
function extractStrings(value: unknown, depth = 0, out: string[] = []): string[] {
  if (depth > 32 || out.length > 5000) return out;
  if (value === null || value === undefined) return out;
  if (typeof value === "string") {
    if (value.trim()) out.push(value);
    return out;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    out.push(String(value));
    return out;
  }
  if (Array.isArray(value)) {
    for (const v of value) extractStrings(v, depth + 1, out);
    return out;
  }
  if (typeof value === "object") {
    for (const v of Object.values(value as Record<string, unknown>)) {
      extractStrings(v, depth + 1, out);
    }
    return out;
  }
  return out;
}
