// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@edition/security-headers", async () => import("../security-headers"));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("content-security header without the cloud folder", () => {
  it("names no outside service but the captcha providers of public forms", async () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "/api");
    vi.stubEnv("NEXT_PUBLIC_SOCKET_URL", "/");
    vi.stubEnv("NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY", "pk_test_ZXhhbXBsZS5jbGVyay5hY2NvdW50cy5kZXYk");
    vi.stubEnv("NEXT_PUBLIC_SENTRY_DSN", "https://pub123@o456.ingest.us.sentry.io/789");
    const { reportOnlyCsp } = await import("../../lib/csp");
    const csp = reportOnlyCsp({ origin: "https://customer.test", drawioOrigin: null });
    expect(csp).not.toMatch(/clerk|sentry|stripe|tellzm/i);
    expect(csp).toContain("https://challenges.cloudflare.com");
  });
});
