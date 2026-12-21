import { describe, it, expect, beforeEach } from "vitest";
import Fastify from "fastify";
import { prisma } from "../../__tests__/setup.js";
import thumbnailsRoute from "../thumbnails.route.js";
import { readThumbnail, writeThumbnail } from "../../services/diagram/thumbnail-storage.service.js";
import { thumbnailUrlFor } from "../../services/diagram/thumbnail-url.service.js";

// ENCRYPTION_KEY is normally set by the runtime container; the signing key is
// derived from it (thumbnail-url.service.ts). Set it before anything reads it.
if (!process.env["ENCRYPTION_KEY"]) {
  process.env["ENCRYPTION_KEY"] = "0".repeat(64); // 32 bytes hex
}

async function buildApp() {
  const app = Fastify();
  app.decorate("prisma", prisma);
  await app.register(thumbnailsRoute);
  await app.ready();
  return app;
}

let wbId: string;
let updatedAt: Date;

beforeEach(async () => {
  const user = await prisma.user.create({
    data: { clerkId: "user_thumb", email: "thumb@example.com", name: "Thumb" },
  });
  const company = await prisma.company.create({ data: { name: "ThumbCo", slug: "thumbco" } });
  const ws = await prisma.workspace.create({
    data: { name: "Thumb WS", slug: "thumb-ws", companyId: company.id },
  });
  const wb = await prisma.whiteboard.create({
    data: {
      workspaceId: ws.id,
      title: "T",
      ownerId: user.id,
      scene: {
        shapes: [
          { id: "s1", type: "rect", x: 0, y: 0, width: 100, height: 50, style: {}, text: "hi" },
        ],
        connections: [],
        groups: [],
        viewport: { x: 0, y: 0, zoom: 1 },
        schemaVersion: 1,
      },
    },
  });
  wbId = wb.id;
  updatedAt = wb.updatedAt;
});

describe("GET /thumbnails/:id.svg", () => {
  it("regenerates and returns 200 image/svg+xml for a SIGNED address when no stored thumbnail exists", async () => {
    const app = await buildApp();
    const url = thumbnailUrlFor({ id: wbId, updatedAt });
    if (url === null) throw new Error("no signing key in the test environment");
    const res = await app.inject({ method: "GET", url });
    expect(res.statusCode).toBe(200);
    expect(res.headers["content-type"]).toContain("image/svg+xml");
    expect(res.headers["cache-control"]).toBe("private, max-age=300");
    expect(res.body).toContain("<svg");
    // The regenerated SVG was persisted (self-heal), not just returned.
    expect(await readThumbnail(wbId)).toBe(res.body);
  });
  it("draws a stored preview of the old kind again, and leaves any other as it is", async () => {
    const app = await buildApp();
    const url = thumbnailUrlFor({ id: wbId, updatedAt });
    if (url === null) throw new Error("no signing key in the test environment");
    const stored = (fill: string) =>
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 9 9" width="320" height="200" preserveAspectRatio="xMidYMid meet"><rect x="0" y="0" width="9" height="9" fill="${fill}"/></svg>`;
    await writeThumbnail(wbId, stored("#1A1A1A"));
    const fresh = (await app.inject({ method: "GET", url })).body;
    expect(fresh).not.toContain("#1A1A1A");
    expect(await readThumbnail(wbId)).toBe(fresh);
    await writeThumbnail(wbId, stored("#123456"));
    expect((await app.inject({ method: "GET", url })).body).toBe(stored("#123456"));
  });
  it("returns 404 for an unsigned address on an unknown CUID-shaped id", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/thumbnails/cdoesnotexist00000000000.svg" });
    expect(res.statusCode).toBe(404);
  });
  it("returns 400 for a non-CUID id", async () => {
    const app = await buildApp();
    const res = await app.inject({ method: "GET", url: "/thumbnails/not-a-cuid.svg" });
    expect(res.statusCode).toBe(400);
  });
});
