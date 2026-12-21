import { createHash } from "node:crypto";
import { readSignedClaims, signClaims } from "./signed-token.js";

const CHALLENGE_TTL_SECONDS = 5 * 60;
const KIND = "tellzm-local-sign-in-challenge-v1";

/** Proof that the password was right, while the second factor is still missing. */
export type SignInChallenge = { userId: string; passwordFingerprint: string };

/** Binds the challenge to one password: it dies when the password changes. */
export function passwordFingerprint(passwordHash: string): string {
  return createHash("sha256").update(passwordHash, "utf8").digest("hex");
}

export function issueSignInChallenge(
  input: { userId: string; passwordHash: string },
  now: Date = new Date(),
): string {
  const claims = { uid: input.userId, pwf: passwordFingerprint(input.passwordHash) };
  return signClaims(KIND, claims, CHALLENGE_TTL_SECONDS, now).token;
}

export function verifySignInChallenge(token: string, now: Date = new Date()): SignInChallenge | null {
  const claims = readSignedClaims(KIND, token, now);
  if (!claims || typeof claims["uid"] !== "string" || typeof claims["pwf"] !== "string") return null;
  return { userId: claims["uid"], passwordFingerprint: claims["pwf"] };
}
