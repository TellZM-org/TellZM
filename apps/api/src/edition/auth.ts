import type { User } from "@prisma/client";
import type { AuthPort } from "./ports.js";
import { AuthProvisionError } from "./ports.js";
import { getPort } from "./registry.js";
import type { ServiceResult } from "../lib/service-result.js";

export type { AuthProvisionContext, VerifiedSessionToken } from "./ports.js";
export { AuthProvisionError };

/** Looked up at each call: the edition is chosen after this module is imported. */
export const isConfigured = (
  ...args: Parameters<AuthPort["isConfigured"]>
): ReturnType<AuthPort["isConfigured"]> => getPort("auth").isConfigured(...args);

export const verifySessionToken = (
  ...args: Parameters<AuthPort["verifySessionToken"]>
): ReturnType<AuthPort["verifySessionToken"]> => getPort("auth").verifySessionToken(...args);

export const provisionUser = (
  ...args: Parameters<AuthPort["provisionUser"]>
): ReturnType<AuthPort["provisionUser"]> => getPort("auth").provisionUser(...args);

export const deleteIdentity = (
  ...args: Parameters<AuthPort["deleteIdentity"]>
): ReturnType<AuthPort["deleteIdentity"]> => getPort("auth").deleteIdentity(...args);

export const renameIdentity = (
  ...args: Parameters<AuthPort["renameIdentity"]>
): ReturnType<AuthPort["renameIdentity"]> => getPort("auth").renameIdentity(...args);

export async function createSignInTicket(user: User): Promise<ServiceResult<{ ticket: string }>> {
  const mint = getPort("auth").createSignInTicket;
  if (!mint) {
    return { error: "TICKET_FAILED", message: "Sign-in could not be completed" };
  }
  return mint(user);
}
