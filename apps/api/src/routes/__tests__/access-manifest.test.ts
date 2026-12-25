/**
 * Access-manifest gate (spec 078 T021, contract access-control.md §1, R3).
 *
 * Builds a Fastify app, registers the same decorators route files consume
 * at registration time (admin-auth's requireAdmin, permission plugin's
 * requirePermission), adds an onRoute hook BEFORE registerRoutes, and
 * collects every "METHOD /pattern" the API registers. Then:
 *
 *   1. every registered route has an entry in lib/access-manifest.ts —
 *      a route added later without an access decision fails here;
 *   2. every manifest key (except the three inline health patterns of
 *      index.ts, which never pass through registerRoutes) matches a
 *      registered route — no stale entries;
 *   3. every "custom" entry states its reason;
 *   4. no entry carries a `pending` flag (the flag marked routes whose guard
 *      was not built yet; spec 078 T075 removed the last one and the field).
 *
 * Harness mirrors plugins/__tests__/auth.mcp-host.test.ts: bare Fastify,
 * real prisma from __tests__/setup.js and a real ioredis handle on
 * REDIS_URL (both only needed because route modules capture the decorated
 * instances at plugin-body time; nothing queries at registration).
 * Automatic HEAD duplicates and the "*" catch-all are ignored, matching
 * the drift-guard test in auth.mcp-host.test.ts.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import { type FastifyInstance } from "fastify";
import { Redis } from "ioredis";

// Some route modules read these at import time (member-profile.service.ts,
// billing preflight); pin them before the route imports land.
vi.hoisted(() => {
  process.env["CLERK_SECRET_KEY"] ??= "sk_test_access_manifest";
  process.env["BILLING_ENFORCEMENT"] ??= "report";
  // The diagnostics routes (spec 078 T107) register only under
  // DIAGNOSTICS_ENABLED=1. Pinning the flag ON here is the manifest's shape
  // for flag-conditional routes: the harness collects the routes exactly as
  // UAT boots them, so both gate directions stay live — a route registered
  // without an entry fails check 1, and removing the route or its
  // registration while the entry stays fails check 2 (stale).
  process.env["DIAGNOSTICS_ENABLED"] ??= "1";
  // Same shape for the UAT-only demo companion route (spec 079 T068).
  process.env["DEMO_COMPANION_ENABLED"] ??= "1";
});

import { prisma } from "../../__tests__/setup.js";
import { buildAppAndCollectRoutes } from "../collect-registered-routes.js";
import { ACCESS_MANIFEST, accessManifest } from "../../lib/access-manifest.js";
import { PROJECT_CONTENT_OF_ROUTES, projectContentOfRoute } from "../../lib/project-content.js";
import { loadEdition } from "../../edition/load.js";

// The three health routes are inline in index.ts and are the only manifest
// keys that never pass through registerRoutes.
const INLINE_HEALTH_KEYS = ["GET /health", "GET /health/ready", "GET /health/live"];

const redis = new Redis(process.env["REDIS_URL"] ?? "redis://localhost:6379", {
  lazyConnect: true,
  maxRetriesPerRequest: null,
});

let collected: string[] = [];
let app: FastifyInstance;

beforeAll(async () => {
  await loadEdition();
  collected = [];
  const built = await buildAppAndCollectRoutes({ prisma, redis });
  app = built.app;
  collected = built.routes;
});

afterAll(async () => {
  await app.close();
  await redis.quit().catch(() => undefined);

  const counts: Record<string, number> = {};
  let pending = 0;
  const manifest = accessManifest();
  for (const entry of Object.values(manifest)) {
    counts[entry.access] = (counts[entry.access] ?? 0) + 1;
    if ("pending" in entry) pending += 1;
  }
  console.log(
    `[access-manifest] collected routes: ${collected.length} · manifest entries: ${Object.keys(manifest).length} · ` +
      `by class: ${JSON.stringify(counts)} · pending: ${pending}`,
  );
});

describe("access manifest covers every registered route", () => {
  it("every registered route has a manifest entry", () => {
    const manifest = accessManifest();
    const missing = collected.filter((k) => !(k in manifest));
    expect(
      missing,
      `${missing.length} route(s) registered without a manifest entry — ` +
        `decide the access class in apps/api/src/lib/access-manifest.ts:\n  ${missing.join("\n  ")}`,
    ).toEqual([]);
  });

  it("every manifest key (except the inline health patterns) matches a registered route", () => {
    const manifest = accessManifest();
    const registered = new Set(collected);
    const stale = Object.keys(manifest).filter(
      (k) => !INLINE_HEALTH_KEYS.includes(k) && !registered.has(k),
    );
    expect(
      stale,
      `${stale.length} manifest entr(y/ies) match no registered route — ` +
        `remove or rename them in apps/api/src/lib/access-manifest.ts:\n  ${stale.join("\n  ")}`,
    ).toEqual([]);
  });

  it('every "custom" entry has a non-empty reason', () => {
    const manifest = accessManifest();
    const reasonless = Object.entries(manifest)
      .filter(([, entry]) => entry.access === "custom" && !entry.reason?.trim())
      .map(([k]) => k);
    expect(reasonless).toEqual([]);
  });

  // `pending` is no longer a field of ManifestEntry (spec 078 T075); this
  // catches an entry that carries the key anyway.
  it("no entry is pending", () => {
    const manifest = accessManifest();
    const pending = Object.entries(manifest)
      .filter(([, entry]) => "pending" in entry)
      .map(([k]) => k);
    expect(pending).toEqual([]);
  });

  it("every route says what it does with projects (lib/project-content.ts, spec 086)", () => {
    const silent = Object.entries(accessManifest())
      .filter(([k, entry]) => !projectContentOfRoute(k) && !entry.projects)
      .map(([k]) => k);
    expect(silent, `no line in PROJECT_CONTENT_OF_ROUTES fits:\n  ${silent.join("\n  ")}`).toEqual([]);
  });

  it("every line about projects counts for at least one route of the core", () => {
    const used = new Set(Object.keys(ACCESS_MANIFEST).map(projectContentOfRoute));
    const unused = PROJECT_CONTENT_OF_ROUTES.filter((line) => !used.has(line)).map(([, pattern]) => pattern);
    expect(unused).toEqual([]);
  });

  it("content of all projects needs a reason", () => {
    const silent = PROJECT_CONTENT_OF_ROUTES.filter(([value, , reason]) => value.endsWith("complete") && !reason);
    expect(silent).toEqual([]);
  });
});
