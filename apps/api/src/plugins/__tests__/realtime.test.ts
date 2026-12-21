import { describe, it, expect, afterEach } from "vitest";
import Fastify, { type FastifyInstance } from "fastify";
import { isRealtimeEnabled, registerRealtime } from "../realtime.js";

let app: FastifyInstance | null = null;
afterEach(async () => {
  await app?.close();
  app = null;
  delete process.env["REALTIME_ENABLED"];
});

describe("isRealtimeEnabled", () => {
  it("is true only for the exact string 'true'", () => {
    expect(isRealtimeEnabled({ REALTIME_ENABLED: "true" })).toBe(true);
    expect(isRealtimeEnabled({ REALTIME_ENABLED: "false" })).toBe(false);
    expect(isRealtimeEnabled({})).toBe(false);
  });
});

describe("registerRealtime", () => {
  it("registers the socket plugin when the flag is on", async () => {
    process.env["REALTIME_ENABLED"] = "true";
    app = Fastify();
    await registerRealtime(app);
    await app.ready();
    expect(app.hasDecorator("socketService")).toBe(true);
  });

  it("does nothing when the flag is off", async () => {
    delete process.env["REALTIME_ENABLED"];
    app = Fastify();
    await registerRealtime(app);
    await app.ready();
    expect(app.hasDecorator("socketService")).toBe(false);
  });
});
