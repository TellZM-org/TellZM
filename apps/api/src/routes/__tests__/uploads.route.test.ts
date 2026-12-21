import { describe, it, expect, beforeEach, vi } from "vitest";
import Fastify from "fastify";

vi.mock("../../services/storage/object-store.js", async (orig) => {
  const actual = await orig<typeof import("../../services/storage/object-store.js")>();
  return { ...actual, systemDefaultConfig: vi.fn(() => null), getObject: vi.fn() };
});

import * as store from "../../services/storage/object-store.js";
import uploadsRoute from "../uploads.route.js";

const WS = "ws_abc-123";
const FILE = `${"a1".repeat(16)}.png`;

async function build() {
  const app = Fastify();
  await app.register(uploadsRoute);
  return app;
}

describe("GET /uploads/:workspaceId/:filename", () => {
  beforeEach(() => vi.mocked(store.getObject).mockReset());

  it("serves the bytes with the extension's Content-Type", async () => {
    vi.mocked(store.getObject).mockResolvedValue({ body: Buffer.from("PNGDATA"), contentType: "image/png" });
    const app = await build();
    const res = await app.inject({ method: "GET", url: `/uploads/${WS}/${FILE}` });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.toString()).toBe("PNGDATA");
    expect(res.headers["content-type"]).toBe("image/png");
    expect(res.headers["content-length"]).toBe("7");
    expect(res.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(vi.mocked(store.getObject).mock.calls[0]?.[1]).toBe(`${WS}/${FILE}`);
  });

  it("returns 404 when the object is absent", async () => {
    vi.mocked(store.getObject).mockResolvedValue(null);
    const app = await build();
    const res = await app.inject({ method: "GET", url: `/uploads/${WS}/${FILE}` });
    expect(res.statusCode).toBe(404);
  });

  it("rejects a bad workspaceId / filename shape with 404", async () => {
    const app = await build();
    for (const url of [`/uploads/${WS}/evil.png`, `/uploads/bad.ws/${FILE}`, `/uploads/${WS}/${"A".repeat(32)}.png`]) {
      const res = await app.inject({ method: "GET", url });
      expect(res.statusCode).toBe(404);
    }
    expect(store.getObject).not.toHaveBeenCalled();
  });
});
