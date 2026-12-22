/**
 * Spec 078 T211: the two assistant calls of the shipped intake-runner workflow
 * (packages/tellzm-vibecoding-skills/runner/n8n), made exactly as the nodes
 * write them, against the real `/mcp` route over HTTP, with each response fed
 * to the workflow's own parsing code. There is no n8n here, so this is what
 * stands in for a run.
 */
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { hashToken } from "../../services/oauth.service.js";
import mcpRoute from "../mcp.route.js";
import { createWorkspace } from "../../services/workspace.service.js";
import { isServiceError } from "../../lib/service-result.js";

vi.mock("../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../edition/entitlements.js")>();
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

type WorkflowNode = {
  name: string;
  parameters: {
    url?: string;
    method?: string;
    jsonBody?: string;
    jsCode?: string;
    headerParameters?: { parameters: { name: string; value: string }[] };
  };
};
type Item = { json: { entryId: string; status: string | null; tags: string[] } };

const workflowPath = fileURLToPath(
  new URL(
    "../../../../../packages/tellzm-vibecoding-skills/runner/n8n/intake-runner.workflow.json",
    import.meta.url,
  ),
);
const hasWorkflow = existsSync(workflowPath);
const workflow = hasWorkflow
  ? (JSON.parse(readFileSync(workflowPath, "utf8")) as { nodes: WorkflowNode[] })
  : ({ nodes: [] } as { nodes: WorkflowNode[] });

function node(name: string): WorkflowNode {
  const found = workflow.nodes.find((n) => n.name === name);
  if (!found) throw new Error(`workflow node not found: ${name}`);
  return found;
}

/** What n8n's HTTP Request node sends as Accept when the node sets none. */
const N8N_DEFAULT_ACCEPT =
  "application/json,text/html,application/xhtml+xml,application/xml,text/*;q=0.9, image/*;q=0.8, */*;q=0.7";

/** `=…{{$env.X}}…` → the value, the way n8n reads a templated string field. */
function template(value: string, env: Record<string, string>): string {
  return value.replace(/^=/, "").replace(/\{\{\s*\$env\.(\w+)\s*\}\}/g, (_m, key: string) => {
    const found = env[key];
    if (found === undefined) throw new Error(`env not provided: ${key}`);
    return found;
  });
}

async function send(
  name: string,
  env: Record<string, string>,
  json: Record<string, unknown>,
): Promise<{ status: number; body: unknown }> {
  const { url, method, jsonBody, headerParameters } = node(name).parameters;
  const headers: Record<string, string> = {
    accept: N8N_DEFAULT_ACCEPT,
    "content-type": "application/json",
  };
  for (const h of headerParameters?.parameters ?? []) {
    headers[h.name.toLowerCase()] = template(h.value, env);
  }
  const expression = /^=\{\{([\s\S]*)\}\}$/.exec(jsonBody ?? "")?.[1];
  if (!url || !method || !expression) throw new Error(`node is not a JSON request: ${name}`);
  const body = new Function("$env", "$json", `return (${expression});`)(env, json) as string;
  const res = await fetch(template(url, env), { method, headers, body });
  return { status: res.status, body: await res.json() };
}

function parse(name: string, env: Record<string, string>, response: unknown): Item[] {
  return new Function("$env", "$json", node(name).parameters.jsCode ?? "")(env, response) as Item[];
}

describe.skipIf(!hasWorkflow)("intake-runner workflow against /mcp", () => {
  const redis = new Redis(process.env["REDIS_URL"] as string);
  let app: FastifyInstance;
  let env: Record<string, string>;
  let readyId: string;
  let otherId: string;

  beforeEach(async () => {
    const user = await prisma.user.create({
      data: { clerkId: "user_runner", email: "runner@example.com", name: "Runner" },
    });
    const company = await prisma.company.create({ data: { name: "CoRunner", slug: "co-runner" } });
    await prisma.companyMember.create({
      data: { companyId: company.id, userId: user.id, role: "OWNER", isActive: true },
    });
    // through the service, so the member holds a real workspace role
    const created = await createWorkspace(prisma, user.id, {
      name: "Runner WS",
      slug: "runner-ws",
      companyId: company.id,
    });
    if (isServiceError(created)) throw new Error(created.message);
    const ws = await prisma.workspace.update({
      where: { id: created.data.id },
      data: { mcpEnabled: true },
    });
    const table = await prisma.baseTable.create({
      data: { workspaceId: ws.id, name: "Intake", createdById: user.id },
    });
    const field = async (name: string, type: "text", position: number) =>
      prisma.baseField.create({
        data: { tableId: table.id, name, type, config: {} as Prisma.InputJsonValue, position },
      });
    const title = await field("Name", "text", 0);
    const status = await field("Status", "text", 1);
    const tag = await field("Tag", "text", 2);
    const space = await prisma.space.create({
      data: { workspaceId: ws.id, tableId: table.id, name: "Intake", slug: "intake", createdById: user.id },
    });
    const entry = async (name: string, state: string) =>
      prisma.baseRecord.create({
        data: {
          tableId: table.id,
          createdById: user.id,
          values: { [title.id]: name, [status.id]: state, [tag.id]: "auto" } as Prisma.InputJsonValue,
        },
      });
    readyId = (await entry("Ready one", "Ready")).id;
    otherId = (await entry("Not yet", "Backlog")).id;

    const client = await prisma.oAuthClient.create({
      // the suite reset keeps OAuth clients, so the id must be new each time
      data: { name: "n8n", vendor: "other", clientId: `client_runner_${Date.now()}`, redirectUris: [] },
    });
    await prisma.assistantConnection.create({
      data: {
        userId: user.id,
        workspaceId: ws.id,
        oauthClientId: client.id,
        scopes: ["space.read"],
        accessTokenHash: hashToken("ax_runner_token"),
        refreshTokenHash: hashToken("rx_runner_token"),
        accessTokenExpiresAt: new Date(Date.now() + 3600_000),
      },
    });

    app = Fastify();
    app.decorate("prisma", prisma);
    app.decorate("redis", redis);
    app.decorate("socketService", null as never);
    await app.register(mcpRoute);
    const address = await app.listen({ port: 0, host: "127.0.0.1" });
    env = {
      TELLZM_MCP_URL: address,
      TELLZM_MCP_TOKEN: "ax_runner_token",
      SPACE_ID: space.id,
      READY_STATUS: "Ready",
      PICKUP_TAG: "auto",
    };
  });

  afterEach(async () => {
    await app.close();
  });
  afterAll(async () => {
    await redis.quit();
  });

  it("re-checks one entry: the call is accepted and the result parses as eligible", async () => {
    const res = await send("Re-check eligibility (get_space_entry)", env, { entryId: readyId });
    expect(res.status).toBe(200);
    expect(parse("Parse MCP entry", env, res.body)).toEqual([
      { json: { entryId: readyId, status: "Ready", tags: ["auto"] } },
    ]);
  });

  it("does not call a Backlog entry eligible", async () => {
    const res = await send("Re-check eligibility (get_space_entry)", env, { entryId: otherId });
    expect(res.status).toBe(200);
    expect(parse("Parse MCP entry", env, res.body)[0]?.json.status).toBeNull();
  });

  it("lists entries in the recovery sweep and keeps only the eligible one", async () => {
    const res = await send("List entries (list_space_entries)", env, {});
    expect(res.status).toBe(200);
    expect(parse("Per entry", env, res.body)).toEqual([
      { json: { entryId: readyId, status: "Ready", tags: ["auto"] } },
    ]);
  });
});
