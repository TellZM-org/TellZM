/**
 * T101: a save made on someone's behalf goes only as that person. A request
 * given an `owner` is not sent when the credentials it would carry belong to
 * someone else (another person signed in in the meantime, before the page
 * code heard of it): it fails as a 401 without reaching the network.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ApiError, api, clearDemoToken, setDemoToken, setTokenGetter } from "../api-client";
import { setSessionOwner } from "../session-owner";
import { tokenSubject } from "../token-subject";

const fetchMock = vi.fn();

function jwt(payload: Record<string, unknown>): string {
  const encode = (value: unknown) =>
    btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value)))).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
  return `${encode({ alg: "RS256", typ: "JWT" })}.${encode(payload)}.signature`;
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ success: true, data: { version: 8 } }), { status: 200 }));
  vi.stubGlobal("fetch", fetchMock);
  setTokenGetter(async () => null);
  clearDemoToken();
});

afterEach(() => {
  clearDemoToken();
  vi.unstubAllGlobals();
});

describe("tokenSubject", () => {
  it("reads the subject of a session token, and nothing of anything else", () => {
    expect(tokenSubject(jwt({ sub: "user_1", sid: "sess_1" }))).toBe("user_1");
    expect(tokenSubject(jwt({ sub: "user_ü/+?" }))).toBe("user_ü/+?");
    expect(tokenSubject(jwt({ sid: "sess_1" }))).toBeNull();
    expect(tokenSubject("not-a-token")).toBeNull();
    expect(tokenSubject("a.%%%.c")).toBeNull();
    expect(tokenSubject(`a.${btoa("[1]")}.c`)).toBeNull();
  });
});

describe("api client: a request on someone's behalf (T101)", () => {
  it("is sent when the session token is that person's", async () => {
    setSessionOwner("user_1");
    setTokenGetter(async () => jwt({ sub: "user_1" }));
    await expect(api.put("/pages/p1/document", { blocks: [] }, { owner: "user_1" })).resolves.toEqual({ version: 8 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("is not sent when the session token is another person's: a 401, nothing on the network", async () => {
    setSessionOwner("user_1");
    setTokenGetter(async () => jwt({ sub: "user_2" }));
    const sent = api.put("/pages/p1/document", { blocks: [] }, { owner: "user_1" });
    await expect(sent).rejects.toBeInstanceOf(ApiError);
    await expect(sent).rejects.toMatchObject({ status: 401, code: "SESSION_CHANGED" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("is not sent with a token whose subject cannot be read", async () => {
    setSessionOwner("user_1");
    setTokenGetter(async () => "opaque-token");
    await expect(api.put("/pages/p1/document", { blocks: [] }, { owner: "user_1" })).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("a demo session's work goes only with that demo session's token", async () => {
    setDemoToken("d".repeat(64));
    setSessionOwner(`demo:${"d".repeat(64)}`);
    await api.put("/pages/p1/document", { blocks: [] }, { owner: `demo:${"d".repeat(64)}` });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await expect(api.put("/pages/p1/document", { blocks: [] }, { owner: `demo:${"e".repeat(64)}` })).rejects.toMatchObject({ status: 401 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("without credentials it is sent as before: the server answers for it", async () => {
    setSessionOwner("user_1");
    await api.put("/pages/p1/document", { blocks: [] }, { owner: "user_1" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("without an owner nothing is checked", async () => {
    setSessionOwner("user_1");
    setTokenGetter(async () => jwt({ sub: "user_2" }));
    await api.put("/pages/p1/document", { blocks: [] });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
