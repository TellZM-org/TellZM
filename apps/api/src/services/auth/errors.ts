/** Too many password checks are waiting (spec 081 T033): answer 503 and let the person try again. */
export class PasswordVerifyBusyError extends Error {
  readonly code = "busy" as const;

  constructor() {
    super("busy");
    this.name = "PasswordVerifyBusyError";
  }
}

/** AUTH_SECRET is missing or too short for session-token signing (spec 081 T035). */
export class AuthSecretConfigError extends Error {
  readonly setting = "AUTH_SECRET" as const;

  constructor(reason: "missing" | "too_short") {
    super(
      reason === "missing"
        ? "AUTH_SECRET is required for local session tokens"
        : "AUTH_SECRET must be at least 32 characters",
    );
    this.name = "AuthSecretConfigError";
  }
}

export type TwoStepErrorCode =
  | "no_credential"
  | "already_enabled"
  | "not_enabled"
  | "enrolment_not_started"
  | "invalid_code";

/** A two-step request that cannot be done now (spec 081 T036). */
export class TwoStepError extends Error {
  constructor(readonly code: TwoStepErrorCode) {
    super(`two-step: ${code}`);
    this.name = "TwoStepError";
  }
}
