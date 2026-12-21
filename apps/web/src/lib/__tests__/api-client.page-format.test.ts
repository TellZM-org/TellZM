/**
 * Spec 079 T106: the web client declares the page format on every request, so
 * the API can tell it from a tab still running the previous web code (which it
 * refuses on block writes with PAGE_CLIENT_OUTDATED). Every method sends it,
 * including the page save's keepalive PUT, with or without a body.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PAGE_FORMAT, PAGE_FORMAT_HEADER } from "@axon/shared-types";
import { api } from "../api-client";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ success: true, data: { ok: true } }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function sentHeaders(): Record<string, string> {
  const init: unknown = fetchMock.mock.calls[0]?.[1];
  if (typeof init !== "object" || init === null || !("headers" in init)) return {};
  const headers: unknown = init.headers;
  return typeof headers === "object" && headers !== null ? (headers as Record<string, string>) : {};
}

describe("api client: the page format header", () => {
  it.each([
    ["GET", () => api.get("/pages/p1")],
    ["POST", () => api.post("/pages/p1/blocks", { type: "paragraph" })],
    ["POST without a body", () => api.post("/pages/p1/template-instance/upgrade")],
    ["PATCH", () => api.patch("/pages/p1/blocks/b1", { content: {} })],
    ["PUT with keepalive and its own header", () => api.put("/pages/p1/document", { baseVersion: 1, blocks: [] }, { keepalive: true, headers: { "X-Socket-Id": "s1" } })],
    ["DELETE", () => api.delete("/pages/p1/blocks/b1")],
  ])("%s sends it", async (_name, call) => {
    await call();
    const headers = sentHeaders();
    expect(headers[PAGE_FORMAT_HEADER]).toBe(PAGE_FORMAT);
  });

  it("keeps a caller's own headers", async () => {
    await api.put("/pages/p1/document", {}, { headers: { "X-Socket-Id": "s1" } });
    expect(sentHeaders()["X-Socket-Id"]).toBe("s1");
  });
});
