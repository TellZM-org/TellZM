// Feature 074 US3 — Bearer API key verification + issuance for authenticated formula runs.
//
// Mirrors data-table-api-key.service.ts: multiple active keys per formula,
// constant-time hash compare, best-effort lastUsedAt update.

import type { PrismaClient } from "@prisma/client";
import type { FormulaApiKeySummary } from "@axon/shared-types";
import type { ServiceError, ServiceResult } from "../../lib/service-result.js";
import { generateFormulaApiKey, hashKey, verifyKey } from "../data-table-api/keygen.js";
import { assertCapability } from "../../edition/entitlements.js";
import { isActiveWorkspaceMember } from "../workspace-membership.service.js";
import { canEditFormula, canReadFormula } from "./formula.service.js";

export type VerifiedFormulaKey = {
  keyId: string;
  callerUserId: string;
};

/**
 * Whether `presentedSecret` matches any active key for the formula.
 * Returns the key id and the caller (key creator) on success.
 */
export async function verifyBearer(
  prisma: PrismaClient,
  formulaId: string,
  presentedSecret: string,
): Promise<VerifiedFormulaKey | null> {
  if (!presentedSecret) return null;

  const candidates = await prisma.formulaApiKey.findMany({
    where: { formulaId, revokedAt: null },
    select: { id: true, keyHash: true, createdById: true, formula: { select: { workspaceId: true } } },
  });

  const matched = candidates.find((key) => verifyKey(presentedSecret, key.keyHash));
  if (!matched) return null;
  // Whoever made the key knows it: it ends with their membership.
  if (!(await isActiveWorkspaceMember(prisma, matched.formula.workspaceId, matched.createdById))) return null;

  try {
    await prisma.formulaApiKey.update({
      where: { id: matched.id },
      data: { lastUsedAt: new Date() },
    });
  } catch {
    // Telemetry-adjacent — must never turn a valid key into a 401.
  }

  return { keyId: matched.id, callerUserId: matched.createdById };
}

async function assertCanManageKeys(
  prisma: PrismaClient,
  userId: string,
  row: { workspaceId: string; ownerId: string },
): Promise<ServiceError | null> {
  const allowed = await canEditFormula(prisma, userId, row);
  if (!allowed) {
    const canView = await canReadFormula(prisma, userId, row);
    if (!canView) return { error: "NOT_FOUND", message: "Formula not found" };
    return {
      error: "FORBIDDEN",
      message: "You do not have permission to manage this formula's API keys",
    };
  }
  return null;
}

/**
 * Issue a fresh, ADDITIONAL API key for `formulaId`. The plaintext `secret`
 * is returned exactly once — only its hash is persisted. Gated by `edit_formulas`.
 */
export async function issueKey(
  prisma: PrismaClient,
  userId: string,
  formulaId: string,
  name?: string,
): Promise<ServiceResult<{ keyId: string; keyPrefix: string; secret: string; name: string | null }>> {
  const row = await prisma.formula.findFirst({ where: { id: formulaId, deletedAt: null } });
  if (!row) return { error: "NOT_FOUND", message: "Formula not found" };

  const gate = await assertCanManageKeys(prisma, userId, row);
  if (gate) return gate;

  // Spec 078 R25/T165 — a formula API key mints bearer credentials for the
  // formula API, so issuing one needs the dataApis plan capability.
  const capGate = await assertCapability(prisma, { workspaceId: row.workspaceId }, "dataApis", {
    actorUserId: userId,
  });
  if (!capGate.ok) return capGate.error;

  const { secret, prefix } = generateFormulaApiKey();
  const keyHash = hashKey(secret);

  const created = await prisma.formulaApiKey.create({
    data: { formulaId, keyHash, keyPrefix: prefix, createdById: userId, name: name ?? null },
  });

  return {
    data: { keyId: created.id, keyPrefix: created.keyPrefix, secret, name: created.name },
  };
}

/**
 * List the formula's ACTIVE keys as display metadata — never a secret or hash.
 * Gated by `edit_formulas`.
 */
export async function listKeys(
  prisma: PrismaClient,
  userId: string,
  formulaId: string,
): Promise<ServiceResult<FormulaApiKeySummary[]>> {
  const row = await prisma.formula.findFirst({ where: { id: formulaId, deletedAt: null } });
  if (!row) return { error: "NOT_FOUND", message: "Formula not found" };

  const gate = await assertCanManageKeys(prisma, userId, row);
  if (gate) return gate;

  const keys = await prisma.formulaApiKey.findMany({
    where: { formulaId, revokedAt: null },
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
 * Revoke one key by id, scoped to `formulaId`. A revoked key fails `verifyBearer`
 * immediately. Gated by `edit_formulas`.
 */
export async function revokeKey(
  prisma: PrismaClient,
  userId: string,
  formulaId: string,
  keyId: string,
): Promise<ServiceResult<{ keyId: string; revokedAt: string }>> {
  const row = await prisma.formula.findFirst({ where: { id: formulaId, deletedAt: null } });
  if (!row) return { error: "NOT_FOUND", message: "Formula not found" };

  const gate = await assertCanManageKeys(prisma, userId, row);
  if (gate) return gate;

  const key = await prisma.formulaApiKey.findFirst({
    where: { id: keyId, formulaId, revokedAt: null },
  });
  if (!key) return { error: "NOT_FOUND", message: "Key not found" };

  const now = new Date();
  await prisma.formulaApiKey.update({ where: { id: keyId }, data: { revokedAt: now } });
  return { data: { keyId, revokedAt: now.toISOString() } };
}

/** Test / seed helper — issue a key for a formula as a given caller. */
export async function createFormulaApiKeyForTests(
  prisma: PrismaClient,
  formulaId: string,
  callerUserId: string,
): Promise<{ secret: string; keyId: string }> {
  const { secret, prefix } = generateFormulaApiKey();
  const key = await prisma.formulaApiKey.create({
    data: {
      formulaId,
      keyHash: hashKey(secret),
      keyPrefix: prefix,
      createdById: callerUserId,
    },
  });
  return { secret, keyId: key.id };
}
