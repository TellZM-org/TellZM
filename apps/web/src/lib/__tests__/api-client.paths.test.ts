/**
 * The API client refuses a path the URL parser would rewrite with a dot
 * segment, so a value placed in a path can never move a request to another
 * route. Judged on the part before `?` and `#`; nothing is sent.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { API_URL, ApiError, api } from "../api-client";

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ success: true, data: { ok: true } }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const REFUSED = [
  "/pages/../invites/T/accept",
  "/pages/p/../../invites/T/accept",
  "/pages/./x",
  "/pages/.",
  "/pages/..",
  "/pages/%2e%2e/invites",
  "/pages/%2E%2E/invites",
  "/pages/%2e%2E/invites",
  "/pages/.%2e/invites",
  "/pages/%2E./invites",
  "/pages/%2e/x",
  "/pages\\..\\invites",
  "/pages/..\\invites",
  "/pages\\.\\x",
  "/pages/..?x=1",
  "/pages/..#top",
  "/pages/.\t./invites",
  "/pages/.\n./invites",
  "/pages/.. ",
  "pages/x",
  "@evil.example/x",
  "//evil.example/x",
  "/\\evil.example/x",
  "\\\\evil.example/x",
  "\\/evil.example/x",
];

const ALLOWED = [
  "/pages/a..b/blocks",
  "/pages/a.b",
  "/pages/.hidden",
  "/pages/...",
  "/files/v1..2/x",
  "/pages/x?next=../y",
  "/pages/x?q=a/../b#../c",
  "/pages/x#./y",
  "/pages/%252e%252e/x",
];

describe("api client path check", () => {
  it.each(REFUSED)("refuses %j and sends nothing", async (path) => {
    for (const call of [() => api.get(path), () => api.post(path, { a: 1 }), () => api.patch(path), () => api.put(path), () => api.delete(path), () => api.getWithMeta(path)]) {
      const error: unknown = await call().catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ code: "INVALID_PATH", status: 0 });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(ALLOWED)("sends %j unchanged", async (path) => {
    await expect(api.get(path)).resolves.toEqual({ ok: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe(`${API_URL}${path}`);
  });
});
