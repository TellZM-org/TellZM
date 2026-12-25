import { describe, it, expect, afterAll, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";
import {
  seedTwoWorkspaces,
  teardownAuthzHarness,
  type TwoWorkspaceWorld,
} from "../../../routes/__tests__/authz-harness.js";

/**
 * Spec 078 T223 — owner decision 2026-12-13: a workspace GUEST may not write
 * data-table records. The REST routes refuse via requireRecordAccess
 * (minRole MEMBER); the assistant tools must refuse the same way. Since
 * 2026-12-24 a table is closed to guests altogether, except the one of a
 * space (services/base/table-access.ts), so the write rule is tested there.
 *
 * The connection under test is a guest WITH MCP access (use_mcp_tools granted
 * through a custom role) — the built-in Guest role never reaches the tool
 * layer (the generic gate refuses with MCP_DISABLED_ROLE first), but a
 * workspace can grant MCP access to a guest-role membership, and then the
 * per-tool role check below is the only line of defence.
 */

const { hasCapabilityMock } = vi.hoisted(() => ({
  hasCapabilityMock: vi.fn(async (): Promise<boolean> => true),
}));

vi.mock("../../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../edition/entitlements.js")>();
  return {
    ...actual,
    getMcpLimits: vi.fn(async () => ({
      allowMcpConnections: true,
      maxMcpConnections: 5,
      mcpRateLimitPerMinute: 6000,
      mcpAllowWriteScopes: true,
    })),
  };
});
vi.mock("../../permission-resolver.service.js", () => ({ hasCapability: hasCapabilityMock }));
vi.mock("../audit.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../audit.js")>();
  return { ...actual, recordInvocation: vi.fn(async () => {}) };
});
vi.mock("../../entity-snapshot/mcp-versioned-tools.js", () => ({
  maybeSnapshotAfterMcpTool: vi.fn(async () => {}),
}));

type Content = Array<{ type: string; text?: string }>;
type ToolRes = { isError?: boolean; content: Content; _meta?: { error?: { code?: string } } };
const asText = (r: ToolRes): string => r.content.find((c) => c.type === "text")?.text ?? "";
const errCode = (r: ToolRes): string | undefined => r._meta?.error?.code;

const ALL_SCOPES = [
  "tasks.read", "tasks.write",
  "projects.read", "projects.write",
  "routines.read", "routines.write",
  "datapoints.read", "datapoints.write",
  "base.read", "base.write",
  "reports.read", "reports.write",
  "gtd.read", "gtd.write",
  "pages.read", "pages.write",
  "forms.read", "forms.write",
  "calendar.read", "calendar.write",
  "apps.read", "apps.write",
  "teams.read", "teams.write",
  "diagrams.read", "diagrams.write",
  "audit.read",
  "space.read", "space.write",
];

function connectionFor(userId: string, workspaceId: string): ResolvedConnection {
  return {
    id: `conn_${workspaceId}`, userId, workspaceId, oauthClientId: "client_1",
    scopes: ALL_SCOPES, workspacePolicyMode: null, workspacePolicyIds: [],
    createdAt: new Date(), accessTokenExpiresAt: new Date(Date.now() + 3600_000), revokedAt: null,
    accessTokenHash: "h", refreshTokenHash: "r", refreshTokenExpiresAt: new Date(Date.now() + 3600_000),
    lastUsedAt: null, label: null, resourceFilter: null, revokedTools: [], toolProfile: null,
    oauthClient: { vendor: "anthropic", name: "Claude" },
  };
}

async function connect(userId: string, workspaceId: string): Promise<Client> {
  const server = await buildMcpServer(connectionFor(userId, workspaceId), { prisma });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  const client = new Client({ name: "test", version: "0.0.0" });
  await client.connect(clientTransport);
  return client;
}

const call = async (c: Client, name: string, args: Record<string, unknown>): Promise<ToolRes> =>
  (await c.callTool({ name, arguments: args })) as unknown as ToolRes;

const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;

afterAll(async () => {
  await teardownAuthzHarness();
});

describe("MCP base tools — a workspace GUEST may not write records (owner decision 2026-12-13)", () => {
  async function seed(): Promise<{
    world: TwoWorkspaceWorld;
    tableId: string;
    nameFieldId: string;
    relFieldId: string;
    recordId: string;
    record2Id: string;
  }> {
    const world = await seedTwoWorkspaces();
    const wsId = world.a.workspace.id;
    const ownerId = world.a.owner.id;

    // The mocked hasCapability above grants the guest MCP access, so the call
    // passes the generic gate and reaches the per-tool role check.

    const table = await prisma.baseTable.create({
      data: { workspaceId: wsId, name: "GuestWrite T", createdById: ownerId },
    });
    const nameField = await prisma.baseField.create({
      data: { tableId: table.id, name: "Name", type: "text", config: json({}), position: 0, isPrimary: true },
    });
    const relField = await prisma.baseField.create({
      data: {
        tableId: table.id, name: "Rel", type: "relation", position: 1,
        config: json({ type: "relation", targetTableId: table.id, cardinality: "many_to_many" }),
      },
    });
    await prisma.baseTable.update({ where: { id: table.id }, data: { primaryFieldId: nameField.id } });
    const record = await prisma.baseRecord.create({
      data: { tableId: table.id, createdById: ownerId, values: json({ [nameField.id]: "one" }) },
    });
    const record2 = await prisma.baseRecord.create({
      data: { tableId: table.id, createdById: ownerId, values: json({ [nameField.id]: "two" }) },
    });
    return { world, tableId: table.id, nameFieldId: nameField.id, relFieldId: relField.id, recordId: record.id, record2Id: record2.id };
  }

  it("refuses create/update/upsert/bulk/delete and manage_record_links writes with FORBIDDEN, keeps reads, and leaves rows unchanged", async () => {
    const fx = await seed();
    const guest = await connect(fx.world.a.guest.id, fx.world.a.workspace.id);
    const space = await prisma.space.create({
      data: { workspaceId: fx.world.a.workspace.id, tableId: fx.tableId, name: "S", slug: `s-${fx.tableId}`, createdById: fx.world.a.owner.id },
    });
    await prisma.spaceRole.create({
      data: { spaceId: space.id, subjectType: "user", subjectId: fx.world.a.member.id, role: "manager" },
    });

    // Reads of the space's table stay open to a guest
    const read = await call(guest, "get_base_record", { recordId: fx.recordId });
    expect(read.isError, asText(read).slice(0, 200)).toBeFalsy();
    const list = await call(guest, "list_base_records", { sourceKind: "custom", sourceId: fx.tableId });
    expect(list.isError, asText(list).slice(0, 200)).toBeFalsy();

    // Every write is refused with the FORBIDDEN code
    const writes: Array<{ name: string; args: Record<string, unknown> }> = [
      { name: "create_base_record", args: { tableId: fx.tableId, values: { [fx.nameFieldId]: "x" } } },
      { name: "update_base_record", args: { recordId: fx.recordId, values: { [fx.nameFieldId]: "x" } } },
      { name: "upsert_base_record", args: { tableId: fx.tableId, match: { [fx.nameFieldId]: "one" }, values: { [fx.nameFieldId]: "x" } } },
      {
        name: "bulk_records",
        args: { tableId: fx.tableId, operations: [{ op: "create", values: { [fx.nameFieldId]: "x" } }] },
      },
      { name: "delete_base_record", args: { recordId: fx.recordId } },
    ];
    for (const w of writes) {
      const res = await call(guest, w.name, w.args);
      expect(res.isError, `${w.name} wrote as guest: ${asText(res).slice(0, 200)}`).toBe(true);
      expect(errCode(res), `${w.name} code`).toBe("FORBIDDEN");
    }

    // Control: a plain MEMBER of the same workspace keeps every write —
    // including creating the link the guest will then fail to delete.
    const member = await connect(fx.world.a.member.id, fx.world.a.workspace.id);
    const created = await call(member, "create_base_record", {
      tableId: fx.tableId, values: { [fx.nameFieldId]: "member row" },
    });
    expect(created.isError, asText(created).slice(0, 200)).toBeFalsy();
    const patched = await call(member, "update_base_record", {
      recordId: fx.record2Id, values: { [fx.nameFieldId]: "member edit" },
    });
    expect(patched.isError, asText(patched).slice(0, 200)).toBeFalsy();
    const linkOk = await call(member, "manage_record_links", {
      action: "create", recordId: fx.recordId, fieldId: fx.relFieldId, targetRecordId: fx.record2Id,
    });
    expect(linkOk.isError, asText(linkOk).slice(0, 200)).toBeFalsy();

    // manage_record_links delete is also a write — the guest is refused
    const link = await prisma.baseRecordLink.findFirstOrThrow({
      where: { fieldId: fx.relFieldId, sourceRecordId: fx.recordId, targetRecordId: fx.record2Id },
    });
    const del = await call(guest, "manage_record_links", { action: "delete", recordId: fx.recordId, linkId: link.id });
    expect(del.isError, `manage_record_links delete wrote as guest: ${asText(del).slice(0, 200)}`).toBe(true);
    expect(errCode(del)).toBe("FORBIDDEN");

    // Nothing changed
    expect(await prisma.baseRecord.count({ where: { tableId: fx.tableId } })).toBe(3);
    expect(
      (await prisma.baseRecord.findUniqueOrThrow({ where: { id: fx.recordId } })).values,
    ).toEqual(json({ [fx.nameFieldId]: "one" }));
    expect(await prisma.baseRecordLink.count({ where: { id: link.id } })).toBe(1);

    await guest.close();
    await member.close();
  });

  it("closes every table tool to a guest, for a table outside a space", async () => {
    const fx = await seed();
    await prisma.baseView.create({
      data: {
        workspaceId: fx.world.a.workspace.id, sourceKind: "custom", sourceId: fx.tableId, name: "Closed view",
        type: "table", privacy: "workspace", createdById: fx.world.a.owner.id, config: json({}),
      },
    });
    const calls: Array<[string, Record<string, unknown>]> = [
      ["get_base_table", { tableId: fx.tableId }],
      ["list_base_records", { sourceKind: "custom", sourceId: fx.tableId }],
      ["query_base_records", { sourceKind: "custom", sourceId: fx.tableId, filter: { op: "and", children: [] } }],
      ["search_base_records", { tableId: fx.tableId, query: "one" }],
      ["get_base_record", { recordId: fx.recordId }],
      ["list_base_views", { sourceId: fx.tableId }],
      ["export_base_table", { tableId: fx.tableId }],
      ["manage_record_links", { action: "list", recordId: fx.recordId }],
      ["create_base_record", { tableId: fx.tableId, values: { [fx.nameFieldId]: "x" } }],
      ["update_base_record", { recordId: fx.recordId, values: { [fx.nameFieldId]: "x" } }],
      ["delete_base_record", { recordId: fx.recordId }],
      ["create_base_table", { name: "Mine" }],
    ];
    const guest = await connect(fx.world.a.guest.id, fx.world.a.workspace.id);
    const member = await connect(fx.world.a.member.id, fx.world.a.workspace.id);
    for (const [name, args] of calls) {
      const refused = await call(guest, name, args);
      expect(refused.isError, `${name}: ${asText(refused).slice(0, 200)}`).toBe(true);
      expect(asText(refused)).not.toMatch(/GuestWrite T|Closed view|"one"/);
      const allowed = await call(member, name, args);
      expect(allowed.isError, `CONTROL ${name}: ${asText(allowed).slice(0, 200)}`).toBeFalsy();
    }
    expect(asText(await call(guest, "list_base_tables", {}))).not.toContain(fx.tableId);
    expect(asText(await call(member, "list_base_tables", {}))).toContain(fx.tableId);
    await guest.close();
    await member.close();
  });
});
