import type { PrismaClient } from "@prisma/client";
import { WELL_KNOWN_PREFERENCE_VALIDATORS } from "@axon/shared-types";

export async function getPreference(prisma: PrismaClient, userId: string, key: string) {
  if (!key || key.length > 200) return { error: "VALIDATION_ERROR" as const, message: "Key must be 1..200 characters" };

  const row = await prisma.userPreference.findUnique({
    where: { userId_key: { userId, key } },
    select: { key: true, value: true, updatedAt: true },
  });
  return { data: row ? { key: row.key, value: row.value, updatedAt: row.updatedAt.toISOString() } : { key, value: null, updatedAt: null } };
}

export async function setPreference(prisma: PrismaClient, userId: string, key: string, value: unknown) {
  if (!key || key.length > 200) return { error: "VALIDATION_ERROR" as const, message: "Key must be 1..200 characters" };

  const validator = WELL_KNOWN_PREFERENCE_VALIDATORS[key];
  if (validator) {
    const parsed = validator.safeParse(value);
    if (!parsed.success) {
      return {
        error: "VALIDATION_ERROR" as const,
        message: `Invalid value for preference "${key}": ${parsed.error.issues.map((i) => i.message).join("; ")}`,
      };
    }
    value = parsed.data;
  }

  const row = await prisma.userPreference.upsert({
    where: { userId_key: { userId, key } },
    create: { userId, key, value: value as object },
    update: { value: value as object },
    select: { key: true, value: true, updatedAt: true },
  });
  return { data: { key: row.key, value: row.value, updatedAt: row.updatedAt.toISOString() } };
}
