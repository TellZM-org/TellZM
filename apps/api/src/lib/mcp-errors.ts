/**
 * Canonical MCP error shapes for feature 027.
 *
 * Every MCP tool returns either a success envelope or an `isError: true`
 * envelope with a typed code. This module centralises the shape and the
 * mapping from existing service-result errors (`FORBIDDEN`, `NOT_FOUND`,
 * `VALIDATION`) to MCP codes.
 */

export type McpErrorCode =
  | "UNAUTHORIZED"
  | "INSUFFICIENT_SCOPE"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION"
  | "RATE_LIMITED"
  | "MCP_DISABLED_WORKSPACE"
  | "MCP_DISABLED_ROLE"
  | "INTERNAL"
  | "PLAN_LIMIT_EXCEEDED"
  | "PLAN_CAPABILITY_REQUIRED"
  /** A page write is on the page (people see it) and will be stored; do not send it again (spec 079 R-D15). */
  | "PAGE_WRITE_PENDING";

export type McpErrorEnvelope = {
  isError: true;
  content: Array<{ type: "text"; text: string }>;
  _meta: {
    error: {
      code: McpErrorCode;
      message: string;
      retryAfterMs?: number;
      details?: Record<string, unknown>;
    };
  };
};

export class McpPlanError extends Error {
  public readonly code: "PLAN_LIMIT_EXCEEDED" | "PLAN_CAPABILITY_REQUIRED";
  public readonly details?: unknown;

  constructor(
    code: "PLAN_LIMIT_EXCEEDED" | "PLAN_CAPABILITY_REQUIRED",
    message: string,
    details?: unknown,
  ) {
    super(message);
    this.name = "McpPlanError";
    this.code = code;
    this.details = details;
  }
}

/**
 * A service refusal whose code is already known: it reaches the caller with
 * that code instead of one guessed from the message.
 */
export class McpServiceError extends Error {
  constructor(
    public readonly code: McpErrorCode,
    message: string,
    public readonly details?: Record<string, unknown>,
  ) {
    super(message);
    this.name = "McpServiceError";
  }
}

export function mcpError(
  code: McpErrorCode,
  message: string,
  opts?: { retryAfterMs?: number; details?: Record<string, unknown> },
): McpErrorEnvelope {
  return {
    isError: true,
    content: [{ type: "text", text: message }],
    _meta: {
      error: {
        code,
        message,
        ...(opts?.retryAfterMs !== undefined ? { retryAfterMs: opts.retryAfterMs } : {}),
        ...(opts?.details ? { details: opts.details } : {}),
      },
    },
  };
}

/**
 * Translate a service-layer error shape
 * (`{ error: "FORBIDDEN" | "NOT_FOUND" | "VALIDATION" | "PLAN_LIMIT_EXCEEDED" | "PLAN_CAPABILITY_REQUIRED", message: string, details?: unknown }`)
 * into an MCP error envelope. Unknown service error codes fall through to
 * INTERNAL so they are never silently swallowed.
 */
export function serviceErrorToMcp(
  e: { error: string; message: string; details?: unknown },
): McpErrorEnvelope {
  switch (e.error) {
    case "PLAN_LIMIT_EXCEEDED":
      return mcpError("PLAN_LIMIT_EXCEEDED", e.message, {
        details: e.details as Record<string, unknown> | undefined,
      });
    case "PLAN_CAPABILITY_REQUIRED":
      return mcpError("PLAN_CAPABILITY_REQUIRED", e.message, {
        details: e.details as Record<string, unknown> | undefined,
      });
    case "FORBIDDEN":
      return mcpError("FORBIDDEN", e.message);
    case "NOT_FOUND":
      return mcpError("NOT_FOUND", e.message);
    case "VALIDATION":
      return mcpError("VALIDATION", e.message);
    default:
      return mcpError("INTERNAL", e.message || "Unknown service error");
  }
}


/**
 * Thrown by `scope-guard.requireScope` when a tool requires a scope the
 * connection did not grant. The plugin layer catches it and maps to
 * INSUFFICIENT_SCOPE.
 */
export class InsufficientScopeError extends Error {
  constructor(public required: string) {
    super(`Missing required scope: ${required}`);
    this.name = "InsufficientScopeError";
  }
}
