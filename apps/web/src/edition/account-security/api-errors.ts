import { ApiError } from "../../lib/api-client";
import { AuthApiError } from "../local-auth/auth-fetch";
import { authErrorMessage } from "../auth-screens/messages";

const locale = "en" as const;

export function apiRefusalMessage(err: unknown): string {
  if (err instanceof ApiError) {
    return authErrorMessage(new AuthApiError(err.code, err.message, err.status, err.details), locale);
  }
  return authErrorMessage(err, locale);
}
