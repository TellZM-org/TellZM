import { readSignedClaims, signClaims } from "./signed-token.js";

const TOKEN_TTL_SECONDS = 60;
const ISSUER = "tellzm";
const KIND = "tellzm-local-session-jwt-v1";

export type SessionTokenClaims = {
  sub: string;
  sid: string;
  fva: [number, number];
  iat: number;
  exp: number;
  iss: string;
};

export type IssueSessionTokenInput = {
  sub: string;
  sid: string;
  firstFactorAt: Date;
  secondFactorAt: Date | null;
};

function ageSeconds(since: Date, now: Date): number {
  return Math.max(0, Math.floor((now.getTime() - since.getTime()) / 1000));
}

/** Clerk-shaped [firstFactorAge, secondFactorAge]; -1 means no second factor yet. */
export function fvaFromSessionTimes(
  firstFactorAt: Date,
  secondFactorAt: Date | null,
  now: Date = new Date(),
): [number, number] {
  return [
    ageSeconds(firstFactorAt, now),
    secondFactorAt === null ? -1 : ageSeconds(secondFactorAt, now),
  ];
}

export function issueSessionToken(
  input: IssueSessionTokenInput,
  now: Date = new Date(),
): { token: string; expiresAt: Date } {
  const fva = fvaFromSessionTimes(input.firstFactorAt, input.secondFactorAt, now);
  return signClaims(KIND, { sub: input.sub, sid: input.sid, fva, iss: ISSUER }, TOKEN_TTL_SECONDS, now);
}

/** Signature and time only: the caller must also ask whether the session is still live. */
export function verifySessionTokenSignature(
  token: string,
  now: Date = new Date(),
): SessionTokenClaims | null {
  const claims = readSignedClaims(KIND, token, now);
  if (!claims) return null;
  const { sub, sid, iss, fva, iat, exp } = claims;
  if (typeof sub !== "string" || !sub || typeof sid !== "string" || !sid || iss !== ISSUER) return null;
  if (!Array.isArray(fva) || fva.length !== 2) return null;
  const [first, second] = fva as unknown[];
  if (typeof first !== "number" || typeof second !== "number") return null;
  return { sub, sid, fva: [first, second], iat, exp, iss: ISSUER };
}
