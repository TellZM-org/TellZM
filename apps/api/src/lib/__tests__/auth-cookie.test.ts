import { afterEach, describe, expect, it, vi } from "vitest";
import { readSessionCookie, refuseOtherOrigin, sessionCookieName } from "../auth-cookie.js";

const TOKEN = "a".repeat(43);
const OTHER = "b".repeat(43);
const cookie = (value: string) => readSessionCookie({ headers: { cookie: value } });

afterEach(() => vi.unstubAllEnvs());

describe("session cookie", () => {
  it("is plain only for http on this machine", () => {
    for (const [url, name] of [
      ["http://localhost:3000", "tellzm_session"],
      ["http://127.0.0.1:3000", "tellzm_session"],
      ["https://localhost", "__Host-tellzm_session"],
      ["https://app.example.test", "__Host-tellzm_session"],
      ["http://192.0.2.10", "__Host-tellzm_session"],
      ["http://localhost.example.test", "__Host-tellzm_session"],
    ] as const) {
      vi.stubEnv("APP_URL", url);
      expect(sessionCookieName(), url).toBe(name);
    }
  });

  it("on https does not accept the plain name, which a sister address could plant", () => {
    vi.stubEnv("APP_URL", "https://app.example.test");
    expect(cookie(`tellzm_session=${TOKEN}`)).toBeNull();
    expect(cookie(`tellzm_session=${OTHER}; x=1; __Host-tellzm_session=${TOKEN}`)).toBe(TOKEN);
  });

  it("counts as missing when sent twice or malformed", () => {
    vi.stubEnv("APP_URL", "http://localhost:3000");
    expect(cookie(`a=1; tellzm_session=${TOKEN}`)).toBe(TOKEN);
    expect(cookie(`tellzm_session=${TOKEN}; tellzm_session=${OTHER}`)).toBeNull();
    for (const bad of ["", "short", `${TOKEN}a`, `"${TOKEN}"`, `${"a".repeat(42)}!`]) {
      expect(cookie(`tellzm_session=${bad}`), bad).toBeNull();
    }
    expect(readSessionCookie({ headers: {} })).toBeNull();
  });
});

describe("refuseOtherOrigin", () => {
  it("wants our own origin and a JSON body", () => {
    vi.stubEnv("APP_URL", "https://app.example.test");
    const status = (origin: string | undefined, type?: string) =>
      refuseOtherOrigin({ headers: { origin, "content-type": type } })?.status ?? null;
    expect(status("https://app.example.test", "application/json")).toBeNull();
    expect(status("https://app.example.test", "application/json; charset=utf-8")).toBeNull();
    for (const origin of [undefined, "null", "http://app.example.test", "https://app.example.test.evil.test", "https://evil.test"]) {
      expect(status(origin, "application/json"), String(origin)).toBe(403);
    }
    for (const type of [undefined, "text/plain", "application/jsonx", "application/x-www-form-urlencoded"]) {
      expect(status("https://app.example.test", type), String(type)).toBe(415);
    }
  });
});
