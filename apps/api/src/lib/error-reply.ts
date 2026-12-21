import { error } from "./response.js";

/**
 * The body and status of a failed request. A thrown error that carries its own
 * answer (`response`, as validate() and the services build it) is sent as it
 * is. A refusal under 500 keeps its message and gets a code from its status.
 * A failure of the server says only "Internal server error" in production.
 */
const CODE_BY_STATUS: Record<number, string> = {
  400: "BAD_REQUEST",
  401: "UNAUTHORIZED",
  403: "FORBIDDEN",
  404: "NOT_FOUND",
  405: "METHOD_NOT_ALLOWED",
  409: "CONFLICT",
  413: "PAYLOAD_TOO_LARGE",
  415: "UNSUPPORTED_MEDIA_TYPE",
  422: "UNPROCESSABLE",
  429: "RATE_LIMIT_EXCEEDED",
};

export type ErrorReply = { statusCode: number; body: unknown };

export function errorReply(
  err: Error & { statusCode?: number; response?: unknown; validation?: unknown },
  production: boolean,
): ErrorReply {
  const statusCode = typeof err.statusCode === "number" && err.statusCode >= 400 ? err.statusCode : 500;
  if (err.response) return { statusCode, body: err.response };
  if (statusCode < 500) {
    const code = err.validation ? "VALIDATION_ERROR" : (CODE_BY_STATUS[statusCode] ?? "REQUEST_ERROR");
    const body = error(code, err.message || "The request could not be done.");
    return { statusCode, body };
  }
  return { statusCode, body: error("INTERNAL_ERROR", production ? "Internal server error" : err.message) };
}
