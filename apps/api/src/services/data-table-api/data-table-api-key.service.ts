// User-Managed Data Table APIs — API-key issuance/verification (feature 069,
// extended by feature 070 to support MULTIPLE active keys per endpoint).
//
// The "authenticated" access mode gates the exposed read route on a Bearer
// key. Originally (069) an endpoint had at most one active key at a time —
// issuing a new one atomically revoked the prior one. Feature 070 replaces
// that with an additive model: `issueKey` creates a new active key WITHOUT
// touching any existing key, `verifyBearer` matches against every active
// key, and `listKeys` surfaces key metadata (never a secret/hash) so a
// manager UI can show what's live and let the caller revoke individually.

import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { DataTableApiKeySummary } from "@axon/shared-types";
import { verifyKey, generateApiKey, hashKey } from "./keygen.js";
import { canManageDataTableApi, canAccessTable } from "./data-table-api.service.js";
import { assertCapability } from "../../edition/entitlements.js";
import { isActiveWorkspaceMember } from "../workspace-membership.service.js";

/**
 * Whether `presentedSecret` matches ANY of the endpoint's active API keys
 * (`revokedAt == null`). A revoked key must fail immediately (SC-003).
 * Multiple keys may be active at once (070) — every active key is checked
 * (constant-time compare per candidate via `verifyKey`), and the FIRST
 * match wins. On a match, that key's `lastUsedAt` is updated (best-effort;
 * a failure to update must not turn a valid credential into a rejected
 * request).
 */
export async function verifyBearer(
  prisma: PrismaClient,
  apiId: string,
  presentedSecret: string,
): Promise<{ keyId: string } | null> {
  if (!presentedSecret) return null;

  const candidates = await prisma.dataTableApiKey.findMany({
    where: { apiId, revokedAt: null },
    select: { id: true, keyHash: true, createdById: true, api: { select: { workspaceId: true } } },
  });

  const matched = candidates.find((key) => verifyKey(presentedSecret, key.keyHash));
  if (!matched) return null;
  // Whoever made the key knows it: it ends with their membership.
  if (!(await isActiveWorkspaceMember(prisma, matched.api.workspaceId, matched.createdById))) return null;

  try {
    await prisma.dataTableApiKey.update({
      where: { id: matched.id },
      data: { lastUsedAt: new Date() },
    });
  } catch {
    // Telemetry-adjacent — must never turn a valid key into a 401.
  }

  return { keyId: matched.id };
}

/**
 * Issue a fresh, ADDITIONAL API key for `apiId` (070 — additive multi-key
 * model). Unlike the original single-active-key rotation, this does NOT
 * revoke any existing key — an endpoint can have any number of
 * simultaneously active keys. Owner-or-admin gated (VR-6). The plaintext
 * `secret` is returned exactly once here — only its hash is ever persisted.
 */
export async function issueKey(
  prisma: PrismaClient,
  userId: string,
  apiId: string,
  name?: string,
): Promise<ServiceResult<{ keyId: string; keyPrefix: string; secret: string; name: string | null }>> {
  const row = await prisma.dataTableApi.findFirst({ where: { id: apiId, deletedAt: null } });
  if (!row) return { error: "NOT_FOUND", message: "Data API not found" };

  const allowed = await canManageDataTableApi(prisma, userId, row);
  if (!allowed) {
    // Minor-3 (review, 069): same existence-oracle fix as the config
    // mutations — NOT_FOUND for a caller with no table access, FORBIDDEN
    // for a table-accessor who isn't owner/admin.
    const hasTableAccess = await canAccessTable(prisma, userId, row.tableId);
    if (!hasTableAccess) return { error: "NOT_FOUND", message: "Data API not found" };
    return {
      error: "FORBIDDEN",
      message: "Only the endpoint's owner or a workspace admin can manage its keys",
    };
  }

  // Spec 078 T165: issuing a credential is create-time — gate it on the
  // dataApis capability. Existing keys keep working and can still be revoked
  // or listed regardless of the plan.
  const capGate = await assertCapability(prisma, { workspaceId: row.workspaceId }, "dataApis", {
    actorUserId: userId,
  });
  if (!capGate.ok) return capGate.error;

  const { secret, prefix } = generateApiKey();
  const keyHash = hashKey(secret);

  const created = await prisma.dataTableApiKey.create({
    data: { apiId, keyHash, keyPrefix: prefix, createdById: userId, name: name ?? null },
  });

  return {
    data: { keyId: created.id, keyPrefix: created.keyPrefix, secret, name: created.name },
  };
}

/**
 * List the endpoint's ACTIVE keys as display metadata (070) — id, name,
 * prefix, timestamps. NEVER includes `keyHash` or any secret. Owner-or-admin
 * gated (VR-6), same existence-oracle convention as the other key ops.
 */
export async function listKeys(
  prisma: PrismaClient,
  userId: string,
  apiId: string,
): Promise<ServiceResult<DataTableApiKeySummary[]>> {
  const row = await prisma.dataTableApi.findFirst({ where: { id: apiId, deletedAt: null } });
  if (!row) return { error: "NOT_FOUND", message: "Data API not found" };

  const allowed = await canManageDataTableApi(prisma, userId, row);
  if (!allowed) {
    const hasTableAccess = await canAccessTable(prisma, userId, row.tableId);
    if (!hasTableAccess) return { error: "NOT_FOUND", message: "Data API not found" };
    return {
      error: "FORBIDDEN",
      message: "Only the endpoint's owner or a workspace admin can manage its keys",
    };
  }

  const keys = await prisma.dataTableApiKey.findMany({
    where: { apiId, revokedAt: null },
    orderBy: { createdAt: "desc" },
    select: { id: true, name: true, keyPrefix: true, createdAt: true, lastUsedAt: true },
  });

  return {
    data: keys.map((key) => ({
      id: key.id,
      name: key.name,
      keyPrefix: key.keyPrefix,
      createdAt: key.createdAt.toISOString(),
      lastUsedAt: key.lastUsedAt ? key.lastUsedAt.toISOString() : null,
    })),
  };
}

/**
 * Revoke one key by id (owner-or-admin gated, VR-6), scoped to `apiId` so a
 * caller can never revoke another endpoint's key by guessing its id. A
 * revoked key fails `verifyBearer` immediately — no grace period. Safe to
 * call when multiple keys are active — only the named `keyId` is affected.
 */
export async function revokeKey(
  prisma: PrismaClient,
  userId: string,
  apiId: string,
  keyId: string,
): Promise<ServiceResult<{ keyId: string; revokedAt: string }>> {
  const row = await prisma.dataTableApi.findFirst({ where: { id: apiId, deletedAt: null } });
  if (!row) return { error: "NOT_FOUND", message: "Data API not found" };

  const allowed = await canManageDataTableApi(prisma, userId, row);
  if (!allowed) {
    // Minor-3 (review): same existence-oracle fix as issueKey.
    const hasTableAccess = await canAccessTable(prisma, userId, row.tableId);
    if (!hasTableAccess) return { error: "NOT_FOUND", message: "Data API not found" };
    return {
      error: "FORBIDDEN",
      message: "Only the endpoint's owner or a workspace admin can manage its keys",
    };
  }

  const key = await prisma.dataTableApiKey.findFirst({
    where: { id: keyId, apiId, revokedAt: null },
  });
  if (!key) return { error: "NOT_FOUND", message: "Key not found" };

  const now = new Date();
  await prisma.dataTableApiKey.update({ where: { id: keyId }, data: { revokedAt: now } });
  return { data: { keyId, revokedAt: now.toISOString() } };
}
