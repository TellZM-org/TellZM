import type { FastifyReply } from "fastify";
import type { AuthRefusal, AuthRefusalCode } from "../services/auth/refusals.js";
import { error } from "./response.js";

const STATUS: Record<AuthRefusalCode, number> = {
  AUTH_WRONG_CURRENT_PASSWORD: 401,
  AUTH_INVALID_CREDENTIALS: 401,
  AUTH_INVALID_CODE: 401,
  AUTH_CHALLENGE_EXPIRED: 401,
  AUTH_NO_SESSION: 401,
  AUTH_LINK_INVALID: 400,
  AUTH_TWO_STEP_STATE: 409,
  AUTH_PASSWORD_REJECTED: 422,
  AUTH_TOO_MANY_ATTEMPTS: 429,
  AUTH_BUSY: 503,
};

/** Every route that answers a refusal of the sign-in services uses this one. */
export function refuse(reply: FastifyReply, refusal: AuthRefusal): FastifyReply {
  const { retryAfterSeconds } = (refusal.details ?? {}) as { retryAfterSeconds?: number };
  if (retryAfterSeconds !== undefined) void reply.header("Retry-After", String(retryAfterSeconds));
  return reply.status(STATUS[refusal.error]).send(error(refusal.error, refusal.message, refusal.details));
}
