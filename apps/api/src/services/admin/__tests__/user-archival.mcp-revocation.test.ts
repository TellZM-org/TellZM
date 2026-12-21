/**
 * Final-fixes review, Fix 1(a) — archiving a user revoked workspace/company
 * membership but never touched their MCP connections. An archived user's
 * `AssistantConnection` rows kept a live access token (1h TTL) and refresh
 * token (90d TTL) that mcp.route.ts / oauth.service.ts had no way to reject,
 * so archival did not actually revoke MCP access at all — the "nothing is
 * ever deleted" rule means this must be a field update (`revokedAt`), not a
 * row removal.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { archiveUser } from "../user-archival.service.js";
import { hashToken } from "../../oauth.service.js";
import { isServiceError } from "../../../lib/service-result.js";
import type { ArchivalAuditActor } from "@axon/shared-types";

const ACTOR: ArchivalAuditActor = { id: "test-actor", email: "actor@example.com", name: "Actor" };

let sara: string, oauthClientId: string, connectionId: string;

beforeEach(async () => {
  await prisma.assistantConnection.deleteMany({});
  await prisma.oAuthClient.deleteMany({});
  await prisma.workspaceMember.deleteMany({});
  await prisma.workspace.deleteMany({});
  await prisma.company.deleteMany({});
  await prisma.user.deleteMany({});

  sara = (
    await prisma.user.create({
      data: { clerkId: "user_mcprev", email: "mcprev@example.com", name: "Sara" },
    })
  ).id;

  const ws = await prisma.workspace.create({
    data: { name: "Alpha", slug: "alpha-mcprev", company: { create: { name: "Co", slug: "co-mcprev" } } },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: sara, isActive: true } });

  const client = await prisma.oAuthClient.create({
    data: { name: "Claude", vendor: "anthropic", clientId: "client_mcprev", redirectUris: ["https://example.com/cb"] },
  });
  oauthClientId = client.id;

  const connection = await prisma.assistantConnection.create({
    data: {
      userId: sara,
      workspaceId: ws.id,
      oauthClientId,
      scopes: ["tasks.read"],
      accessTokenHash: hashToken("ax_mcprev_access"),
      refreshTokenHash: hashToken("rx_mcprev_refresh"),
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      refreshTokenExpiresAt: new Date(Date.now() + 1000 * 60 * 60 * 24 * 90),
    },
  });
  connectionId = connection.id;
});

describe("archiveUser revokes AssistantConnection rows — never deletes them", () => {
  it("sets revokedAt on every live connection for the archived user", async () => {
    const result = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);

    const connection = await prisma.assistantConnection.findUnique({ where: { id: connectionId } });
    // The row survives — this feature never deletes anything.
    expect(connection).not.toBeNull();
    expect(connection?.revokedAt).not.toBeNull();
    // Token hashes are untouched — revocation is a flag, not a token rotation.
    expect(connection?.accessTokenHash).toBe(hashToken("ax_mcprev_access"));
  });

  it("does not revoke another user's connection", async () => {
    const ali = (
      await prisma.user.create({ data: { clerkId: "user_mcprev2", email: "mcprev2@example.com", name: "Ali" } })
    ).id;
    const ws2 = await prisma.workspace.create({
      data: { name: "Beta", slug: "beta-mcprev", company: { create: { name: "Co2", slug: "co2-mcprev" } } },
    });
    await prisma.workspaceMember.create({ data: { workspaceId: ws2.id, userId: ali, isActive: true } });
    const aliConnection = await prisma.assistantConnection.create({
      data: {
        userId: ali,
        workspaceId: ws2.id,
        oauthClientId,
        scopes: ["tasks.read"],
        accessTokenHash: hashToken("ax_mcprev_ali"),
        refreshTokenHash: hashToken("rx_mcprev_ali"),
        accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      },
    });

    const result = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);

    const untouched = await prisma.assistantConnection.findUnique({ where: { id: aliConnection.id } });
    expect(untouched?.revokedAt).toBeNull();
  });

  it("leaves an already-revoked connection's revokedAt timestamp alone", async () => {
    const revokedAt = new Date("2026-01-01T00:00:00.000Z");
    await prisma.assistantConnection.update({ where: { id: connectionId }, data: { revokedAt } });

    const result = await archiveUser(prisma, sara, { reassignments: [] }, ACTOR);
    if (isServiceError(result)) throw new Error(`unexpected error: ${result.error}`);

    const connection = await prisma.assistantConnection.findUnique({ where: { id: connectionId } });
    expect(connection?.revokedAt?.toISOString()).toBe(revokedAt.toISOString());
  });
});
