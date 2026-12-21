/**
 * Spec 079 T106: a browser tab from before the release cannot overwrite a page.
 *
 * The previous web app reads a converted row as empty and its first edit writes
 * that emptiness over the row. Every route that writes a page's block rows from
 * what a browser holds refuses a signed-in browser (`authKind` "clerk") that
 * does not declare the current page format (`PAGE_FORMAT_HEADER`), with
 * `409 PAGE_CLIENT_OUTDATED`, and writes nothing. The current web client (which
 * sends the header), assistant tokens and other machine tokens pass as before;
 * a demo session is a browser and is asked for the header like a signed-in one (T076 M3); reads are never refused; a stranger is still answered 404 by
 * the tenancy guard first where the route family has one.
 *
 * Each block write route is tested with and without the header, per kind of caller.
 *
 * The guard enforces only while `PAGES_REQUIRE_DOC_CLIENT` is exactly "1" (batch A fix round 1): production deploys
 * the API minutes before the web, and until the new web is live every browser is a header-less one. Unset (or any
 * other value), a header-less write is accepted as before.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import { PAGE_CLIENT_OUTDATED, PAGE_FORMAT, PAGE_FORMAT_HEADER } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import pagesRoute from "../pages.route.js";
import diagramsRoute from "../diagrams.route.js";
import pageTemplatesRoute from "../page-templates.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  setActingAuthKind,
  setActingPageFormat,
  teardownAuthzHarness,
  type HarnessResponse,
  type TwoWorkspaceWorld,
} from "./authz-harness.js";

let world: TwoWorkspaceWorld;
let app: FastifyInstance;
let pageId = "";
let blockIds: string[] = [];

type Call = { method: "POST" | "PATCH" | "PUT" | "DELETE"; url: () => string; body?: () => object };

const paragraph = (text: string) => ({ type: "paragraph", content: [{ type: "text", text }] });

/** Every route that writes a page's block rows from what the browser holds. */
const WRITES: ReadonlyArray<[string, Call]> = [
  ["POST /pages/:pageId/blocks", { method: "POST", url: () => `/pages/${pageId}/blocks`, body: () => ({ type: "paragraph", content: paragraph("new"), position: 2 }) }],
  ["PATCH /pages/:pageId/blocks/:blockId", { method: "PATCH", url: () => `/pages/${pageId}/blocks/${blockIds[0]}`, body: () => ({ content: paragraph("") }) }],
  ["DELETE /pages/:pageId/blocks/:blockId", { method: "DELETE", url: () => `/pages/${pageId}/blocks/${blockIds[0]}` }],
  ["POST /pages/:pageId/blocks/reorder", { method: "POST", url: () => `/pages/${pageId}/blocks/reorder`, body: () => ({ blocks: [{ id: blockIds[1], position: 0 }, { id: blockIds[0], position: 1 }] }) }],
  ["POST /pages/:pageId/blocks/batch", { method: "POST", url: () => `/pages/${pageId}/blocks/batch`, body: () => ({ operations: [{ op: "update", blockId: blockIds[0], data: { content: paragraph("") } }] }) }],
  ["PUT /pages/:pageId/document", { method: "PUT", url: () => `/pages/${pageId}/document`, body: () => ({ baseVersion: 0, blocks: [] }) }],
  ["POST /pages/:pageId/blocks/sync", { method: "POST", url: () => `/pages/${pageId}/blocks/sync`, body: () => ({ blockId: blockIds[0] }) }],
  ["POST /pages/:pageId/blocks/sync-ref", { method: "POST", url: () => `/pages/${pageId}/blocks/sync-ref`, body: () => ({ canonicalBlockId: blockIds[0] }) }],
  ["PATCH /synced-blocks/:canonicalBlockId", { method: "PATCH", url: () => `/synced-blocks/${blockIds[0]}`, body: () => ({ content: paragraph("") }) }],
  ["POST /pages/:pageId/whiteboards", { method: "POST", url: () => `/pages/${pageId}/whiteboards`, body: () => ({ title: "Board", kind: "whiteboard", blockPosition: 2 }) }],
  ["POST /pages/:pageId/whiteboard-embeds", { method: "POST", url: () => `/pages/${pageId}/whiteboard-embeds`, body: () => ({ whiteboardId: "missing", blockPosition: 2 }) }],
  ["DELETE /pages/:pageId/whiteboard-embeds/:blockId", { method: "DELETE", url: () => `/pages/${pageId}/whiteboard-embeds/${blockIds[0]}` }],
  ["POST /pages/:pageId/template-instance/upgrade", { method: "POST", url: () => `/pages/${pageId}/template-instance/upgrade` }],
];

function send(call: Call, headers: Record<string, string> = {}): Promise<HarnessResponse> {
  return app.inject({ method: call.method, url: call.url(), headers, ...(call.body === undefined ? {} : { payload: call.body() }) });
}

function codeOf(res: HarnessResponse): unknown {
  const parsed: unknown = res.json();
  if (typeof parsed !== "object" || parsed === null || !("error" in parsed)) return undefined;
  const err: unknown = parsed.error;
  return typeof err === "object" && err !== null && "code" in err ? err.code : undefined;
}

async function rowsNow(): Promise<string> {
  const rows = await prisma.pageBlock.findMany({ where: { pageId }, orderBy: { id: "asc" } });
  return JSON.stringify(rows.map((r) => [r.id, r.type, r.content, r.props, r.position, r.parentBlockId]));
}

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  const page = await prisma.page.create({ data: { workspaceId: world.a.workspace.id, title: "Handbook", ownerId: world.a.owner.id } });
  pageId = page.id;
  blockIds = [];
  for (const [i, text] of [`${world.secret} one`, `${world.secret} two`].entries()) {
    const row = await prisma.pageBlock.create({
      data: { pageId, type: "paragraph", content: paragraph(text), props: {}, position: i, direction: "auto", plainText: text, createdById: world.a.owner.id },
    });
    blockIds.push(row.id);
  }
  setActingUser(world.a.owner);
  setActingAuthKind("clerk");
  setActingPageFormat(null);
  vi.stubEnv("PAGES_REQUIRE_DOC_CLIENT", "1");
  app = await buildAuthzApp([pagesRoute, diagramsRoute, pageTemplatesRoute]);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await app.close();
});

afterAll(async () => {
  setActingAuthKind("clerk");
  setActingPageFormat(PAGE_FORMAT);
  await teardownAuthzHarness();
});

describe("a signed-in browser that does not declare the page format (a tab from before the release)", () => {
  it.each(WRITES)("%s is refused with 409 PAGE_CLIENT_OUTDATED and writes nothing", async (_route, call) => {
    const before = await rowsNow();
    const res = await send(call);
    expect(res.statusCode).toBe(409);
    expect(codeOf(res)).toBe(PAGE_CLIENT_OUTDATED);
    expect(res.body).toMatch(/reload the page/i);
    expect(await rowsNow()).toBe(before);
  });

  it.each(WRITES)("%s is refused when the header names another format", async (_route, call) => {
    const before = await rowsNow();
    const res = await send(call, { [PAGE_FORMAT_HEADER]: "doc-0" });
    expect(codeOf(res)).toBe(PAGE_CLIENT_OUTDATED);
    expect(await rowsNow()).toBe(before);
  });

  it("can still read the page and its blocks", async () => {
    const res = await app.inject({ method: "GET", url: `/pages/${pageId}` });
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain(world.secret);
  });

  it("a stranger is answered 404 by the tenancy guard first, with or without the header", async () => {
    setActingUser(world.b.owner);
    const without = await app.inject({ method: "PATCH", url: `/pages/${pageId}/blocks/${blockIds[0]}`, payload: { content: paragraph("") } });
    const withHeader = await app.inject({ method: "PATCH", url: `/pages/${pageId}/blocks/${blockIds[0]}`, payload: { content: paragraph("") }, headers: { [PAGE_FORMAT_HEADER]: PAGE_FORMAT } });
    expect(without.statusCode).toBe(404);
    expect(withHeader.statusCode).toBe(404);
  });
});

/** A demo visitor of their own sandbox, acting on a page there (a demo session is `authKind` "machine"). */
async function useDemoSandbox(): Promise<void> {
  const sandboxPage = await prisma.page.create({ data: { workspaceId: world.demo.workspace.id, title: "Sandbox", ownerId: world.demo.user.id } });
  pageId = sandboxPage.id;
  blockIds = [];
  for (const [i, text] of ["one", "two"].entries()) {
    const row = await prisma.pageBlock.create({
      data: { pageId, type: "paragraph", content: paragraph(text), props: {}, position: i, direction: "auto", plainText: text, createdById: world.demo.user.id },
    });
    blockIds.push(row.id);
  }
  setActingUser(world.demo.user);
  setActingAuthKind("machine");
}

describe("a demo session is a browser too (T076 M3): a tab from before the release is refused", () => {
  it.each(WRITES)("%s: a demo session without the header is refused with 409 PAGE_CLIENT_OUTDATED and writes nothing", async (_route, call) => {
    await useDemoSandbox();
    const before = await rowsNow();
    const res = await send(call);
    expect(res.statusCode).toBe(409);
    expect(codeOf(res)).toBe(PAGE_CLIENT_OUTDATED);
    expect(await rowsNow()).toBe(before);
  });
});

describe("PAGES_REQUIRE_DOC_CLIENT not set to \"1\": header-less writes are accepted as before the guard", () => {
  it.each(WRITES)("%s: unset, a signed-in browser without the header passes the guard", async (_route, call) => {
    vi.stubEnv("PAGES_REQUIRE_DOC_CLIENT", undefined);
    const res = await send(call);
    expect(codeOf(res)).not.toBe(PAGE_CLIENT_OUTDATED);
  });

  it.each(["0", "true", "yes", " 1", ""])("set to %j: not enforced", async (value) => {
    vi.stubEnv("PAGES_REQUIRE_DOC_CLIENT", value);
    const res = await send(WRITES[1]![1]);
    expect(codeOf(res)).not.toBe(PAGE_CLIENT_OUTDATED);
  });

  it("unset, the old tab's edit is stored as before (the window between the API and the web deploy)", async () => {
    vi.stubEnv("PAGES_REQUIRE_DOC_CLIENT", undefined);
    const res = await app.inject({ method: "PATCH", url: `/pages/${pageId}/blocks/${blockIds[0]}`, payload: { content: paragraph("from an old tab") } });
    expect(res.statusCode).toBe(200);
    const row = await prisma.pageBlock.findUniqueOrThrow({ where: { id: blockIds[0] } });
    expect(row.plainText).toBe("from an old tab");
  });
});

describe("callers the guard does not concern", () => {
  it.each(WRITES)("%s: the current web client (header sent) passes the guard", async (_route, call) => {
    const res = await send(call, { [PAGE_FORMAT_HEADER]: PAGE_FORMAT });
    expect(codeOf(res)).not.toBe(PAGE_CLIENT_OUTDATED);
  });

  it.each(WRITES)("%s: an assistant or API token (machine, no header) passes the guard", async (_route, call) => {
    setActingAuthKind("machine");
    const res = await send(call);
    expect(codeOf(res)).not.toBe(PAGE_CLIENT_OUTDATED);
  });

  it.each(WRITES)("%s: a demo session with the header (the current web client) passes the guard", async (_route, call) => {
    await useDemoSandbox();
    const res = await send(call, { [PAGE_FORMAT_HEADER]: PAGE_FORMAT });
    expect(codeOf(res)).not.toBe(PAGE_CLIENT_OUTDATED);
  });

  it("the current web client's edit is stored; an assistant token's edit is stored", async () => {
    const edited = await send(WRITES[1]![1], { [PAGE_FORMAT_HEADER]: PAGE_FORMAT });
    expect(edited.statusCode).toBe(200);
    setActingAuthKind("machine");
    const byToken = await app.inject({ method: "PATCH", url: `/pages/${pageId}/blocks/${blockIds[1]}`, payload: { content: paragraph("by token") } });
    expect(byToken.statusCode).toBe(200);
    const rows = await prisma.pageBlock.findMany({ where: { pageId }, orderBy: { position: "asc" } });
    expect(rows.map((r) => r.plainText)).toEqual(["", "by token"]);
  });
});
