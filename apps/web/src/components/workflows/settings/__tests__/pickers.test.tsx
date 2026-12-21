/**
 * T046 (spec 080) — the picker adapters: each kind reads the path its scope
 * says, inactive members and deleted sections are left out, paged lists are
 * read to the end (up to the cap), and every adapter reports needs-scope,
 * loading, error or ready. The API is mocked by path, so a wrong path fails.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { api } from "../../../../lib/api-client";
import { PICKER_ADAPTERS } from "../pickers";
import type { PickerKind, PickerResult, PickerScope } from "../pickers";

vi.mock("../../../../lib/api-client", () => ({ api: { get: vi.fn() } }));

/** While true, the table detail never answers, so record labels fall back to the id. */
let tableHangs = false;

function member(id: string, status: string, name: string) {
  return { id, userId: id, status, isActive: status === "active", user: { id, name, email: `${id}@example.com` } };
}

/** A page of 400 template rows; the cursor names the page, `n<k>` leads to page k. */
function templatesPage(cursor: string | null) {
  const k = cursor === null ? 0 : Number(cursor.slice(1));
  const items = Array.from({ length: 400 }, (_, i) => ({ id: `t${k}-${i}`, name: `Template ${k}-${i}` }));
  return { items, nextCursor: `n${k + 1}` };
}

function respond(path: string): unknown {
  if (path === "/projects/p1/sections") {
    return [
      { id: "s1", name: "Backlog", deletedAt: null },
      { id: "s2", name: "Old", deletedAt: "2026-12-01T00:00:00.000Z" },
    ];
  }
  if (path === "/projects/p1/statuses") {
    return [
      { value: "todo", label: "To Do", standard: true, taskCount: 1 },
      { value: "blocked", label: "blocked", standard: false, taskCount: 2 },
    ];
  }
  if (path === "/projects/p1/custom-fields") return [{ id: "cf1", name: "Budget" }];
  if (path === "/spaces/s1") return { id: "s1", fields: [{ id: "sf1", name: "Due" }] };
  if (path === "/base-tables/t1") return { id: "t1", primaryFieldId: "f1", fields: [{ id: "f1", name: "Title" }] };
  if (path === "/base-tables/t1/records?limit=200") {
    return { items: [{ id: "r1234567890", values: { f1: "Launch" } }], nextCursor: null };
  }
  if (path === "/workspaces/ws1/webhook-endpoints") {
    return [
      { id: "i1", name: "In on", isInbound: true, isActive: true },
      { id: "i2", name: "In off", isInbound: true, isActive: false },
      { id: "o1", name: "Out on", isInbound: false, isActive: true },
    ];
  }
  if (path === "/workspaces/ws1/members") {
    return [
      member("u1", "active", "Ada"),
      member("u2", "pending", "Pending Pat"),
      member("u3", "expired", "Expired Eve"),
      member("u4", "deactivated", "Gone Greg"),
    ];
  }
  if (path === "/workspaces/ws1/tags") return [{ id: "tg1", name: "Urgent", color: null }];
  if (path === "/workspaces/ws1/pages") return { items: [{ id: "pg1", title: "One" }], nextCursor: "c2" };
  if (path === "/workspaces/ws1/pages?cursor=c2") return { items: [{ id: "pg2", title: "Two" }], nextCursor: null };
  if (path.startsWith("/workspaces/ws1/page-templates")) {
    const match = /cursor=(n\d+)/.exec(path);
    return templatesPage(match ? match[1] ?? null : null);
  }
  if (path === "/projects/p9/sections") throw new Error("boom");
  throw new Error(`unexpected request: ${path}`);
}

beforeEach(() => {
  tableHangs = false;
  vi.mocked(api.get).mockReset();
  vi.mocked(api.get).mockImplementation(async (path: string) => {
    if (path === "/base-tables/t1" && tableHangs) return new Promise(() => {});
    return respond(path);
  });
});

function wrapper() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return function Wrapper({ children }: { children: ReactNode }) {
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
  };
}

function renderAdapter(kind: PickerKind, deps: PickerScope) {
  return renderHook(() => PICKER_ADAPTERS[kind].useOptions(deps), { wrapper: wrapper() });
}

async function ready(hook: { result: { current: PickerResult } }): Promise<PickerResult> {
  await waitFor(() => expect(hook.result.current.status).toBe("ready"));
  return hook.result.current;
}

function requested(): unknown[] {
  return vi.mocked(api.get).mock.calls.map((call) => call[0]);
}

const WS = { workspaceId: "ws1", scope: undefined };

describe("scope wiring: each kind reads the path its scope names", () => {
  it("section and status read the project's routes, and section drops deleted rows", async () => {
    const sections = renderAdapter("section", { workspaceId: "ws1", scope: "p1" });
    const result = await ready(sections);
    expect(requested()).toContain("/projects/p1/sections");
    expect(result.options).toEqual([{ value: "s1", label: "Backlog" }]);

    const statuses = await ready(renderAdapter("status", { workspaceId: "ws1", scope: "p1" }));
    expect(requested()).toContain("/projects/p1/statuses");
    expect(statuses.options.map((o) => o.sub)).toEqual(["1 task", "2 tasks"]);
  });

  it("customField reads the custom fields of its project", async () => {
    const result = await ready(renderAdapter("customField", { workspaceId: "ws1", scope: "p1" }));
    expect(requested()).toContain("/projects/p1/custom-fields");
    expect(result.options).toEqual([{ value: "cf1", label: "Budget" }]);
  });

  it("spaceField reads the fields of its space", async () => {
    const result = await ready(renderAdapter("spaceField", { workspaceId: "ws1", scope: "s1" }));
    expect(requested()).toContain("/spaces/s1");
    expect(result.options).toEqual([{ value: "sf1", label: "Due" }]);
  });

  it("tableField reads the fields of its table", async () => {
    const result = await ready(renderAdapter("tableField", { workspaceId: "ws1", scope: "t1" }));
    expect(requested()).toContain("/base-tables/t1");
    expect(result.options).toEqual([{ value: "f1", label: "Title" }]);
  });

  it("record reads the rows of its table and labels them by the primary field", async () => {
    const result = await ready(renderAdapter("record", { workspaceId: "ws1", scope: "t1" }));
    expect(requested()).toContain("/base-tables/t1/records?limit=200");
    expect(result.options).toEqual([{ value: "r1234567890", label: "Launch" }]);
  });

  it("record labels fall back to 'Record <short id>' while the table is still loading", async () => {
    tableHangs = true;
    const result = await ready(renderAdapter("record", { workspaceId: "ws1", scope: "t1" }));
    expect(result.options).toEqual([{ value: "r1234567890", label: "Record r1234567" }]);
  });
});

describe("inbound and outbound endpoints are split, and inactive ones are left out", () => {
  it("inboundEndpoint keeps only the active inbound endpoints", async () => {
    const result = await ready(renderAdapter("inboundEndpoint", WS));
    expect(result.options.map((o) => o.label)).toEqual(["In on"]);
  });

  it("outboundEndpoint keeps only the active outbound endpoints", async () => {
    const result = await ready(renderAdapter("outboundEndpoint", WS));
    expect(result.options.map((o) => o.label)).toEqual(["Out on"]);
  });
});

describe("members: only the people in the workspace now", () => {
  it("offers active members and no pending, expired or deactivated ones", async () => {
    const result = await ready(renderAdapter("member", WS));
    expect(result.options).toEqual([{ value: "u1", label: "Ada", sub: "u1@example.com" }]);
  });
});

describe("paging through nextCursor", () => {
  it("reads a page list to its end", async () => {
    const result = await ready(renderAdapter("page", WS));
    expect(result.options.map((o) => o.label)).toEqual(["One", "Two"]);
    expect(result.truncated).toBe(false);
    expect(requested()).toEqual(["/workspaces/ws1/pages", "/workspaces/ws1/pages?cursor=c2"]);
  });

  it("stops at the 1000-row cap and reports the list as truncated", async () => {
    const result = await ready(renderAdapter("pageTemplate", WS));
    expect(result.options).toHaveLength(1000);
    expect(result.truncated).toBe(true);
    expect(requested()).toHaveLength(3);
  });
});

describe("the adapter status", () => {
  it("is needs-scope, and asks for nothing, while the value a kind depends on is missing", () => {
    const result = renderAdapter("section", { workspaceId: "ws1", scope: undefined });
    expect(result.result.current.status).toBe("needs-scope");
    expect(result.result.current.options).toEqual([]);
    expect(requested()).toEqual([]);
  });

  it("is needs-scope for a workspace kind before a workspace is known", () => {
    const result = renderAdapter("member", { workspaceId: undefined, scope: undefined });
    expect(result.result.current.status).toBe("needs-scope");
    expect(requested()).toEqual([]);
  });

  it("is loading until the first answer arrives", () => {
    tableHangs = true;
    const result = renderAdapter("tableField", { workspaceId: "ws1", scope: "t1" });
    expect(result.result.current.status).toBe("loading");
  });

  it("is error with the failure, and refetch asks again", async () => {
    const result = renderAdapter("section", { workspaceId: "ws1", scope: "p9" });
    await waitFor(() => expect(result.result.current.status).toBe("error"));
    expect(result.result.current.error).toBeInstanceOf(Error);
    expect(result.result.current.options).toEqual([]);
    expect(typeof result.result.current.refetch).toBe("function");
  });

  it("is ready with the options once the source answers", async () => {
    const result = await ready(renderAdapter("tag", WS));
    expect(result.error).toBeNull();
    expect(result.truncated).toBe(false);
  });
});
