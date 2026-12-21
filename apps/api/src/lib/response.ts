import type { PaginationMeta, SuccessResponse, ErrorResponse } from "@axon/shared-types";

export function success<T>(data: T, meta?: PaginationMeta): SuccessResponse<T> {
  const response: SuccessResponse<T> = { success: true, data };
  if (meta) {
    response.meta = meta;
  }
  return response;
}

export function error(code: string, message: string, details?: unknown): ErrorResponse {
  const response: ErrorResponse = {
    success: false,
    error: { code, message },
  };
  if (details !== undefined) {
    response.error.details = details;
  }
  return response;
}

export { isPlanError, sendPlanError, type PlanErrorCode, type PlanDetailedError } from "./service-result.js";

