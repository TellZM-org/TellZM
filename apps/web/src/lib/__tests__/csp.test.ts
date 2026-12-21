// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@edition/security-headers", async () => import("../../edition/security-headers"));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

const part = (csp: string, name: string) =>
  csp.split("; ").find((directive) => directive.startsWith(`${name} `)) ?? "";

describe("report-only content-security header (spec 078 T184, 081 T078)", () => {
  it("app and API under one address: follows the address the page was asked at", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "/api");
    vi.stubEnv("NEXT_PUBLIC_SOCKET_URL", "/");
    const { reportOnlyCsp } = await import("../csp");
    for (const host of ["one.example", "two.example"]) {
      const csp = reportOnlyCsp({ origin: `https://${host}`, drawioOrigin: `https://draw.${host}/` });
      expect(part(csp, "connect-src")).toContain(`https://${host} wss://${host} https://draw.${host} `);
      expect(part(csp, "frame-src")).toContain(`https://draw.${host} `);
    }
  });

  it("separate addresses: names the API and the socket server of the build", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test/v1");
    vi.stubEnv("NEXT_PUBLIC_SOCKET_URL", "https://ws.example.test");
    const { reportOnlyCsp } = await import("../csp");
    const csp = reportOnlyCsp({ origin: "https://app.example.test", drawioOrigin: null });
    expect(part(csp, "connect-src")).toContain(
      "https://api.example.test wss://api.example.test https://ws.example.test wss://ws.example.test",
    );
    expect(csp).not.toContain("https://app.example.test");
  });

  it("has the captcha providers of public forms, and never limits framing", async () => {
    const { reportOnlyCsp } = await import("../csp");
    const csp = reportOnlyCsp({ origin: "https://app.example.test", drawioOrigin: null });
    for (const host of ["challenges.cloudflare.com", "js.hcaptcha.com", "www.google.com", "www.recaptcha.net"]) {
      expect(part(csp, "script-src")).toContain(`https://${host}`);
    }
    // Embeddable pages (published pages, public forms, shared views) get this header too.
    expect(csp).not.toContain("frame-ancestors");
    expect(csp).not.toContain("null");
  });

  it("a page address that cannot be read adds nothing", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "/api");
    vi.stubEnv("NEXT_PUBLIC_SOCKET_URL", "/");
    const { reportOnlyCsp } = await import("../csp");
    const csp = reportOnlyCsp({ origin: "https://a b; script-src *", drawioOrigin: "not an address" });
    expect(csp).not.toContain("script-src *");
    expect(part(csp, "frame-src")).not.toContain("not an address");
  });
});
