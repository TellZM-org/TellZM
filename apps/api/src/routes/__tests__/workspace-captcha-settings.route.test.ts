// Contract tests for /workspaces/:workspaceId/captcha-settings (feature 072).
import { describe, expect, it, vi, beforeEach } from "vitest";
import Fastify from "fastify";
import workspaceCaptchaSettingsRoute from "../workspace-captcha-settings.route.js";

vi.mock("../../services/administrators.js", () => ({
  refuseWithoutRight: vi.fn(),
}));

vi.mock("../../services/base/workspace-captcha.service.js", () => ({
  getWorkspaceCaptchaSettings: vi.fn(),
  updateWorkspaceCaptchaSettings: vi.fn(),
}));

import { refuseWithoutRight } from "../../services/administrators.js";
import {
  getWorkspaceCaptchaSettings,
  updateWorkspaceCaptchaSettings,
} from "../../services/base/workspace-captcha.service.js";

const defaultDto = {
  provider: "none" as const,
  siteKey: null,
  minScore: 0.5,
  enabledForPublicForms: false,
  secretConfigured: false,
};

function buildApp() {
  const app = Fastify();
  app.decorateRequest("user", null);
  app.addHook("preHandler", async (request) => {
    const u = request.headers["x-test-user"];
    if (typeof u === "string" && u) {
      (request as { user: { id: string } }).user = { id: u };
    }
  });
  app.decorate("prisma", {} as never);
  app.register(workspaceCaptchaSettingsRoute);
  return app;
}

describe("GET /workspaces/:workspaceId/captcha-settings", () => {
  beforeEach(() => {
    vi.mocked(refuseWithoutRight).mockReset();
    vi.mocked(getWorkspaceCaptchaSettings).mockReset();
    vi.mocked(updateWorkspaceCaptchaSettings).mockReset();
  });

  it("returns 401 when unauthenticated", async () => {
    const app = buildApp();
    const r = await app.inject({ method: "GET", url: "/workspaces/ws1/captcha-settings" });
    expect(r.statusCode).toBe(401);
    await app.close();
  });

  it("returns 403 without the right to change settings", async () => {
    vi.mocked(refuseWithoutRight).mockResolvedValue({ error: "FORBIDDEN", message: "No" });
    const app = buildApp();
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/captcha-settings",
      headers: { "x-test-user": "user-1" },
    });
    expect(r.statusCode).toBe(403);
    await app.close();
  });

  it("returns DTO for admin", async () => {
    vi.mocked(refuseWithoutRight).mockResolvedValue(null);
    vi.mocked(getWorkspaceCaptchaSettings).mockResolvedValue({
      ...defaultDto,
      provider: "turnstile",
      siteKey: "pk",
      secretConfigured: true,
      enabledForPublicForms: true,
    });
    const app = buildApp();
    const r = await app.inject({
      method: "GET",
      url: "/workspaces/ws1/captcha-settings",
      headers: { "x-test-user": "admin-1" },
    });
    expect(r.statusCode).toBe(200);
    const body = r.json() as { success: boolean; data: { secretConfigured: boolean; siteKey: string } };
    expect(body.success).toBe(true);
    expect(body.data.secretConfigured).toBe(true);
    expect(body.data.siteKey).toBe("pk");
    expect(body.data).not.toHaveProperty("secretKey");
    await app.close();
  });
});

describe("PUT /workspaces/:workspaceId/captcha-settings", () => {
  beforeEach(() => {
    vi.mocked(refuseWithoutRight).mockReset();
    vi.mocked(getWorkspaceCaptchaSettings).mockReset();
    vi.mocked(updateWorkspaceCaptchaSettings).mockReset();
  });

  it("returns 400 when enable-without-keys validation fails", async () => {
    vi.mocked(refuseWithoutRight).mockResolvedValue(null);
    vi.mocked(updateWorkspaceCaptchaSettings).mockResolvedValue({
      error: "VALIDATION_ERROR",
      message: "provider keys required to enable",
    });
    const app = buildApp();
    const r = await app.inject({
      method: "PUT",
      url: "/workspaces/ws1/captcha-settings",
      headers: { "x-test-user": "admin-1" },
      payload: { provider: "none", enabledForPublicForms: true },
    });
    expect(r.statusCode).toBe(400);
    const body = r.json() as { success: boolean; error: { code: string } };
    expect(body.error.code).toBe("VALIDATION_ERROR");
    await app.close();
  });

  it("returns updated DTO for admin", async () => {
    vi.mocked(refuseWithoutRight).mockResolvedValue(null);
    vi.mocked(updateWorkspaceCaptchaSettings).mockResolvedValue({
      data: {
        provider: "turnstile",
        siteKey: "pk",
        minScore: 0.5,
        enabledForPublicForms: true,
        secretConfigured: true,
      },
    });
    const app = buildApp();
    const r = await app.inject({
      method: "PUT",
      url: "/workspaces/ws1/captcha-settings",
      headers: { "x-test-user": "admin-1" },
      payload: {
        provider: "turnstile",
        siteKey: "pk",
        secretKey: "sk",
        enabledForPublicForms: true,
      },
    });
    expect(r.statusCode).toBe(200);
    const body = r.json() as { data: { secretConfigured: boolean } };
    expect(body.data.secretConfigured).toBe(true);
    await app.close();
  });
});
