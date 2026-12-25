import { ApiError } from "./api-client";

/**
 * The server's own answer that something is not there for this person: closed, deleted, or never there (spec 086,
 * FR-007: the three look the same). Not one of them: a lost connection, an answer of a proxy in front of the API
 * (it has no code), and the sign-in rule of a company, which refuses everything until the person has met it.
 */
export function isClosedAnswer(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.status === 404 || error.status === 403) &&
    error.code !== "UNKNOWN" &&
    error.code !== "AUTH_POLICY_VIOLATION"
  );
}
