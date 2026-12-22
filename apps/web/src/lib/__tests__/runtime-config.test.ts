// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@edition/runtime-site", async () => import("../../edition/runtime-site"));

import { GET } from "../../../app/runtime-config.js/route";
import { getRuntimeConfig, readRuntimeConfig, runtimeConfigScript } from "../runtime-config";

const NAMES = ["APP_URL", "DRAWIO_ORIGIN", "MCP_PUBLIC_ORIGIN", "MAIL_AVAILABLE", "TELLZM_VERSION", "SOURCE_URL"];

describe("settings of the installation for the browser (spec 081 T075)", () => {
  beforeEach(() => NAMES.forEach((name) => vi.stubEnv(name, "")));
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("nothing set: no diagram editor, no mail, and no address of ours", () => {
    expect(readRuntimeConfig()).toEqual({
      drawioOrigin: null,
      publicUrl: null,
      mcpUrl: null,
      mailAvailable: false,
      version: null,
      sourceUrl: "https://github.com/TellZM-org/TellZM",
    });
  });

  it("the source code is that of the running version, or where the installation says", () => {
    vi.unstubAllEnvs();
    vi.stubEnv("TELLZM_VERSION", "1.2.3");
    expect(readRuntimeConfig().sourceUrl).toBe("https://github.com/TellZM-org/TellZM/tree/v1.2.3");
    vi.stubEnv("SOURCE_URL", "https://example.test/our-changes");
    expect(readRuntimeConfig().sourceUrl).toBe("https://example.test/our-changes");
  });

  it("an assistant connects under the app's address unless it has its own", () => {
    vi.stubEnv("APP_URL", "https://one.example/");
    expect(readRuntimeConfig().mcpUrl).toBe("https://one.example/mcp");
    vi.stubEnv("MCP_PUBLIC_ORIGIN", "https://mcp.one.example");
    expect(readRuntimeConfig().mcpUrl).toBe("https://mcp.one.example");
  });

  it("answers with the settings of this moment, never kept, and with nothing else", async () => {
    vi.stubEnv("APP_URL", "https://one.example");
    vi.stubEnv("DRAWIO_ORIGIN", "https://draw.one.example");
    vi.stubEnv("ADMIN_SECRET", "do-not-leak");
    const response = GET();
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.text();
    expect(JSON.parse(body.replace(/^window\.__TELLZM_RUNTIME__=|;$/g, ""))).toEqual({
      drawioOrigin: "https://draw.one.example",
      publicUrl: "https://one.example",
      mcpUrl: "https://one.example/mcp",
      mailAvailable: false,
      version: null,
      sourceUrl: "https://github.com/TellZM-org/TellZM",
    });
  });

  it("a value cannot end the script", () => {
    vi.stubEnv("TELLZM_VERSION", "</script><script>alert(1)");
    expect(runtimeConfigScript(readRuntimeConfig())).not.toContain("<");
  });

  it("in the browser the answer of the server counts", () => {
    const told = { ...readRuntimeConfig(), drawioOrigin: "https://draw.two.example" };
    vi.stubGlobal("window", { __TELLZM_RUNTIME__: told });
    expect(getRuntimeConfig().drawioOrigin).toBe("https://draw.two.example");
    vi.stubGlobal("window", {});
    expect(getRuntimeConfig().drawioOrigin).toBeNull();
  });
});
