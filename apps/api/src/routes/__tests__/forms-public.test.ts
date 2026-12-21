// 073 — anonymous public platform Form routes (schema + submit).
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { PublicPlatformFormSchema } from "@axon/shared-types";
import Fastify from "fastify";
import formsRoutes from "../forms.route.js";

vi.mock("../../services/form.service.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../services/form.service.js")>();
  return {
    ...actual,
    loadPublicFormByToken: vi.fn(),
    submitPublicForm: vi.fn(),
  };
});

import * as formService from "../../services/form.service.js";

type RateLimitCfg = {
  max?: number;
  timeWindow?: string;
  keyGenerator?: (request: {
    headers?: Record<string, string | string[] | undefined>;
    params?: { token?: string };
    ip: string;
  }) => string;
};

describe("GET /forms/public/:token", () => {
  beforeEach(() => {
    vi.mocked(formService.loadPublicFormByToken).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns 200 with schema on success", async () => {
    const schema: PublicPlatformFormSchema = {
      formId: "frm1",
      name: "Feedback",
      description: null,
      icon: null,
      defaultLanguage: "en",
      fields: [{ key: "title", type: "text", label: "Title", required: true }],
      layout: [],
      settings: {},
      captcha: null,
    };
    vi.mocked(formService.loadPublicFormByToken).mockResolvedValue({ data: schema });

    const app = Fastify();
    app.decorate("prisma", { form: { findFirst: async () => null } } as never);
    app.decorate("redis", null as never);
    await app.register(formsRoutes);
    await app.ready();

    const r = await app.inject({ method: "GET", url: "/forms/public/pub_tok_abc" });
    expect(r.statusCode).toBe(200);
    expect(r.json().data).toEqual(schema);
    expect(formService.loadPublicFormByToken).toHaveBeenCalledWith(expect.anything(), "pub_tok_abc");
    await app.close();
  });

  it("returns 404 when form is not available", async () => {
    vi.mocked(formService.loadPublicFormByToken).mockResolvedValue({
      error: "FORM_NOT_AVAILABLE",
      message: "Form not available",
    });

    const app = Fastify();
    app.decorate("prisma", { form: { findFirst: async () => null } } as never);
    app.decorate("redis", null as never);
    await app.register(formsRoutes);
    await app.ready();

    const r = await app.inject({ method: "GET", url: "/forms/public/bad_token" });
    expect(r.statusCode).toBe(404);
    expect(r.json().error.code).toBe("FORM_NOT_AVAILABLE");
    await app.close();
  });
});

describe("POST /forms/public/:token/submit", () => {
  beforeEach(() => {
    vi.mocked(formService.submitPublicForm).mockReset();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  async function buildApp(ip = "203.0.113.7") {
    const app = Fastify();
    app.decorate("prisma", { form: { findFirst: async () => null } } as never);
    app.decorate("redis", null as never);
    await app.register(formsRoutes);
    await app.ready();
    return {
      app,
      inject: (payload: Record<string, unknown>) =>
        app.inject({
          method: "POST",
          url: "/forms/public/pub_tok_abc/submit",
          payload,
          remoteAddress: ip,
        }),
    };
  }

  it("returns 201 on created outcome", async () => {
    vi.mocked(formService.submitPublicForm).mockResolvedValue({
      data: { outcome: "created", recordId: "rec1", submissionId: "sub1" },
    });
    const { app, inject } = await buildApp();
    const r = await inject({ values: { title: "x" }, captchaToken: "cap" });
    expect(r.statusCode).toBe(201);
    expect(r.json().data.outcome).toBe("created");
    await app.close();
  });

  it("returns 200 on updated or discarded outcomes", async () => {
    vi.mocked(formService.submitPublicForm).mockResolvedValue({
      data: { outcome: "updated", recordId: "rec1" },
    });
    const { app, inject } = await buildApp();
    const updated = await inject({ values: { title: "rev" } });
    expect(updated.statusCode).toBe(200);
    expect(updated.json().data.outcome).toBe("updated");

    vi.mocked(formService.submitPublicForm).mockResolvedValue({ data: { outcome: "discarded" } });
    const discarded = await inject({ values: { title: "spam" } });
    expect(discarded.statusCode).toBe(200);
    expect(discarded.json().data.outcome).toBe("discarded");
    await app.close();
  });

  it("maps service errors to HTTP statuses and threads body + ip to the service", async () => {
    const cases: Array<{ error: string; status: number }> = [
      { error: "CAPTCHA_FAILED", status: 403 },
      { error: "UNKNOWN_FIELD", status: 400 },
      { error: "VALIDATION", status: 400 },
      { error: "FORM_SUBMISSION_QUOTA_EXCEEDED", status: 429 },
      { error: "SUBMISSION_BUSY", status: 429 },
      { error: "DUPLICATE_SUBMISSION", status: 409 },
      { error: "FORM_NOT_AVAILABLE", status: 404 },
    ];

    for (const { error, status } of cases) {
      vi.mocked(formService.submitPublicForm).mockResolvedValue({
        error,
        message: `${error} message`,
      });
      const { app, inject } = await buildApp("198.51.100.42");
      const r = await inject({ values: { title: "t" }, captchaToken: "tok" });
      expect(r.statusCode).toBe(status);
      expect(r.json().error.code).toBe(error);
      expect(formService.submitPublicForm).toHaveBeenCalledWith(
        expect.anything(),
        "pub_tok_abc",
        { title: "t" },
        expect.objectContaining({ captchaToken: "tok", ip: "198.51.100.42" }),
      );
      await app.close();
    }
  });
});

describe("public platform form routes — token-scoped rate limiting", () => {
  it("keys buckets as <ip>:<token>:<route-tag>", async () => {
    const app = Fastify();
    app.decorate("prisma", {} as never);
    app.decorate("redis", null as never);
    const routes: Array<{
      method: string | string[];
      url: string;
      config?: { rateLimit?: RateLimitCfg };
    }> = [];
    app.addHook("onRoute", (opts) => {
      routes.push({
        method: opts.method,
        url: opts.url,
        config: opts.config as { rateLimit?: RateLimitCfg } | undefined,
      });
    });
    await app.register(formsRoutes);
    await app.ready();

    const isMethod = (r: (typeof routes)[number], m: string) =>
      Array.isArray(r.method) ? r.method.includes(m) : r.method === m;

    const schemaRoute = routes.find(
      (r) => r.url === "/forms/public/:token" && isMethod(r, "GET"),
    );
    const submitRoute = routes.find(
      (r) => r.url === "/forms/public/:token/submit" && isMethod(r, "POST"),
    );

    expect(schemaRoute?.config?.rateLimit?.max).toBe(120);
    expect(submitRoute?.config?.rateLimit?.max).toBe(30);
    expect(schemaRoute?.config?.rateLimit?.timeWindow).toBe("1 minute");

    const fakeReq = { headers: {}, params: { token: "pub_tok_abc" }, ip: "203.0.113.7" };
    const schemaKey = schemaRoute!.config!.rateLimit!.keyGenerator!(fakeReq);
    const submitKey = submitRoute!.config!.rateLimit!.keyGenerator!(fakeReq);
    expect(schemaKey).toBe("203.0.113.7:pub_tok_abc:form-public-schema");
    expect(submitKey).toBe("203.0.113.7:pub_tok_abc:form-public-submit");
    expect(schemaKey).not.toBe(submitKey);

    await app.close();
  });
});
