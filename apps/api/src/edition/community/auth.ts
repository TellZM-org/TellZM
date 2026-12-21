import type { User } from "@prisma/client";
import { prisma } from "@axon/db";
import {
  fvaFromSessionTimes,
  verifySessionTokenSignature,
} from "../../services/auth/session-token.js";
import { findLiveSessionById } from "../../services/auth/session.service.js";
import { purgeLocalAuthData } from "../../services/auth/local-auth-cleanup.service.js";
import type { AuthPort, AuthProvisionContext } from "../ports.js";

export const communityAuth: AuthPort = {
  localAccounts: true,

  isConfigured(): boolean {
    const secret = process.env["AUTH_SECRET"];
    return typeof secret === "string" && secret.length >= 32;
  },

  async verifySessionToken(token: string) {
    const claims = verifySessionTokenSignature(token);
    // On every request, so that an ended session stops at once and not after the token's 60 seconds.
    const session = claims && (await findLiveSessionById(prisma, claims.sid));
    if (!claims || !session || session.sub !== claims.sub) throw new Error("INVALID_SESSION_TOKEN");
    // From the session, not from the token: the token can be 60 seconds older than the set-up of two-step.
    return { sub: claims.sub, fva: fvaFromSessionTimes(session.createdAt, session.secondFactorAt), sid: claims.sid };
  },

  async provisionUser(_sub: string, _context: AuthProvisionContext) {
    return null;
  },

  async deleteIdentity(user: User) {
    await purgeLocalAuthData(prisma, user.id);
  },

  async renameIdentity(_user: User, _name: string) {
    /* No external identity provider in the community edition. */
  },
};
