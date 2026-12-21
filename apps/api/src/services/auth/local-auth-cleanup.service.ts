import type { DbClient } from "./session.service.js";

/** Removes built-in sign-in rows for one person (sessions, codes, links, credential). */
export async function purgeLocalAuthData(db: DbClient, userId: string): Promise<void> {
  await db.localSession.deleteMany({ where: { userId } });
  await db.recoveryCode.deleteMany({ where: { userId } });
  await db.passwordReset.deleteMany({ where: { userId } });
  await db.localCredential.deleteMany({ where: { userId } });
}
