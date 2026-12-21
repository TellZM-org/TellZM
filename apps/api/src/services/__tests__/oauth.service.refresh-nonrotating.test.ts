/**
 * MCP OAuth refresh-stability fix.
 *
 * `refreshAccessToken` intentionally does NOT rotate the refresh token: it mints
 * a fresh access token but returns the SAME refresh token the client sent, and
 * leaves the stored `refreshTokenHash` unchanged. Rotating it dropped the MCP
 * connector to "not reachable" whenever a refresh response was lost or two
 * refreshes raced (the loser held a dead token → invalid_grant). These tests pin
 * that behavior so a future change can't silently reintroduce rotation.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../__tests__/setup.js";
import { refreshAccessToken, hashToken } from "../oauth.service.js";

let active: string, oauthClientId: string, clientId: string, workspaceId: string;

beforeEach(async () => {
  await prisma.assistantConnection.deleteMany({});
  await prisma.oAuthClient.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  active = (
    await prisma.user.create({ data: { clerkId: "user_nonrot", email: "nonrot@example.com", name: "Here" } })
  ).id;

  clientId = "client_refresh_nonrotating";
  oauthClientId = (
    await prisma.oAuthClient.create({
      data: { name: "Claude", vendor: "anthropic", clientId, redirectUris: ["https://example.com/cb"] },
    })
  ).id;

  workspaceId = (
    await prisma.workspace.create({
      data: {
        name: "Alpha",
        slug: "alpha-refresh-nonrotating",
        company: { create: { name: "Co", slug: "co-refresh-nonrotating" } },
      },
    })
  ).id;
});

async function makeConnection(refreshToken: string) {
  return prisma.assistantConnection.create({
    data: {
      userId: active,
      workspaceId,
      oauthClientId,
      scopes: ["tasks.read"],
      accessTokenHash: hashToken(`ax_${refreshToken}`),
      refreshTokenHash: hashToken(refreshToken),
      accessTokenExpiresAt: new Date(Date.now() + 1000),
      refreshTokenExpiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 90),
      revokedAt: null,
    },
  });
}

describe("refreshAccessToken does not rotate the refresh token", () => {
  it("returns the SAME refresh token and a new access token, with a 12h TTL", async () => {
    const conn = await makeConnection("rx_stable_one");
    const before = await prisma.assistantConnection.findUniqueOrThrow({ where: { id: conn.id } });

    const result = await refreshAccessToken(prisma, { refreshToken: "rx_stable_one", clientId });

    expect(result.refreshToken).toBe("rx_stable_one"); // unchanged, not rotated
    expect(result.accessToken).toMatch(/^ax_/);
    expect(result.expiresIn).toBe(60 * 60 * 12); // #3: 12h access TTL
    expect(result.connectionId).toBe(conn.id); // #5: attribution for logging

    const after = await prisma.assistantConnection.findUniqueOrThrow({ where: { id: conn.id } });
    expect(after.refreshTokenHash).toBe(before.refreshTokenHash); // stored refresh hash untouched
    expect(after.accessTokenHash).not.toBe(before.accessTokenHash); // access hash rotated
    expect(after.accessTokenHash).toBe(hashToken(result.accessToken));
    // refresh expiry slides forward so continuously-used connections never hit the 90d wall
    expect(after.refreshTokenExpiresAt!.getTime()).toBeGreaterThanOrEqual(before.refreshTokenExpiresAt!.getTime());
  });

  it("accepts the same refresh token on a second refresh (the anti-flap property)", async () => {
    await makeConnection("rx_stable_two");

    const first = await refreshAccessToken(prisma, { refreshToken: "rx_stable_two", clientId });
    // Same token again — this is what a lost response or a concurrent refresh
    // replays. Under rotation it would 400 invalid_grant; here it must succeed.
    const second = await refreshAccessToken(prisma, { refreshToken: "rx_stable_two", clientId });

    expect(first.refreshToken).toBe("rx_stable_two");
    expect(second.refreshToken).toBe("rx_stable_two");
    expect(second.accessToken).toMatch(/^ax_/);
  });
});
