/**
 * One place to stand in for the cloud sign-in adapter in core tests (spec 081 T030).
 * The session token the test sends is read as the person's subject id (`sub`).
 */
import { vi } from "vitest";
import type { User } from "@prisma/client";
import type { VerifiedSessionToken } from "../edition/ports.js";
import { getPort, setEditionPorts } from "../edition/registry.js";

export const verifySessionTokenMock = vi.fn();
export const deleteIdentityMock = vi.fn(async (_user: User) => undefined);
export const renameIdentityMock = vi.fn(async () => undefined);

/** Maps `verifySessionToken(token)` → `{ sub: token, … }`, like the old `@clerk/backend` mock. */
export function installAuthPortSessionStub(): void {
  verifySessionTokenMock.mockImplementation(
    async (token: string): Promise<VerifiedSessionToken> => ({
      sub: token,
      sid: null,
      fva: null,
    }),
  );
  deleteIdentityMock.mockReset();
  deleteIdentityMock.mockImplementation(async (user: User) => {
    if (process.env["ACCOUNT_CLOSURE_KEEP_IDENTITY"] === "1") return;
    if (user.clerkId.startsWith("placeholder_")) return;
  });
  renameIdentityMock.mockReset();
  renameIdentityMock.mockImplementation(async () => undefined);
  const base = getPort("auth");
  setEditionPorts(
    {
      auth: {
        ...base,
        localAccounts: false,
        isConfigured: () => true,
        verifySessionToken: verifySessionTokenMock,
        deleteIdentity: deleteIdentityMock,
        renameIdentity: renameIdentityMock,
      },
    },
    "cloud",
  );
}