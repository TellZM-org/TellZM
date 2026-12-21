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
