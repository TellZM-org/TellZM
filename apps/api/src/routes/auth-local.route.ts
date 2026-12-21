/** The built-in sign-in, only where the edition has it (contracts/local-auth-api.md). */
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import {
  AuthConfirmPasswordBodySchema,
  AuthPasswordChangeBodySchema,
  AuthPasswordForgotBodySchema,
  AuthPasswordResetBodySchema,
  AuthSecondFactorBodySchema,
  AuthSignInBodySchema,
  AuthTotpConfirmBodySchema,
} from "@axon/shared-types";
import { success, error } from "../lib/response.js";
import { validate } from "../lib/validate.js";
import { clientAddress } from "../lib/client-address.js";
import { refuse } from "../lib/auth-refusal-reply.js";
import { clearSessionCookie, readSessionCookie, refuseOtherOrigin, setSessionCookie } from "../lib/auth-cookie.js";
import { PasswordVerifyBusyError } from "../services/auth/errors.js";
import { BUSY, type AuthRefusal, type AuthRefusalCode, type AuthResult } from "../services/auth/refusals.js";
import {
  changePassword,
  mailPasswordResetLink,
  refuseTooManyForgotten,
  resetPassword,
  type SignedInPerson,
} from "../services/auth/password-change.service.js";
import { disconnectLocalSessionSockets } from "../services/auth/session-cutoff.service.js";
import { endOtherSessions, endSession, listSessions } from "../services/auth/session.service.js";
import {
  completeSecondFactor,
  exchangeSessionCookie,
  signIn,
  signOut,
  type SignInResult,
  type Visitor,
} from "../services/auth/sign-in.service.js";
import {
  confirmTwoStep,
  renewRecoveryCodes,
  startTwoStep,
  turnOffTwoStep,
} from "../services/auth/two-step-settings.service.js";
import { getTwoStepStatus } from "../services/auth/two-step-status.service.js";

function answer<T>(reply: FastifyReply, result: AuthResult<T>): FastifyReply {
  return "error" in result ? refuse(reply, result) : reply.send(success(result.data));
}

type Handler = (request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply>;

/** Nothing here may be stored by a browser or proxy, and a full queue is the same 503 everywhere. */
function authRoute(handler: Handler): Handler {
  return async (request, reply) => {
    void reply.header("Cache-Control", "no-store");
    try {
      return await handler(request, reply);
    } catch (err) {
      if (err instanceof PasswordVerifyBusyError) return refuse(reply, BUSY);
      throw err;
    }
  };
}

/** For requests without a Bearer token: they must come from our own pages. */
function fromOwnPages(handler: Handler): Handler {
  return authRoute(async (request, reply) => {
    const refusal = refuseOtherOrigin(request);
    if (refusal) return reply.status(refusal.status).send(error(refusal.code, refusal.message));
    return handler(request, reply);
  });
}

function signedIn(
  handler: (person: SignedInPerson, request: FastifyRequest, reply: FastifyReply) => Promise<FastifyReply>,
): Handler {
  return authRoute(async (request, reply) => {
    const sessionId = request.authClaims?.sid;
    if (!request.user) return reply.status(401).send(error("UNAUTHORIZED", "Not authenticated"));
    if (request.authKind !== "clerk" || !sessionId) {
      return reply.status(403).send(error("FORBIDDEN", "Only a person who is signed in to the app can do this."));
    }
    const { id: userId, email } = request.user;
    return handler({ userId, email, sessionId, ipAddress: clientAddress(request) }, request, reply);
  });
}

function visitor(request: FastifyRequest): Visitor {
  return { ipAddress: clientAddress(request), userAgent: request.headers["user-agent"] ?? null };
}

function answerSignIn(reply: FastifyReply, result: AuthResult<SignInResult>): FastifyReply {
  if ("error" in result) return refuse(reply, result);
  if (result.data.kind === "second_factor") {
    return reply.send(success({ secondFactor: true, challenge: result.data.challenge }));
  }
  setSessionCookie(reply, result.data.sessionToken);
  return reply.send(success({ signedIn: true }));
}

export default async function authLocalRoute(fastify: FastifyInstance) {
  const { prisma, redis } = fastify;

  fastify.post("/auth/sign-in", fromOwnPages(async (request, reply) => {
    const body = validate(AuthSignInBodySchema, request.body);
    return answerSignIn(reply, await signIn(prisma, redis, { ...body, ...visitor(request) }));
  }));

  fastify.post("/auth/sign-in/second-factor", fromOwnPages(async (request, reply) => {
    const body = validate(AuthSecondFactorBodySchema, request.body);
    return answerSignIn(reply, await completeSecondFactor(prisma, redis, { ...body, ...visitor(request) }));
  }));

  fastify.post("/auth/token", fromOwnPages(async (request, reply) => {
    const result = await exchangeSessionCookie(prisma, readSessionCookie(request));
    if ("error" in result) clearSessionCookie(reply);
    return answer(reply, result);
  }));

  fastify.post("/auth/sign-out", fromOwnPages(async (request, reply) => {
    const ended = await signOut(prisma, readSessionCookie(request));
    if (ended) void disconnectLocalSessionSockets([ended]);
    clearSessionCookie(reply);
    return reply.send(success({ signedOut: true }));
  }));

  fastify.get("/auth/sessions", signedIn(async (person, _request, reply) => {
    return reply.send(success({ sessions: await listSessions(prisma, person.userId, person.sessionId) }));
  }));

  fastify.get("/auth/two-step", signedIn(async (person, _request, reply) => {
    return reply.send(success(await getTwoStepStatus(prisma, person.userId)));
  }));

  fastify.delete("/auth/sessions", signedIn(async (person, _request, reply) => {
    const ended = await endOtherSessions(prisma, person.userId, person.sessionId, "sign_out");
    void disconnectLocalSessionSockets(ended);
    return reply.send(success({ ended: ended.length }));
  }));

  fastify.delete<{ Params: { id: string } }>("/auth/sessions/:id", signedIn(async (person, request, reply) => {
    const { id: sessionId } = request.params as { id: string };
    const ended = await endSession(prisma, { sessionId, userId: person.userId, reason: "sign_out" });
    if (!ended) return reply.status(404).send(error("NOT_FOUND", "Session not found"));
    void disconnectLocalSessionSockets([ended]);
    return reply.send(success({ ended: 1 }));
  }));

  fastify.post("/auth/password", signedIn(async (person, request, reply) => {
    const body = validate(AuthPasswordChangeBodySchema, request.body);
    return answer(reply, await changePassword(prisma, redis, person, body));
  }));

  fastify.post("/auth/password/forgot", fromOwnPages(async (request, reply) => {
    const { email } = validate(AuthPasswordForgotBodySchema, request.body);
    const refusal = await refuseTooManyForgotten(redis, email, clientAddress(request));
    if (refusal) return refuse(reply, refusal);
    void mailPasswordResetLink(prisma, email).catch(() => {
      request.log.error("a password reset mail could not be sent"); // no address and no link in the log
    });
    return reply.send(success({ accepted: true }));
  }));

  fastify.post("/auth/password/reset", fromOwnPages(async (request, reply) => {
    const body = validate(AuthPasswordResetBodySchema, request.body);
    return answer(reply, await resetPassword(prisma, redis, { ...body, ipAddress: clientAddress(request) }));
  }));

  fastify.post("/auth/totp/start", signedIn(async (person, request, reply) => {
    const { password } = validate(AuthConfirmPasswordBodySchema, request.body);
    return answer(reply, await startTwoStep(prisma, redis, person, password));
  }));

  fastify.post("/auth/totp/confirm", signedIn(async (person, request, reply) => {
    const { code } = validate(AuthTotpConfirmBodySchema, request.body);
    return answer(reply, await confirmTwoStep(prisma, person, code));
  }));

  fastify.delete("/auth/totp", signedIn(async (person, request, reply) => {
    const { password } = validate(AuthConfirmPasswordBodySchema, request.body);
    return answer(reply, await turnOffTwoStep(prisma, redis, person, password));
  }));

  fastify.post("/auth/recovery-codes", signedIn(async (person, request, reply) => {
    const { password } = validate(AuthConfirmPasswordBodySchema, request.body);
    return answer(reply, await renewRecoveryCodes(prisma, redis, person, password));
  }));
}
