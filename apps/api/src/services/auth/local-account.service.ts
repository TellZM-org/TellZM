import { randomBytes } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { normalizeEmail } from "../../lib/normalize-email.js";

export function newLocalClerkId(): string {
  return `local_${randomBytes(16).toString("base64url")}`;
}

/** A person who did not exist before, with a password to sign in. */
export async function createLocalCredentialUser(
  tx: Prisma.TransactionClient,
  input: { name: string; email: string; passwordHash: string; now: Date },
): Promise<{ id: string; clerkId: string }> {
  const email = normalizeEmail(input.email);
  const user = await tx.user.create({
    data: { clerkId: newLocalClerkId(), email, name: input.name },
  });
  await tx.localCredential.create({
    data: { userId: user.id, passwordHash: input.passwordHash, passwordChangedAt: input.now },
  });
  return { id: user.id, clerkId: user.clerkId };
}
