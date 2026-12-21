import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { prisma, resetDb } from "../../__tests__/setup.js";
import setupRoute from "../setup.route.js";
import * as passwords from "../../services/auth/password.service.js";
import { rotateSetupCode } from "../../services/setup-code.service.js";

const ORIGIN = "https://app.example.test";
const COOKIE = "__Host-tellzm_session";
const PASSWORD = "correct horse battery staple";

let app: FastifyInstance;

beforeAll(async () => {
  app = Fastify();
  app.decorate("prisma", prisma);
  app.decorate("redis", null as never);
  await app.register(setupRoute);
});
afterAll(() => app.close());

beforeEach(async () => {
  await resetDb();
  vi.stubEnv("APP_URL", ORIGIN);
  vi.stubEnv("AUTH_SECRET", "test-auth-secret-at-least-32-characters-long");
  passwords.__setScryptParamsForTests({ N: 1024, r: 8, p: 1 });
  await prisma.installationState.create({
    data: { id: 1, firstVersion: "1", currentVersion: "1", encryptionCheck: "x" },
  });
});

async function postSetup(code: string) {
  const response = await app.inject({
    method: "POST",
    url: "/setup",
    headers: { origin: ORIGIN, "content-type": "application/json" },
    payload: {
      code,
      name: "Owner",
      email: "owner@example.test",
      password: PASSWORD,
      companyName: "Co",
      workspaceName: "Team",
    },
  });
  const body = response.json<{ data?: { signedIn: boolean; slug: string }; error?: { code: string } }>();
  const setCookie = response.headers["set-cookie"];
  return {
    status: response.statusCode,
    data: body.data,
    code: body.error?.code,
    cookie: typeof setCookie === "string" ? setCookie.split(";")[0]!.split("=")[1]! : "",
    cacheControl: response.headers["cache-control"],
  };
}

describe("setup routes", () => {
  it("reports status and completes with a session cookie", async () => {
    const status = await app.inject({ method: "GET", url: "/setup/status" });
    expect(status.statusCode).toBe(200);
    expect(status.json()).toMatchObject({ success: true, data: { required: true } });
    expect(status.headers["cache-control"]).toBe("no-store");

    const code = await rotateSetupCode(prisma);
    if ("done" in code) throw new Error("expected open");
    const done = await postSetup(code.code);
    expect(done).toMatchObject({ status: 200, data: { signedIn: true, slug: expect.any(String) }, cookie: expect.any(String) });
    expect(done.cacheControl).toBe("no-store");

    const closed = await postSetup(code.code);
    expect(closed).toMatchObject({ status: 404, code: "NOT_FOUND" });
  });

  it("refuses another website and a body that is not JSON, and changes nothing", async () => {
    const code = await rotateSetupCode(prisma);
    if ("done" in code) throw new Error("expected open");
    const payload = { code: code.code, name: "O", email: "o@example.test", password: PASSWORD, companyName: "C", workspaceName: "W" };
    const other = await app.inject({ method: "POST", url: "/setup", headers: { origin: "https://evil.example.test" }, payload });
    expect(other.statusCode).toBe(403);
    const form = await app.inject({
      method: "POST",
      url: "/setup",
      headers: { origin: ORIGIN, "content-type": "text/plain" },
      payload: JSON.stringify(payload),
    });
    expect(form.statusCode).toBeGreaterThanOrEqual(400);
    expect(await prisma.user.count()).toBe(0);
  });
});
