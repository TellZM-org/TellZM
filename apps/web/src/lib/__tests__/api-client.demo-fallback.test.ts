/**
 * Batch A fix round 1: the API client falls back to the stored demo token only
 * when the session owner is not a signed-in person. A signed-in person whose
 * sign-in token is not available for a moment (it is being refreshed, or the
 * session just ended) must never be sent as a demo session that another tab
 * stored: the request goes without credentials instead.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, clearDemoToken, setDemoToken, setTokenGetter } from "../api-client";
import { setSessionOwner } from "../session-owner";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ success: true, data: { ok: true } }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  setTokenGetter(async () => null);
  setDemoToken("d".repeat(64));
});

afterEach(() => {
  clearDemoToken();
  vi.unstubAllGlobals();
});

function authorization(): string | undefined {
  const init: unknown = fetchMock.mock.calls[0]?.[1];
  if (typeof init !== "object" || init === null || !("headers" in init)) return undefined;
  const headers: unknown = init.headers;
  if (typeof headers !== "object" || headers === null || !("Authorization" in headers)) return undefined;
  const value: unknown = headers.Authorization;
  return typeof value === "string" ? value : undefined;
}

describe("api client: the demo token fallback", () => {
  it("a signed-in person without a token right now: no demo credentials are sent", async () => {
    setSessionOwner("user_1");
    await api.get("/pages/p1");
    expect(authorization()).toBeUndefined();
  });

  it("a demo visitor: the stored demo token is sent", async () => {
    setSessionOwner(`demo:${"d".repeat(64)}`);
    await api.get("/pages/p1");
    expect(authorization()).toBe(`Bearer demo:${"d".repeat(64)}`);
  });

  it("nobody known yet, or nobody signed in: the stored demo token is sent (a demo visitor's first requests)", async () => {
    setSessionOwner(null);
    await api.get("/pages/p1");
    expect(authorization()).toBe(`Bearer demo:${"d".repeat(64)}`);
  });

  it("a signed-in person with a token: theirs, never the demo token", async () => {
    setSessionOwner("user_1");
    setTokenGetter(async () => "jwt-1");
    await api.get("/pages/p1");
    expect(authorization()).toBe("Bearer jwt-1");
  });
});
