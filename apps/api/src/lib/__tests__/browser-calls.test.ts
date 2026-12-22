/** What the browser needs from the server to save and delete, with the options the server itself uses. */
import cors from "@fastify/cors";
import Fastify, { type FastifyInstance } from "fastify";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { acceptBodylessDelete } from "../bodyless-delete.js";
import { corsOptions } from "../cors-options.js";

let app: FastifyInstance;
beforeAll(async () => {
  app = Fastify();
  app.addHook("onRequest", acceptBodylessDelete);
  await app.register(cors, corsOptions);
  app.delete("/thing", async (request) => ({ body: request.body ?? null }));
  await app.ready();
});
afterAll(() => app.close());

describe("calls from the web app on another address", () => {
  it.each(["GET", "POST", "PUT", "PATCH", "DELETE"])("%s is allowed", async (method) => {
    const res = await app.inject({
      method: "OPTIONS",
      url: "/thing",
      headers: { origin: "http://localhost:3000", "access-control-request-method": method },
    });
    expect(res.statusCode).toBe(204);
    expect(String(res.headers["access-control-allow-methods"]).split(/, */)).toContain(method);
  });
});

describe("DELETE that names JSON as its type", () => {
  const headers = { "content-type": "application/json" };

  it("works without a body", async () => {
    const res = await app.inject({ method: "DELETE", url: "/thing", headers });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ body: null });
  });

  it("still has its body when there is one", async () => {
    const res = await app.inject({ method: "DELETE", url: "/thing", headers, payload: JSON.stringify({ ids: ["a"] }) });
    expect(res.json()).toEqual({ body: { ids: ["a"] } });
  });

  it("a body that is not JSON is still refused", async () => {
    expect((await app.inject({ method: "DELETE", url: "/thing", headers, payload: "{" })).statusCode).toBe(400);
  });
});
