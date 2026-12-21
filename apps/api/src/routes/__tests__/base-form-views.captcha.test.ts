// Public form submit — CAPTCHA_FAILED maps to HTTP 403 (feature 072).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import Fastify from "fastify";
import baseFormViewsRoute from "../base-form-views.route.js";

vi.mock("../../services/base/base-form-view.service.js", () => ({
  loadFormByToken: vi.fn(),
  submitForm: vi.fn(),
  searchRelations: vi.fn(),
}));

import * as svc from "../../services/base/base-form-view.service.js";

describe("POST /forms/views/:token/submit — CAPTCHA_FAILED", () => {
  beforeEach(() => {
    vi.mocked(svc.submitForm).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 403 when captcha verification fails", async () => {
    vi.mocked(svc.submitForm).mockResolvedValue({
      error: "CAPTCHA_FAILED",
      message: "CAPTCHA verification failed",
    });

    const app = Fastify();
    app.decorate("prisma", {} as never);
    app.decorate("redis", null as never);
    await app.register(baseFormViewsRoute);
    await app.ready();

    const r = await app.inject({
      method: "POST",
      url: "/forms/views/tok_abc/submit",
      payload: { values: { f1: "x" }, captchaToken: "bad" },
    });
    expect(r.statusCode).toBe(403);
    const body = r.json() as { error: { code: string } };
    expect(body.error.code).toBe("CAPTCHA_FAILED");
    expect(svc.submitForm).toHaveBeenCalledWith(
      expect.anything(),
      "tok_abc",
      { f1: "x" },
      expect.objectContaining({ captchaToken: "bad" }),
    );
    await app.close();
  });
});
