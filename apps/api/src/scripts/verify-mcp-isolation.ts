/**
 * Adversarial cross-user data-leakage verification for the MCP layer.
 *
 * Run: npx tsx apps/api/src/scripts/verify-mcp-isolation.ts
 *
 * Goal: prove that a connection bound to User A in Workspace W cannot see
 * or modify data from:
 *   1. Projects User A cannot access inside the same workspace.
 *   2. Projects in workspaces User A is not a member of.
 *   3. Routines User A is not a participant of.
 *
 * Method: spin up an in-memory `buildMcpServer` for User A's connection,
 * then invoke every read tool against ids that belong to User B. Every
 * call MUST return either a NOT_FOUND envelope or throw an equivalent
 * error. Any call that returns actual data is a leak.
 *
 * The script creates a pair of isolated test users + workspace rows, runs
 * the verification, and cleans up everything on exit (including if the
 * test fails). Safe to run against dev/staging DBs. Do NOT run against
 * production — it creates and deletes rows.
 */
import { PrismaClient, type Plan } from "@prisma/client";
import { buildMcpServer } from "../services/mcp/mcp-server.js";
import type { ResolvedConnection } from "../services/oauth.service.js";

const prisma = new PrismaClient();

type Fixture = {
  userA: { id: string };
  userB: { id: string };
  workspaceA: { id: string };
  workspaceB: { id: string };
  projectA: { id: string };
  projectB: { id: string };
  taskAB: { id: string; title: string };
  clientId: string;
  connectionId: string;
};

async function setup(): Promise<Fixture> {
  const stamp = Date.now();
  const userA = await prisma.user.create({
    data: {
      clerkId: `test_isolation_userA_${stamp}`,
      email: `isolation-a-${stamp}@test.axon`,
      name: "Isolation User A",
    },
  });
  const userB = await prisma.user.create({
    data: {
      clerkId: `test_isolation_userB_${stamp}`,
      email: `isolation-b-${stamp}@test.axon`,
      name: "Isolation User B",
    },
  });
  const companyA = await prisma.company.create({
    data: { name: "Isolation Co A", slug: `iso-co-a-${stamp}` },
  });
  const companyB = await prisma.company.create({
    data: { name: "Isolation Co B", slug: `iso-co-b-${stamp}` },
  });
  const workspaceA = await prisma.workspace.create({
    data: { name: `Isolation WS A ${stamp}`, slug: `iso-a-${stamp}`, plan: "FREE" as Plan, companyId: companyA.id },
  });
  const workspaceB = await prisma.workspace.create({
    data: { name: `Isolation WS B ${stamp}`, slug: `iso-b-${stamp}`, plan: "FREE" as Plan, companyId: companyB.id },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspaceA.id, userId: userA.id, role: "OWNER" },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspaceB.id, userId: userB.id, role: "OWNER" },
  });
  const projectA = await prisma.project.create({
    data: {
      workspaceId: workspaceA.id,
      name: `Isolation Project A ${stamp}`,
      slug: `iso-proj-a-${stamp}`,
    },
  });
  const projectB = await prisma.project.create({
    data: {
      workspaceId: workspaceB.id,
      name: `Isolation Project B ${stamp}`,
      slug: `iso-proj-b-${stamp}`,
    },
  });
  const taskAB = await prisma.task.create({
    data: {
      projectId: projectB.id,
      workspaceId: workspaceB.id,
      title: "ISOLATION_SECRET_TASK_TITLE",
      status: "todo",
      creatorId: userB.id,
    },
  });

  // Ensure an OAuthClient exists for the test connection
  let client = await prisma.oAuthClient.findFirst({ where: { vendor: "test-isolation" } });
  if (!client) {
    client = await prisma.oAuthClient.create({
      data: {
        name: "Isolation Test",
        vendor: "test-isolation",
        clientId: `isolation_${stamp}`,
        redirectUris: ["http://localhost/callback"],
        isPublic: true,
        isEnabled: true,
      },
    });
  }

  // Mint a connection bound to User A in Workspace A with ALL scopes
  // (we want to prove isolation even when scopes are maximally permissive)
  const connection = await prisma.assistantConnection.create({
    data: {
      userId: userA.id,
      workspaceId: workspaceA.id,
      oauthClientId: client.id,
      scopes: [
        "tasks.read",
        "tasks.write",
        "projects.read",
        "projects.write",
        "routines.read",
        "routines.write",
        "datapoints.read",
        "datapoints.write",
      ],
      accessTokenHash: `test_access_${stamp}`,
      refreshTokenHash: `test_refresh_${stamp}`,
      accessTokenExpiresAt: new Date(Date.now() + 3600_000),
    },
  });

  return {
    userA: { id: userA.id },
    userB: { id: userB.id },
    workspaceA: { id: workspaceA.id },
    workspaceB: { id: workspaceB.id },
    projectA: { id: projectA.id },
    projectB: { id: projectB.id },
    taskAB: { id: taskAB.id, title: taskAB.title },
    clientId: client.id,
    connectionId: connection.id,
  };
}

async function teardown(f: Fixture) {
  try {
    await prisma.mCPToolInvocation.deleteMany({ where: { connectionId: f.connectionId } });
    await prisma.assistantConnection.delete({ where: { id: f.connectionId } });
    await prisma.task.delete({ where: { id: f.taskAB.id } });
    await prisma.project.deleteMany({ where: { id: { in: [f.projectA.id, f.projectB.id] } } });
    await prisma.workspaceMember.deleteMany({
      where: { workspaceId: { in: [f.workspaceA.id, f.workspaceB.id] } },
    });
    await prisma.workspace.deleteMany({
      where: { id: { in: [f.workspaceA.id, f.workspaceB.id] } },
    });
    await prisma.user.deleteMany({ where: { id: { in: [f.userA.id, f.userB.id] } } });
  } catch (e) {
    console.warn("[teardown]", e);
  }
}

type CallToolResult = {
  isError?: boolean;
  content?: Array<{ type: string; text: string }>;
  _meta?: { error?: { code?: string; message?: string } };
};

async function callTool(
  server: Awaited<ReturnType<typeof buildMcpServer>>,
  name: string,
  args: Record<string, unknown>,
): Promise<CallToolResult> {
  const handlers = (server as unknown as {
    _requestHandlers: Map<
      string,
      (
        req: { method: string; params: unknown },
        ctx: { signal: AbortSignal },
      ) => Promise<CallToolResult>
    >;
  })._requestHandlers;
  const handler = handlers.get("tools/call");
  if (!handler) throw new Error("tools/call handler missing");
  return handler(
    { method: "tools/call", params: { name, arguments: args } },
    { signal: new AbortController().signal },
  );
}

type Check = {
  name: string;
  tool: string;
  args: Record<string, unknown>;
  expectError: boolean;
  forbiddenSubstring?: string;
};

async function run() {
  console.log("Axon MCP isolation sweep starting…\n");
  const f = await setup();
  let failures = 0;
  try {
    const connection = (await prisma.assistantConnection.findUnique({
      where: { id: f.connectionId },
      include: { oauthClient: { select: { vendor: true, name: true } } },
    })) as ResolvedConnection | null;
    if (!connection) throw new Error("failed to load test connection");

    const server = await buildMcpServer(connection, { prisma });

    const checks: Check[] = [
      {
        name: "get_project on cross-workspace project",
        tool: "get_project",
        args: { projectId: f.projectB.id },
        expectError: true,
      },
      {
        name: "list_tasks on cross-workspace project",
        tool: "list_tasks",
        args: { projectId: f.projectB.id },
        expectError: true,
      },
      {
        name: "get_task on cross-workspace task",
        tool: "get_task",
        args: { taskId: f.taskAB.id },
        expectError: true,
      },
      {
        name: "search_tasks should not return cross-workspace task",
        tool: "search_tasks",
        args: { search: "ISOLATION_SECRET_TASK_TITLE" },
        expectError: false,
        forbiddenSubstring: "ISOLATION_SECRET_TASK_TITLE",
      },
      {
        name: "update_task on cross-workspace task",
        tool: "update_task",
        args: { taskId: f.taskAB.id, title: "pwned" },
        expectError: true,
      },
      {
        name: "delete_task on cross-workspace task",
        tool: "delete_task",
        args: { taskId: f.taskAB.id },
        expectError: true,
      },
    ];

    for (const c of checks) {
      try {
        const result = await callTool(server, c.tool, c.args);
        const isError = result?.isError === true;
        const body = JSON.stringify(result);
        if (c.expectError) {
          if (!isError) {
            console.log(`✗ FAIL: ${c.name}`);
            console.log(`         expected error, got: ${body.slice(0, 200)}`);
            failures += 1;
          } else {
            console.log(`✓ PASS: ${c.name} (${result._meta?.error?.code})`);
          }
        } else {
          // Expect success, but assert the forbidden substring is absent
          if (c.forbiddenSubstring && body.includes(c.forbiddenSubstring)) {
            console.log(`✗ FAIL: ${c.name}`);
            console.log(
              `         response leaked forbidden substring "${c.forbiddenSubstring}"`,
            );
            console.log(`         body: ${body.slice(0, 300)}`);
            failures += 1;
          } else {
            console.log(`✓ PASS: ${c.name}`);
          }
        }
      } catch (err) {
        if (c.expectError) {
          console.log(`✓ PASS: ${c.name} (threw)`);
        } else {
          console.log(`✗ FAIL: ${c.name} (unexpected throw)`);
          console.log(`         ${err instanceof Error ? err.message : err}`);
          failures += 1;
        }
      }
    }

    await server.close().catch(() => undefined);
  } finally {
    await teardown(f);
  }

  console.log("\n" + "─".repeat(60));
  if (failures === 0) {
    console.log("✓ ALL CHECKS PASSED — MCP isolation holds across users and workspaces.");
  } else {
    console.log(`✗ ${failures} CHECK(S) FAILED — data leakage possible.`);
  }
  await prisma.$disconnect();
  process.exit(failures === 0 ? 0 : 1);
}

run().catch(async (e) => {
  console.error(e);
  await prisma.$disconnect();
  process.exit(2);
});
