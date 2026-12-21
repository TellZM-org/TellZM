export type ServiceError = {
  error: string;
  message: string;
};

export type ServiceResult<T> = ServiceError | { data: T };

export function isServiceError<T>(result: ServiceResult<T>): result is ServiceError {
  return "error" in result;
}

/**
 * 062 — a service error that also names the field responsible.
 *
 * A public form submitter must be told WHICH field is wrong so the client can
 * highlight it and keep what they typed (SC-006); a prose message alone forces
 * the client to parse English or re-render the form empty.
 *
 * Deliberately NOT added to `ServiceError` itself. Doing that was tried and
 * broke type narrowing across the whole repo — 21 new errors in routes with no
 * connection to this feature, because several services return inferred unions
 * that stop discriminating once `ServiceError` gains an optional property. A
 * shared type used by every service is the wrong place to bolt on a field one
 * caller needs.
 */
export type DetailedError = ServiceError & { details?: unknown };

export type DetailedResult<T> = DetailedError | { data: T };

/**
 * Read the offending field id off an error, if it carries one.
 *
 * Runtime-guarded rather than cast, because the value crosses a boundary where
 * the type has been widened back to `ServiceError` — the detail survives at
 * runtime but not in the signature.
 */
export function fieldIdOf(e: ServiceError): string | undefined {
  const details = (e as { details?: unknown }).details;
  if (!details || typeof details !== "object") return undefined;
  const fieldId = (details as { fieldId?: unknown }).fieldId;
  return typeof fieldId === "string" ? fieldId : undefined;
}

import type { FastifyReply } from "fastify";
import { PLAN_LIMIT_EXCEEDED, PLAN_CAPABILITY_REQUIRED } from "@axon/shared-types";

export type PlanErrorCode = typeof PLAN_LIMIT_EXCEEDED | typeof PLAN_CAPABILITY_REQUIRED;

export type PlanDetailedError = DetailedError & {
  error: PlanErrorCode;
};

/**
 * Checks whether an error is a plan enforcement error (PLAN_LIMIT_EXCEEDED or PLAN_CAPABILITY_REQUIRED).
 */
export function isPlanError(err: unknown): err is PlanDetailedError {
  return (
    typeof err === "object" &&
    err !== null &&
    "error" in err &&
    ((err as ServiceError).error === PLAN_LIMIT_EXCEEDED ||
      (err as ServiceError).error === PLAN_CAPABILITY_REQUIRED)
  );
}

/**
 * Sends a standard 403 HTTP response for plan enforcement errors
 * with the contract envelope: { success: false, error: { code, message, details? } }
 */
export function sendPlanError(reply: FastifyReply, err: DetailedError): FastifyReply {
  const payload: {
    success: false;
    error: {
      code: string;
      message: string;
      details?: unknown;
    };
  } = {
    success: false,
    error: {
      code: err.error,
      message: err.message,
      ...(err.details !== undefined ? { details: err.details } : {}),
    },
  };
  return reply.status(403).send(payload);
}

