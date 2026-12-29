/**
 * The whole API for the tests that call every request and every assistant tool (spec 086, FR-020): all routes in one app,
 * the assistant's real way to a tool, and a copy of the database to go back to.
 */
import multipart from "@fastify/multipart";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import type { FastifyInstance, FastifyPluginAsync } from "fastify";
import { prisma } from "../../__tests__/setup.js";
import { errorReply } from "../../lib/error-reply.js";
import type { SocketService } from "../../lib/socket-service.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import projectSlugResolverPlugin from "../../plugins/project-slug-resolver.plugin.js";
import { buildMcpServer } from "../../services/mcp/mcp-server.js";
import { SCOPES } from "../../services/mcp/scope-guard.js";
import { collectDomainToolDefinitions, stubToolContext } from "../../services/mcp/tool-registry.js";
import type { ToolDefinition } from "../../services/mcp/tools/types.js";
import { registerRoutes } from "../register-routes.js";
import { buildAuthzApp, setActingUser } from "./authz-harness.js";

export type Person = { id: string };
export type Answer = { status: number; body: string };

// ─── Requests ────────────────────────────────────────────────────────────────

/** Every route the way index.ts registers it, and their names ("GET /tasks/:taskId"). */
export async function buildWholeApp(socketService?: SocketService): Promise<{ app: FastifyInstance; routes: string[] }> {
  const routes: string[] = [];
  const everything: FastifyPluginAsync = async (instance) => {
    instance.setErrorHandler(async (err: Error, _request, reply) => {
      const answer = errorReply(err, false);
      return reply.status(answer.statusCode).send(answer.body);
    });
    if (socketService) instance.decorate("socketService", socketService);
    await instance.register(multipart, { limits: { files: 1 } });
    await instance.register(permissionPlugin);
    await instance.register(projectSlugResolverPlugin);
    instance.addHook("onRoute", ({ method, url }) => {
      for (const one of [method].flat()) if (one !== "HEAD" && one !== "OPTIONS" && url !== "*") routes.push(`${one} ${url}`);
    });
    await registerRoutes(instance);
  };
  const app = await buildAuthzApp([everything], { withAdminAuth: true });
  return { app, routes: [...new Set(routes)] };
}

export type Request = { method: string; url: string; body?: object; file?: true };

export async function ask(app: FastifyInstance, person: Person, request: Request): Promise<Answer> {
  setActingUser(person);
  const res = await app.inject({
    method: request.method as "GET",
    url: request.url,
    ...(request.file ? fileUpload() : request.body === undefined ? {} : { payload: request.body }),
  });
  return { status: res.statusCode, body: res.body };
}

function fileUpload() {
  const lines = ["--edge", 'content-disposition: form-data; name="file"; filename="notes.txt"', "content-type: text/plain", "", "Hello", "--edge--", ""];
  return { headers: { "content-type": "multipart/form-data; boundary=edge" }, payload: lines.join("\r\n") };
}

// ─── Assistant tools ─────────────────────────────────────────────────────────

export const TOOLS: ToolDefinition[] = collectDomainToolDefinitions(stubToolContext());

/** An assistant connected by this person, with every scope. */
export async function connectAssistant(person: Person, workspaceId: string, connectionId: string, socketService?: SocketService) {
  const { connection } = stubToolContext();
  const server = await buildMcpServer(
    { ...connection, id: connectionId, userId: person.id, workspaceId, scopes: [...SCOPES] },
    { prisma, socketService: socketService ?? null },
  );
  const client = new Client({ name: "test", version: "1" });
  const [here, there] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(there), client.connect(here)]);
  return {
    async call(name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; text: string; code?: string }> {
      const result = await client.callTool({ name, arguments: args });
      const parts = result.content as { type: string; text?: string }[];
      const code = (result._meta?.["error"] as { code?: string } | undefined)?.code;
      return { ok: result.isError !== true, text: parts.map((part) => part.text ?? JSON.stringify(part)).join("\n"), ...(code ? { code } : {}) };
    },
    close: () => client.close(),
  };
}
export type Assistant = Awaited<ReturnType<typeof connectAssistant>>;

// ─── The state of the database ───────────────────────────────────────────────

/** The way in itself notes each call of a tool here, whatever the answer is. */
const NOTES_OF_CALLS = new Set(["MCPToolInvocation", "AssistantConnection"]);

/**
 * Puts a copy of all rows aside. `restore` brings them back into the tables that setup.ts empties before each test, and
 * `changed` names the tables that differ from the copy.
 */
export async function keepRows() {
  const tables = await prisma.$queryRaw<{ name: string; columns: string }[]>`
    SELECT table_name AS name, string_agg(quote_ident(column_name), ', ' ORDER BY ordinal_position) AS columns
    FROM information_schema.columns JOIN pg_tables ON schemaname = table_schema AND tablename = table_name
    WHERE table_schema = 'public' AND is_generated = 'NEVER' AND table_name <> '_prisma_migrations'
    GROUP BY table_name ORDER BY table_name`;
  const count = tables.map(({ name }) => `SELECT '${name}' AS name WHERE EXISTS (SELECT 1 FROM "${name}")`).join(" UNION ALL ");
  const used = new Set((await prisma.$queryRawUnsafe<{ name: string }[]>(count)).map(({ name }) => name));
  await prisma.$executeRawUnsafe("DROP SCHEMA IF EXISTS kept CASCADE");
  await prisma.$executeRawUnsafe("CREATE SCHEMA kept");
  for (const { name, columns } of tables) {
    if (used.has(name)) await prisma.$executeRawUnsafe(`CREATE TABLE kept."${name}" AS SELECT ${columns} FROM public."${name}"`);
  }
  const back = tables
    .filter(({ name }) => used.has(name))
    .map(({ name, columns }, i) => `r${i} AS (INSERT INTO public."${name}" (${columns}) SELECT ${columns} FROM kept."${name}" ON CONFLICT DO NOTHING RETURNING 1)`);
  // One statement: foreign keys are checked at its end, so the order of the tables does not matter.
  const restoreSql = `WITH ${back.join(", ")} SELECT 1`;
  const asText = (columns: string): string => columns.replaceAll(/("[^"]+"|\w+)/g, "$1::text");
  const differs = (name: string, columns: string): string =>
    used.has(name)
      ? `(SELECT count(*) FROM public."${name}") <> (SELECT count(*) FROM kept."${name}") OR EXISTS (SELECT ${asText(columns)} FROM public."${name}" EXCEPT SELECT ${asText(columns)} FROM kept."${name}")`
      : `EXISTS (SELECT 1 FROM public."${name}")`;
  const changedSql = tables.filter(({ name }) => !NOTES_OF_CALLS.has(name)).map(({ name, columns }) => `SELECT '${name}' AS name WHERE ${differs(name, columns)}`).join(" UNION ALL ");
  return {
    restore: async (): Promise<void> => {
      await prisma.$queryRawUnsafe(restoreSql);
    },
    changed: async (): Promise<string[]> => (await prisma.$queryRawUnsafe<{ name: string }[]>(changedSql)).map(({ name }) => name),
    /** The rows of these tables that are new, gone or different, as text. */
    changedRows: async (names: readonly string[]): Promise<string[]> => {
      const parts = tables.filter(({ name }) => names.includes(name) && used.has(name)).map(({ name, columns }) => {
        const row = `concat_ws(' ', ${asText(columns)})`;
        const [now, then] = [`SELECT ${row} AS row FROM public."${name}"`, `SELECT ${row} AS row FROM kept."${name}"`];
        return `SELECT '${name} ' || row AS row FROM ((${now} EXCEPT ${then}) UNION ALL (${then} EXCEPT ${now})) both_ways`;
      });
      return (await prisma.$queryRawUnsafe<{ row: string }[]>(parts.join(" UNION ALL "))).map(({ row }) => row);
    },
    drop: async (): Promise<void> => {
      await prisma.$executeRawUnsafe("DROP SCHEMA IF EXISTS kept CASCADE");
    },
  };
}
export type KeptRows = Awaited<ReturnType<typeof keepRows>>;
