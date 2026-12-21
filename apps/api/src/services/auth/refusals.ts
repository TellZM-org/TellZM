import type { DetailedError } from "../../lib/service-result.js";
import type { AttemptLimitResult } from "./attempt-limit.service.js";
import type { PasswordRejectReason } from "./password.service.js";

/** The answers of the sign-in services that are not a success; the route gives each its status. */
export type AuthRefusal = DetailedError & { error: AuthRefusalCode };

export type AuthRefusalCode =
  | "AUTH_WRONG_CURRENT_PASSWORD"
  | "AUTH_INVALID_CREDENTIALS"
  | "AUTH_TOO_MANY_ATTEMPTS"
  | "AUTH_BUSY"
  | "AUTH_CHALLENGE_EXPIRED"
  | "AUTH_INVALID_CODE"
  | "AUTH_NO_SESSION"
  | "AUTH_PASSWORD_REJECTED"
  | "AUTH_LINK_INVALID"
  | "AUTH_TWO_STEP_STATE";

export type AuthResult<T> = AuthRefusal | { data: T };

export const WRONG_PASSWORD: AuthRefusal = {
  error: "AUTH_INVALID_CREDENTIALS",
  message: "The email address or the password is not correct.",
};

export const WRONG_CURRENT_PASSWORD: AuthRefusal = {
  error: "AUTH_WRONG_CURRENT_PASSWORD",
  message: "The password is not correct.",
};

export const BUSY: AuthRefusal = {
  error: "AUTH_BUSY",
  message: "Too many people are signing in right now. Try again in a few seconds.",
  details: { retryAfterSeconds: 5 },
};

export function tooManyAttempts(blocked: Extract<AttemptLimitResult, { allowed: false }>): AuthRefusal {
  return {
    error: "AUTH_TOO_MANY_ATTEMPTS",
    message: "Too many tries. Wait a while and try again.",
    details: { retryAfterSeconds: blocked.retryAfterSeconds },
  };
}

export function passwordRejected(reasons: PasswordRejectReason[]): AuthRefusal {
  return {
    error: "AUTH_PASSWORD_REJECTED",
    message: "Choose another password.",
    details: { reasons },
  };
}
