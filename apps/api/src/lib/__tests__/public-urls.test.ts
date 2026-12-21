import { describe, it, expect, beforeEach, afterEach } from "vitest";
import {
  appUrl,
  apiPublicUrl,
  assertPublicUrls,
  mcpResourceUrl,
  mcpPublicOrigin,
  mcpHost,
  usesDedicatedMcpHost,
  requestHostIsDedicatedMcpHost,
  mcpMissingBearerWwwAuthenticate,
  mcpProtectedResourceMetadataUrl,
  supportEmail,
} from "../public-urls.js";

const KEYS = ["NODE_ENV", "APP_URL", "API_PUBLIC_URL", "MCP_PUBLIC_ORIGIN", "SUPPORT_INBOX"] as const;
let saved: Record<string, string | undefined> = {};

beforeEach(() => {
  saved = {};
  for (const key of KEYS) saved[key] = process.env[key];
  for (const key of KEYS) delete process.env[key];
});

afterEach(() => {
  for (const key of KEYS) {
    const value = saved[key];
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("public-urls (T012)", () => {
  it("defaults APP_URL and API_PUBLIC_URL to localhost outside production", () => {
    expect(appUrl()).toBe("http://localhost:3000");
    expect(apiPublicUrl()).toBe("http://localhost:4000");
  });

  it("throws in production when APP_URL or API_PUBLIC_URL is missing", () => {
    process.env["NODE_ENV"] = "production";
    expect(() => appUrl()).toThrow(/APP_URL is required in production/);
    process.env["APP_URL"] = "https://app.prod.test";
    expect(() => apiPublicUrl()).toThrow(/API_PUBLIC_URL is required in production/);
  });

  it("strips trailing slashes from configured origins", () => {
    process.env["APP_URL"] = "https://app.example.test/";
    process.env["API_PUBLIC_URL"] = "https://api.example.test///";
    expect(appUrl()).toBe("https://app.example.test");
    expect(apiPublicUrl()).toBe("https://api.example.test");
  });

  it("accepts a path for the API only", () => {
    process.env["API_PUBLIC_URL"] = "https://one.example.test/api/";
    expect(apiPublicUrl()).toBe("https://one.example.test/api");
    process.env["APP_URL"] = "https://one.example.test/app";
    expect(() => appUrl()).toThrow(/APP_URL must not include a path/);
  });

  it("stops the start with the name of a missing or malformed setting", () => {
    process.env["NODE_ENV"] = "production";
    process.env["APP_URL"] = "https://app.example.test";
    expect(() => assertPublicUrls()).toThrow(/API_PUBLIC_URL is required/);
    process.env["API_PUBLIC_URL"] = "api.example.test";
    expect(() => assertPublicUrls()).toThrow(/API_PUBLIC_URL must be a full address/);
    process.env["API_PUBLIC_URL"] = "localhost:4000";
    expect(() => assertPublicUrls()).toThrow(/API_PUBLIC_URL must start with/);
    process.env["API_PUBLIC_URL"] = "https://api.example.test";
    expect(() => assertPublicUrls()).not.toThrow();
  });

  it("names the address a client connects to: the root of its own host, /mcp on a shared one", () => {
    process.env["APP_URL"] = "https://one.example.test";
    process.env["API_PUBLIC_URL"] = "https://one.example.test/api";
    process.env["MCP_PUBLIC_ORIGIN"] = "https://one.example.test";
    expect(mcpResourceUrl()).toBe("https://one.example.test/mcp");
    process.env["MCP_PUBLIC_ORIGIN"] = "https://mcp.example.test";
    expect(mcpResourceUrl()).toBe("https://mcp.example.test");
  });

  it("derives mcpPublicOrigin from APP_URL when MCP_PUBLIC_ORIGIN is unset", () => {
    process.env["APP_URL"] = "https://shared.example.test";
    process.env["API_PUBLIC_URL"] = "https://shared.example.test";
    expect(mcpPublicOrigin()).toBe("https://shared.example.test");
    expect(usesDedicatedMcpHost()).toBe(false);
    expect(requestHostIsDedicatedMcpHost("shared.example.test")).toBe(false);
  });

  it("treats a separate MCP_PUBLIC_ORIGIN host as dedicated", () => {
    process.env["APP_URL"] = "https://app.example.test";
    process.env["API_PUBLIC_URL"] = "https://api.example.test";
    process.env["MCP_PUBLIC_ORIGIN"] = "https://mcp.example.test";
    expect(mcpHost()).toBe("mcp.example.test");
    expect(usesDedicatedMcpHost()).toBe(true);
    expect(requestHostIsDedicatedMcpHost("mcp.example.test:443")).toBe(true);
    expect(requestHostIsDedicatedMcpHost("app.example.test")).toBe(false);
  });

  it("pins WWW-Authenticate and resource metadata for a dedicated assistant origin", () => {
    process.env["APP_URL"] = "https://app.example.test";
    process.env["API_PUBLIC_URL"] = "https://api.example.test";
    process.env["MCP_PUBLIC_ORIGIN"] = "https://mcp.example.test";
    expect(mcpProtectedResourceMetadataUrl()).toBe(
      "https://mcp.example.test/.well-known/oauth-protected-resource",
    );
    expect(mcpMissingBearerWwwAuthenticate()).toBe(
      'Bearer realm="mcp.example.test", resource_metadata="https://mcp.example.test/.well-known/oauth-protected-resource"',
    );
  });

  it("returns supportEmail only when SUPPORT_INBOX is set", () => {
    expect(supportEmail()).toBeUndefined();
    process.env["SUPPORT_INBOX"] = "  help@example.test ";
    expect(supportEmail()).toBe("help@example.test");
  });
});
