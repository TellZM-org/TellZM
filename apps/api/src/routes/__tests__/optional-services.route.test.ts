import Fastify from "fastify";
import { afterEach, expect, it, vi } from "vitest";
import optionalServicesRoute from "../optional-services.route.js";

afterEach(() => vi.unstubAllEnvs());

async function ask(signedIn = true) {
  const app = Fastify();
  app.decorateRequest("user", null);
  if (signedIn) app.addHook("onRequest", async (request) => void (request.user = { id: "u" } as typeof request.user));
  await app.register(optionalServicesRoute);
  const res = await app.inject({ method: "GET", url: "/optional-services" });
  await app.close();
  return { status: res.statusCode, data: res.json<{ data?: unknown }>().data };
}

it("names the settings that are missing, never their values", async () => {
  for (const name of ["SMTP_HOST", "RESEND_API_KEY", "GOOGLE_SHEETS_ENABLED", "GOOGLE_CLIENT_SECRET"]) vi.stubEnv(name, "");
  vi.stubEnv("GOOGLE_CLIENT_ID", "the-id");
  expect((await ask()).data).toEqual({
    mail: "SMTP_HOST and EMAIL_FROM, or RESEND_API_KEY",
    googleSheets: "GOOGLE_SHEETS_ENABLED=true, GOOGLE_CLIENT_SECRET",
  });
});

it("null where nothing is missing", async () => {
  vi.stubEnv("RESEND_API_KEY", "re_1");
  for (const [name, value] of [["GOOGLE_SHEETS_ENABLED", "true"], ["GOOGLE_CLIENT_ID", "a"], ["GOOGLE_CLIENT_SECRET", "b"]] as const) {
    vi.stubEnv(name, value);
  }
  expect((await ask()).data).toEqual({ mail: null, googleSheets: null });
});

it("is for people who are signed in", async () => {
  expect((await ask(false)).status).toBe(401);
});
