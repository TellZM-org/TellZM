import {
  mcpError,
  serviceErrorToMcp,
  McpPlanError,
  McpServiceError,
  type McpErrorCode,
  type McpErrorEnvelope,
} from "../../lib/mcp-errors.js";
import { isPlanError, type DetailedError } from "../../lib/service-result.js";

export {
  mcpError,
  serviceErrorToMcp,
  McpPlanError,
  McpServiceError,
  type McpErrorCode,
  type McpErrorEnvelope,
};

/**
 * If the service result is a plan limit or capability error,
 * throw an McpPlanError so the MCP pipeline returns the standard
 * tool error envelope with matching code and message.
 */
export function throwMcpIfPlanError(result: unknown): void {
  if (isPlanError(result)) {
    throw new McpPlanError(result.error, result.message, result.details);
  }
}

/**
 * Convert a plan service error directly into an MCP error envelope.
 */
export function handleMcpPlanError(err: DetailedError): McpErrorEnvelope {
  return serviceErrorToMcp(err);
}

/** What a tool throws for a refused service call. A missing right is said as such, with the sentence of the service (spec 088). */
export function toolError({ error, message = "Unknown error" }: { error?: string | undefined; message?: string | undefined }): Error {
  return error === "FORBIDDEN" ? new McpServiceError("FORBIDDEN", message) : new Error(message);
}
