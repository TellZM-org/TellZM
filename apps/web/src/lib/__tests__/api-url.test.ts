// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

async function build(apiUrl: string, socketUrl: string) {
  vi.stubEnv("NEXT_PUBLIC_API_URL", apiUrl);
  vi.stubEnv("NEXT_PUBLIC_SOCKET_URL", socketUrl);
  return import("../api-url");
}

describe("addresses of the API", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.resetModules();
  });

  it("a build for every domain", async () => {
    const urls = await build("/api", "/");
    expect(urls.API_URL).toBe("/api");
    expect(urls.socketUrl()).toBeUndefined();
    // The proxy sends these two to the API as they are, not under /api.
    expect(urls.mediaUrl("/uploads/w/a.png")).toBe("/uploads/w/a.png");
    expect(urls.mediaUrl("/thumbnails/x.svg?v=1")).toBe("/thumbnails/x.svg?v=1");
    expect(urls.mediaUrl("https://cdn.example/a.png")).toBe("https://cdn.example/a.png");

    vi.stubEnv("APP_URL", "https://one.example/");
    expect(urls.absoluteApiUrl()).toBe("https://one.example/api");
    vi.stubGlobal("window", { location: { origin: "https://two.example" } });
    expect(urls.absoluteApiUrl()).toBe("https://two.example/api");
  });

  it("its server needs the address of the API inside the installation", async () => {
    const urls = await build("/api", "/");
    vi.stubEnv("API_INTERNAL_URL", "");
    expect(() => urls.serverApiUrl()).toThrow(/API_INTERNAL_URL is not set/);
    vi.stubEnv("API_INTERNAL_URL", "http://api:4000/");
    expect(urls.serverApiUrl()).toBe("http://api:4000");
  });

  it("a build for one known server", async () => {
    const urls = await build("https://api.example.test", "https://ws.example.test");
    expect(urls.socketUrl()).toBe("https://ws.example.test");
    expect(urls.serverApiUrl()).toBe("https://api.example.test");
    expect(urls.absoluteApiUrl()).toBe("https://api.example.test");
    expect(urls.mediaUrl("/thumbnails/x.svg")).toBe("https://api.example.test/thumbnails/x.svg");
  });

  it("without a socket address the API's is used", async () => {
    expect((await build("https://api.example.test", "")).socketUrl()).toBe("https://api.example.test");
  });
});
