/**
 * Spec 080, T033: the assistant tools for tags and checklist items write through the services,
 * so each write leaves its activity row (and the same publishing the REST routes get).
 * Connects through the in-memory MCP client, as tools.tenancy.test.ts does.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { prisma } from "../../../__tests__/setup.js";
import { buildMcpServer } from "../mcp-server.js";
import type { ResolvedConnection } from "../../oauth.service.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";

if (!process.env["ENCRYPTION_KEY"]) {
  process.env["ENCRYPTION_KEY"] = "aa".repeat(32);
}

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
vi.mock("../../../lib/realtime-slot.js", () => ({ getRealtimeSocketService: vi.fn() }));
vi.mock("../../outbound-events/event-bus.js", () => ({ emitEvent: vi.fn(async () => undefined) }));
vi.mock("../../workflow/events.js", () => ({
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

type ToolRes = { isError?: boolean; content: Array<{ type: string; text?: string }> };

const ALL_SCOPES = ["tasks.read", "tasks.write"];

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

let world: TwoWorkspaceWorld;
let client: Client;
let taskId: string;
let tagId: string;
let itemId: string;

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  const a = world.a;
  const project = await prisma.project.create({
    data: { workspaceId: a.workspace.id, name: "P", slug: `p-${Math.random().toString(36).slice(2, 8)}` },
  });
  const task = await prisma.task.create({
    data: { projectId: project.id, workspaceId: a.workspace.id, title: "T", status: "todo", creatorId: a.owner.id },
  });
  const tag = await prisma.tag.create({ data: { workspaceId: a.workspace.id, name: "urgent", color: "#7C6FF7" } });
  const item = await prisma.checklistItem.create({ data: { taskId: task.id, title: "Step one" } });
  taskId = task.id;
  tagId = tag.id;
  itemId = item.id;
  client = await connect(a.owner.id, a.workspace.id);
});

describe("assistant tools write through the services", () => {
  it("add_tag_to_task and remove_tag_from_task leave a tag activity row each", async () => {
    const added = await call(client, "add_tag_to_task", { taskId, tagId });
    expect(added.isError).not.toBe(true);
    expect(await prisma.taskTag.count({ where: { taskId, tagId } })).toBe(1);
    expect(await prisma.activityLog.count({ where: { taskId, type: "tag_added" } })).toBe(1);

    const removed = await call(client, "remove_tag_from_task", { taskId, tagId });
    expect(removed.isError).not.toBe(true);
    expect(await prisma.taskTag.count({ where: { taskId, tagId } })).toBe(0);
    expect(await prisma.activityLog.count({ where: { taskId, type: "tag_removed" } })).toBe(1);
  });

  it("toggle_checklist_item completes the item and leaves a checklist activity row", async () => {
    const res = await call(client, "toggle_checklist_item", { taskId, itemId, checked: true });
    expect(res.isError).not.toBe(true);
    expect((await prisma.checklistItem.findUnique({ where: { id: itemId } }))?.isCompleted).toBe(true);
    expect(await prisma.activityLog.count({ where: { taskId, type: "checklist_completed" } })).toBe(1);
  });

  it("flag_checklist_item writes the flag and refreshes the item's flag count", async () => {
    const res = await call(client, "flag_checklist_item", { itemId, reason: "unclear" });
    expect(res.isError).not.toBe(true);
    expect(await prisma.checklistFeedbackFlag.count({ where: { checklistItemId: itemId } })).toBe(1);
    expect((await prisma.checklistItem.findUnique({ where: { id: itemId } }))?.flagCount).toBe(1);
  });
});
