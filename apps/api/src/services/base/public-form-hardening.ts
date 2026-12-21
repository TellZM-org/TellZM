// Feature 073 — shared public-form hardening.
//
// Extracted from base-form-view.service.ts so BOTH the base-view public path
// (/forms/views/:token) and the platform-form public path (/forms/public/:token)
// enforce ONE audited implementation of the abuse controls (spec FR-012). The
// base-view service keeps its own orchestration; only the scope-agnostic
// mechanisms live here. Behaviour is identical to the pre-extraction code — the
// base-view suite is the regression proof.
import { createHash, randomUUID } from "node:crypto";
import type { PrismaClient } from "@prisma/client";
import type { FieldValue, FormFieldDef, FormFieldType } from "@axon/shared-types";
import type { QuotaRedis } from "../data-table-api/daily-write-quota.js";

const IDENTIFIER_LOCK_TTL_MS = 5000;
export { IDENTIFIER_LOCK_TTL_MS };

/** Redis SET NX/PX helpers for identifier dedup locks. */
export type FormLockRedis = {
  set(
    key: string,
    value: string,
    pxFlag: "PX",
    ttlMs: number,
    nxFlag: "NX",
  ): Promise<"OK" | null>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
};

export function isBlank(v: FieldValue | undefined): boolean {
  return v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);
}

export function hasLockRedis(
  redis: (QuotaRedis & Partial<FormLockRedis>) | undefined,
): redis is QuotaRedis & FormLockRedis {
  return (
    !!redis &&
    typeof redis.set === "function" &&
    typeof redis.get === "function" &&
    typeof redis.del === "function"
  );
}

/**
 * Strip the honeypot key and report whether it was tripped.
 *
 * Bots that fill every input hit the reserved key; humans never see it. A
 * non-blank value means spam — the caller returns a fake success and writes
 * nothing. Blank/absent values are stripped and ignored either way, so the key
 * never reaches the unknown-field allowlist or the record write.
 */
export function stripHoneypot(
  values: Record<string, FieldValue>,
  honeypotKey: string,
): { cleaned: Record<string, FieldValue>; isSpam: boolean } {
  const cleaned: Record<string, FieldValue> = { ...values };
  const honeypotValue = cleaned[honeypotKey];
  delete cleaned[honeypotKey];
  return { cleaned, isSpam: !isBlank(honeypotValue) };
}

/** Redis lock key for a dedup identifier, scoped to a caller-supplied scope id. */
export function identifierLockKey(scope: string, identifierValue: FieldValue): string {
  const digest = createHash("sha1").update(JSON.stringify(identifierValue)).digest("hex");
  return `dtform:lock:${scope}:${digest}`;
}

export async function tryAcquireIdentifierLock(
  redis: FormLockRedis,
  key: string,
): Promise<string | null> {
  try {
    const token = randomUUID();
    const ok = await redis.set(key, token, "PX", IDENTIFIER_LOCK_TTL_MS, "NX");
    return ok === "OK" ? token : null;
  } catch {
    // Fail open — never block a submit because the limiter is down.
    return randomUUID();
  }
}

export async function releaseIdentifierLock(
  redis: FormLockRedis,
  key: string,
  token: string,
): Promise<void> {
  try {
    const current = await redis.get(key);
    if (current === token) await redis.del(key);
  } catch {
    // Best-effort release; TTL is the backstop.
  }
}

/**
 * Has this identifier already submitted THIS form?
 *
 * Uses `@>` containment rather than `values->>'field' = value`. That is not a
 * style preference: the existing index is
 * `BaseRecord_values_gin USING GIN ("values" jsonb_path_ops)`, and
 * `jsonb_path_ops` accelerates containment ONLY. An equality predicate would
 * ignore the index and sequential-scan the table — on an endpoint any stranger
 * can call, repeatedly.
 *
 * Scoped to (`sourceType`, `sourceEntityId`) so two forms filing into one table
 * are two conversations. Soft-deleted rows are excluded; ordered oldest-first so
 * repeated updates converge on the original entry.
 *
 * The scope is parameterized: base-view forms pass
 * `sourceType:"form_view", sourceEntityId:<viewId>`; platform public forms pass
 * `sourceType:"form_view", sourceEntityId:<formId>` (same source marker, own id
 * space — form ids and view ids are distinct cuids, so scoping cannot collide).
 */
export async function findPriorSubmission(
  prisma: PrismaClient,
  scope: {
    tableId: string;
    sourceType: string;
    sourceEntityId: string;
    identifierFieldId: string;
    value: FieldValue | undefined;
  },
): Promise<{ id: string; values: unknown } | null> {
  if (scope.value === undefined || scope.value === null) return null;
  // Built as a JSON object and bound as a parameter — the value is
  // attacker-controlled by definition on this path.
  const probe = JSON.stringify({ [scope.identifierFieldId]: scope.value });

  const rows = await prisma.$queryRaw<Array<{ id: string; values: unknown }>>`
    SELECT "id", "values" FROM "BaseRecord"
    WHERE "tableId" = ${scope.tableId}
      AND "deletedAt" IS NULL
      AND "sourceType" = ${scope.sourceType}
      AND "sourceEntityId" = ${scope.sourceEntityId}
      AND "values" @> ${probe}::jsonb
    ORDER BY "createdAt" ASC
    LIMIT 1
  `;
  return rows[0] ?? null;
}

// ── Platform Form (FormFieldDef) public field-scope policy (feature 073) ──
//
// Platform Forms use the `FormFieldDef` taxonomy (page-templates.ts), which is
// DIFFERENT from the data-table `BaseField` taxonomy the base-view path filters.
// The mechanism (one filter used for both the served schema and the submit
// unknown-field check) is shared; the type list is platform-specific.
//
// Blocked for anonymous platform forms:
// - `attachment` — anonymous upload handling is out of scope.
// - `approval`   — approval steps require an identified actor.
// - `lookup`     — references other tables; unsafe/meaningless to accept from an
//                  anonymous submitter and a workspace-topology leak risk.
// Computed fields (`formula`/`variable`/`steps`) are server-evaluated display
// values; they render but carry no submitted value, so accepting them is a no-op.
export const PUBLIC_PLATFORM_FORM_BLOCKED_FIELD_TYPES: ReadonlySet<FormFieldType> = new Set<FormFieldType>([
  "attachment",
  "approval",
  "lookup",
]);

export function isPublicPlatformFormFieldAllowed(field: Pick<FormFieldDef, "type" | "hidden">): boolean {
  if (field.hidden) return false;
  return !PUBLIC_PLATFORM_FORM_BLOCKED_FIELD_TYPES.has(field.type);
}
