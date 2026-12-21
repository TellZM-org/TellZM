/**
 * Storage usage for billing (spec 078 T162/T166, research R26).
 *
 * Usage is ONE aggregate: Attachment.sizeBytes across the company's
 * non-deleted workspaces, plus process attachments (the current size of every
 * live ProcessAttachmentEvent file, latest event per file), cached for 60
 * seconds. Files stored in a workspace's OWN bucket (bring-your-own storage:
 * a WorkspaceFileSettings row and a bare storageKey) do not count — the
 * company pays for what the platform stores, not for their bucket.
 *
 * The gate runs BEFORE an upload is written: `checkStorageLimitBeforeUpload`
 * refuses with PLAN_LIMIT_EXCEEDED in enforce mode when usage + the incoming
 * file would pass the plan's maxStorageBytes (null = no limit); in report
 * mode the upload proceeds and one limit.would_block audit entry is written.
 * Existing files stay readable and downloadable whatever the usage.
 */
import type { PrismaClient } from "@prisma/client";
import { Prisma } from "@prisma/client";
import type { DetailedError } from "../lib/service-result.js";
import { PLAN_LIMIT_EXCEEDED, type PlanLimitExceededDetails } from "@axon/shared-types";
import { getEntitlements, enforcementMode, type BillingDb } from "../edition/entitlements.js";
import { recordBillingAudit } from "../edition/entitlements.js";
import { storageLimitBytes } from "../edition/demo.js";

/** Marks an Attachment.storageKey as living on local disk rather than S3. */
const LOCAL_KEY_PREFIX = "local:";

/** Marks an Attachment.storageKey as living in the system-default object store. */
const SYS_KEY_PREFIX = "sys:";


const STORAGE_CACHE_TTL_MS = 60_000;
const storageCache = new Map<string, { bytes: number; expiresAt: number }>();

/** Clears the in-memory usage cache (tests only). */
export function resetStorageUsageCacheForTests(): void {
  storageCache.clear();
}

/**
 * Platform-stored attachment bytes for the company's live workspaces. Sizes
 * are clamped at zero: a negative row (bad historical data) must never
 * REDUCE the total and disable the storage cap.
 */
async function computeCompanyStorageUsageBytes(
  prisma: BillingDb,
  companyId: string,
): Promise<number> {
  const workspaces = await prisma.workspace.findMany({
    where: { companyId, deletedAt: null },
    select: { id: true },
  });
  if (workspaces.length === 0) return 0;
  const workspaceIds = Prisma.join(workspaces.map((w) => w.id));

  // Attachment sizes: platform-stored live attachments in the company's
  // live workspaces. Attachment.workspaceId is nullable (legacy rows without
  // a parent); rows without a workspace cannot be attributed and are skipped.
  // Files in a workspace's OWN bucket (bare storageKey) do not count — the
  // company pays for what the platform stores, not for their bucket.
  const attRows = await prisma.$queryRaw<Array<{ total: bigint | number | null }>>`
    SELECT COALESCE(SUM(GREATEST("sizeBytes", 0)), 0) AS "total"
    FROM "Attachment"
    WHERE "workspaceId" IN (${workspaceIds})
      AND "deletedAt" IS NULL
      AND (
        "storageKey" LIKE ${`${LOCAL_KEY_PREFIX}%`}
        OR "storageKey" LIKE ${`${SYS_KEY_PREFIX}%`}
        OR "storageKey" IS NULL
        OR "storageKey" = ''
      )`;

  // Process attachments: the CURRENT size of every live file — the latest
  // event per (instance, fileId) counts unless it removed the file. One SQL
  // aggregate: this runs on every gated upload, so the whole event history
  // is never loaded into memory. Negative stored sizes are clamped at zero.
  const procRows = await prisma.$queryRaw<Array<{ total: bigint | number | null }>>`
    SELECT COALESCE(SUM(GREATEST("size", 0)), 0) AS "total"
    FROM (
      SELECT DISTINCT ON (e."instanceId", e."fileId") e."action", e."size"
      FROM "ProcessAttachmentEvent" e
      JOIN "FormProcessInstance" i ON i."id" = e."instanceId"
      WHERE i."workspaceId" IN (${workspaceIds})
      ORDER BY e."instanceId", e."fileId", e."createdAt" DESC, e."id" DESC
    ) latest
    WHERE "action" <> 'removed'`;

  return Number(attRows[0]?.total ?? 0) + Number(procRows[0]?.total ?? 0);
}

/**
 * Sums the storage the company consumes on the platform, cached for 60
 * seconds (research R26). Tests bypass the cache with `{ bypassCache: true }`
 * or `resetStorageUsageCacheForTests()`.
 */
export async function getCompanyStorageUsageBytes(
  prisma: PrismaClient,
  companyId: string,
  opts?: { bypassCache?: boolean },
): Promise<number> {
  if (!opts?.bypassCache) {
    const cached = storageCache.get(companyId);
    if (cached && cached.expiresAt > Date.now()) return cached.bytes;
  }
  const bytes = await computeCompanyStorageUsageBytes(prisma, companyId);
  storageCache.set(companyId, { bytes, expiresAt: Date.now() + STORAGE_CACHE_TTL_MS });
  return bytes;
}

export type StorageGateResult =
  | { ok: true }
  | { ok: false; error: DetailedError };

/**
 * The storage gate for one incoming upload (spec 078 T166). Called BEFORE any
 * byte is written — a refusal must leave the object store and the attachment
 * table untouched.
 *
 * Reads the plan's maxStorageBytes via getEntitlements (absent key = null =
 * unlimited, T160's permissive default). In enforce mode an upload that would
 * pass the limit is refused with PLAN_LIMIT_EXCEEDED; in report mode the
 * upload proceeds and exactly ONE limit.would_block audit entry is written
 * for the attempt. Reading existing files is never gated here.
 */
export async function checkStorageLimitBeforeUpload(
  prisma: PrismaClient,
  workspaceId: string,
  incomingBytes: number,
): Promise<StorageGateResult> {
  const entitlements = await getEntitlements(prisma, { workspaceId });
  const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { isDemoSandbox: true } });
  const demoLimit = storageLimitBytes(workspace?.isDemoSandbox === true);
  const limitBytes = demoLimit ?? (entitlements.limits.maxStorageBytes ?? null);
  if (limitBytes === null) return { ok: true };

  // The GATE reads fresh usage (bypassCache also refreshes the cache): a
  // burst of uploads inside the 60s meter TTL must not walk past the cap,
  // and freed space must be usable again immediately. Usage meters keep the
  // cache; this is the one caller that cannot afford it.
  const usedBytes = await getCompanyStorageUsageBytes(prisma, entitlements.companyId, {
    bypassCache: true,
  });
  if (usedBytes + incomingBytes <= limitBytes) return { ok: true };

  const company = await prisma.company.findUnique({
    where: { id: entitlements.companyId },
    select: { slug: true },
  });
  const upgradeUrl = company?.slug
    ? `/companies/${company.slug}/settings/billing`
    : `/companies/${entitlements.companyId}/settings/billing`;

  const details: PlanLimitExceededDetails = {
    resource: "storage",
    current: usedBytes,
    limit: limitBytes,
    planKey: entitlements.planKey,
    companyId: entitlements.companyId,
    upgradeUrl,
  };

  if (enforcementMode() === "report") {
    await recordBillingAudit(prisma, {
      companyId: entitlements.companyId,
      actorType: "SYSTEM",
      action: "limit.would_block",
      after: details,
    });
    return { ok: true };
  }

  const limitLabel =
    limitBytes >= 1024 * 1024 * 1024
      ? `${(limitBytes / (1024 * 1024 * 1024)).toFixed(0)} GB`
      : `${Math.max(1, Math.round(limitBytes / (1024 * 1024)))} MB`;
  return {
    ok: false,
    error: {
      error: PLAN_LIMIT_EXCEEDED,
      message: `Your ${entitlements.planKey} plan allows up to ${limitLabel} of file storage. Upgrade to store more, or free up space by deleting files.`,
      details,
    },
  };
}
