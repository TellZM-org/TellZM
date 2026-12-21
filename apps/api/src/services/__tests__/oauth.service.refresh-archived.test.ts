/**
 * Final-fixes review, Fix 1(c) — `refreshAccessToken` never checked the
 * connection's underlying user at all. Even after Fix 1(a) makes
 * `archiveUser` set `AssistantConnection.revokedAt`, this is a second,
 * independent guard: a connection whose revocation didn't land (a row
 * created before this fix, or a failed write) must still be refused a new
 * token pair once its user is archived. Without either guard, an archived
 * person could refresh 1-hour access tokens indefinitely off a 90-day
 * refresh token and keep full MCP read/write tool access.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { refreshAccessToken, hashToken, OAuthError } from "../oauth.service.js";

let archived: string, active: string, oauthClientId: string, clientId: string, workspaceId: string;

beforeEach(async () => {
  await prisma.assistantConnection.deleteMany({});
  await prisma.oAuthClient.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  archived = (
    await prisma.user.create({
      data: { clerkId: "user_refarch", email: "refarch@example.com", name: "Gone", deletedAt: new Date() },
    })
  ).id;
  active = (
    await prisma.user.create({ data: { clerkId: "user_refactive", email: "refactive@example.com", name: "Here" } })
  ).id;

  clientId = "client_refresh_archived";
  const client = await prisma.oAuthClient.create({
    data: { name: "Claude", vendor: "anthropic", clientId, redirectUris: ["https://example.com/cb"] },
  });
  oauthClientId = client.id;

  workspaceId = (
    await prisma.workspace.create({
      data: { name: "Alpha", slug: "alpha-refresh-archived", company: { create: { name: "Co", slug: "co-refresh-archived" } } },
    })
  ).id;
});

async function makeConnection(userId: string, refreshToken: string, opts?: { revokedAt?: Date }) {
  return prisma.assistantConnection.create({
    data: {
      userId,
      workspaceId,
      oauthClientId,
      scopes: ["tasks.read"],
      accessTokenHash: hashToken(`ax_${refreshToken}`),
      refreshTokenHash: hashToken(refreshToken),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      refreshTokenExpiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 90),
      revokedAt: opts?.revokedAt ?? null,
    },
  });
}

describe("refreshAccessToken refuses an archived user", () => {
  it("refuses a refresh token belonging to an archived user even when the connection itself was never revoked", async () => {
    // Simulates a connection row created before Fix 1(a) — revokedAt was
    // never set even though the user is archived. This is exactly the case
    // the independent user-load guard exists for.
    await makeConnection(archived, "rx_archived_unrevoked");

    await expect(
      refreshAccessToken(prisma, { refreshToken: "rx_archived_unrevoked", clientId }),
    ).rejects.toThrow(OAuthError);
  });

  it("refuses a revoked connection (the Fix 1(a) path)", async () => {
    await makeConnection(active, "rx_revoked_conn", { revokedAt: new Date() });

    await expect(
      refreshAccessToken(prisma, { refreshToken: "rx_revoked_conn", clientId }),
    ).rejects.toThrow(OAuthError);
  });

  it("still mints a new token pair for an active user's live connection", async () => {
    await makeConnection(active, "rx_active_conn");

    const result = await refreshAccessToken(prisma, { refreshToken: "rx_active_conn", clientId });
    expect(result.accessToken).toMatch(/^ax_/);
    expect(result.refreshToken).toMatch(/^rx_/);
  });
});
