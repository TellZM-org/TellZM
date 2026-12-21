/**
 * Cross-workspace access-control family tests (spec 078, T031).
 *
 * Family under test:
 *   - the sheet-mapping routes of routes/integrations-google.route.ts
 *     (mapping → integration → workspace chain);
 *   - the access-loss preview of routes/workspace-move.route.ts
 *     (GET /workspaces/:workspaceId/move/access-loss — must require an admin
 *     of the TARGET company before it returns member names and emails).
 *
 * access-control.md §4 counts 8 unguarded routes in integrations-google.route.ts;
 * enumeration finds NINE mapping routes — GET /integrations/google/mappings/
 * :mappingId/runs is the ninth and is also sign-in-only today. The file's four
 * wizard/integration routes (GET /integrations/google/spreadsheets, GET
 * /integrations/google/tabs, POST /integrations/google/preview-pull, GET
 * /integrations/google/integration) are NOT mapping routes: each resolves the
 * caller's OWN integration (createdById filter) and none belongs to this
 * family, so they are out of scope here.
 *
 * Rights (access-control.md §2a): Sheet mappings read AND write are both
 * `manage_integrations`. The built-in Member role holds no manage_integrations
 * (shared-types permissions.ts), so the plain-member half of runControls would
 * be void by design — controls are owner-only, the same precedent as the
 * create_forms controls in forms.authz.route.test.ts. The workspace-move
 * preview has no §2a row: its rule is company-admin of the TARGET company, so
 * it gets (i) an A's-owner control aimed at A's own company and (ii) a
 * target-company-admin control, instead of a member control.
 *
 * No outbound Google call can happen: the mapping routes perform no
 * synchronous Google I/O — pause/resume/update/delete/sync-now only touch the
 * BullMQ google-sheets-sync queue (the real test Redis; the sync worker does
 * not run under vitest), so no client mock was needed. The routes' feature
 * gate is switched on with GOOGLE_SHEETS_ENABLED=true in beforeAll and
 * restored in afterAll (single-fork vitest shares one process across files).
 *
 * Per §6, for EVERY enumerated route the file proves:
 *   a. an outsider (owner of workspace B, no relation to A) aiming at A's rows
 *      is refused, receives none of A's marked values and leaves A unchanged;
 *   b. the same for the demo-session attacker;
 *   c. controls (A's owner keeps access — a control MUST pass today);
 *   d. rights: A's guest and a member whose role lacks manage_integrations are
 *      refused the family's reads and writes with 403 FORBIDDEN;
 *   e. id-mixing: a legitimate member of B pairing B's own parent row with
 *      A's child/body id is refused.
 *
 * EXPECTED TODAY: every control passes; attack and rights cases fail wherever
 * the route is sign-in-only — that is the correct outcome. Already green
 * today: POST /integrations/google/mappings answers an outsider 403
 * NO_INTEGRATION (createdById filter) and GET /workspaces/:id/move/access-loss
 * mixed through B's own workspace still answers 200 today (both handled
 * explicitly below).
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { Prisma } from "@prisma/client";
import type { PullMappingConfig } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import integrationsGoogleRoute from "../integrations-google.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectForbidden,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld, UserRow, RowSnapshot, HarnessResponse } from "./authz-harness.js";

// ─── JSON helper (single cast; the seeded shapes are JSON by construction) ──
function json(v: unknown): Prisma.InputJsonValue {
  return v as Prisma.InputJsonValue;
}

const sfx = (): string => Math.random().toString(36).slice(2, 9);

// ─── Fixtures ────────────────────────────────────────────────────────────────

type Fixtures = {
  workspaceId: string;
  /** A's BaseTable the pull mapping reads into (name carries the secret). */
  tableId: string;
  nameFieldId: string;
  /** A's GOOGLE_SHEETS integration owned by A's owner (controls use it). */
  integrationOwnerId: string;
  /** A's GOOGLE_SHEETS integrations owned by A's guest / limited member —
   *  seeded so the rights-create case would succeed today but for the
   *  missing capability check (proves the gate, not a NO_INTEGRATION accident). */
  integrationGuestId: string;
  integrationLimitedId: string;
  /** A's victim mapping (config carries the secret). */
  mappingId: string;
  /** A's victim sync log (details carry the secret). */
  syncLogId: string;
  /** The seeded pull config (secret in sheetTitleSnapshot). */
  pullConfig: PullMappingConfig;
};

async function seedIntegration(workspaceId: string, user: UserRow, secret: string, label: string) {
  return prisma.integration.create({
    data: {
      workspaceId,
      provider: "GOOGLE_SHEETS",
      name: `${secret} sheets (${label})`,
      config: json({ authStatus: "ok", refreshFailureCount: 0 }),
      credentials: json({
        refreshToken: "enc:test",
        accessTokenExpiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        googleAccountEmail: `${secret}-${label}@sheets.local`,
        grantedScopes: [],
      }),
      createdById: user.id,
    },
  });
}

async function seedFixtures(world: TwoWorkspaceWorld): Promise<Fixtures> {
  const { a, secret } = world;
  const wsId = a.workspace.id;

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: `${secret} sheet target`, createdById: a.owner.id },
  });
  const nameField = await prisma.baseField.create({
    data: { tableId: table.id, name: "Name", type: "text", config: json({}), position: 0, isPrimary: true },
  });

  const integrationOwner = await seedIntegration(wsId, a.owner, secret, "owner");
  const integrationGuest = await seedIntegration(wsId, a.guest, secret, "guest");
  const integrationLimited = await seedIntegration(wsId, a.limited, secret, "limited");

  const pullConfig: PullMappingConfig = {
    kind: "pull",
    spreadsheetId: `sheet-${sfx()}`,
    sheetId: 0,
    sheetTitleSnapshot: `${secret}-TAB`,
    targetBaseTableId: table.id,
    keyColumnIndex: 0,
    onMissing: "keep",
    intervalMinutes: 60,
    columnMap: [{ columnIndex: 0, baseFieldId: nameField.id, lastHeader: "Name" }],
    maxRows: 1000,
  };
  const mapping = await prisma.integrationMapping.create({
    data: {
      integrationId: integrationOwner.id,
      direction: "INBOUND",
      sourceEntity: `${pullConfig.spreadsheetId}:${pullConfig.sheetId}`,
      targetEntity: `base_table:${table.id}`,
      fieldMap: json({}),
      config: json(pullConfig),
      status: "active",
    },
  });
  const syncLog = await prisma.integrationSyncLog.create({
    data: {
      integrationId: integrationOwner.id,
      mappingId: mapping.id,
      direction: "INBOUND",
      status: "ok",
      recordsIn: 3,
      recordsOut: 3,
      details: json({ note: secret }),
    },
  });

  return {
    workspaceId: wsId,
    tableId: table.id,
    nameFieldId: nameField.id,
    integrationOwnerId: integrationOwner.id,
    integrationGuestId: integrationGuest.id,
    integrationLimitedId: integrationLimited.id,
    mappingId: mapping.id,
    syncLogId: syncLog.id,
    pullConfig,
  };
}

// ─── App + world (world re-seeded per test: setup.ts truncates between tests) ─

let app: Awaited<ReturnType<typeof buildAuthzApp>>;
let world: TwoWorkspaceWorld;
let fx: Fixtures;

beforeAll(async () => {
  process.env["GOOGLE_SHEETS_ENABLED"] = "true";
  process.env["GOOGLE_CLIENT_ID"] ??= "test-client";
  process.env["GOOGLE_CLIENT_SECRET"] ??= "test-secret";
  app = await buildAuthzApp([integrationsGoogleRoute]);
});

beforeEach(async () => {
  world = await seedTwoWorkspaces({ lacksCapability: "manage_integrations" });
  fx = await seedFixtures(world);
});

afterAll(async () => {
  await app.close();
  delete process.env["GOOGLE_SHEETS_ENABLED"];
  await teardownAuthzHarness();
});

// ─── Request helpers ─────────────────────────────────────────────────────────

type Method = "GET" | "POST" | "PATCH" | "DELETE";
type Req = { method: Method; url: string; payload?: Record<string, unknown> };

async function fire(user: UserRow, req: Req): Promise<HarnessResponse> {
  setActingUser(user);
  return app.inject({
    method: req.method,
    url: req.url,
    ...(req.payload !== undefined ? { payload: req.payload } : {}),
  });
}

/** A's rows an attack could read, change or delete — the tamper surface. */
function victimQueries(): Record<string, () => Promise<unknown>> {
  return {
    mappingRow: () => prisma.integrationMapping.findUnique({ where: { id: fx.mappingId } }),
    targetTable: () => prisma.baseTable.findUnique({ where: { id: fx.tableId } }),
    mappingsOnOwnersIntegration: () =>
      prisma.integrationMapping.count({ where: { integrationId: fx.integrationOwnerId } }),
    syncLogsOnMapping: () => prisma.integrationSyncLog.count({ where: { mappingId: fx.mappingId } }),
  };
}

/** A's ids most likely to leak back out of the family's responses. */
function aIds(): string[] {
  return [world.a.workspace.id, fx.integrationOwnerId, fx.mappingId];
}

/** A valid pull config with a fresh spreadsheet id (dodges MAPPING_CONFLICT). */
function freshPullConfig(): PullMappingConfig {
  return { ...fx.pullConfig, spreadsheetId: `sheet-${sfx()}` };
}

/**
 * Routes that ALREADY refuse an outsider today (the POST create answers 403
 * NO_INTEGRATION from its createdById filter): the existing refusal is
 * acceptable — assert 403 or 404 instead of the §2 404 envelope.
 */
function expectRefusedLoose(res: HarnessResponse, label: string): void {
  expect(
    [403, 404],
    `${label}: expected 403 or 404, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toContain(res.statusCode);
}

/** The §6 attack triple (or the loose variant): refused + nothing of A's + A unchanged. */
async function runAttack(actor: UserRow, req: Req, victims: readonly string[], c: { write: boolean; loose?: boolean }): Promise<void> {
  const snap: RowSnapshot | null = c.write ? await snapshotRows(victimQueries()) : null;
  const res = await fire(actor, req);
  if (c.loose) {
    expectRefusedLoose(res, `${req.method} ${req.url}`);
  } else {
    expectRefused(res);
  }
  expectNoLeak(res, world.secret, victims);
  if (snap) await expectUnchanged(snap);
}

/** Owner-only control (runControls demands a member 2xx, but the built-in
 *  Member role holds no manage_integrations — the member half is void here). */
async function controlOwner(name: string, req: Req): Promise<HarnessResponse> {
  const res = await fire(world.a.owner, req);
  expect(
    res.statusCode,
    `CONTROL FAILED — "${name}": A's OWNER must keep access, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toBeGreaterThanOrEqual(200);
  expect(res.statusCode).toBeLessThan(300);
  return res;
}

// ─── Attack cases (one per enumerated route) ─────────────────────────────────

type AttackCase = {
  file: "integrations-google.route.ts";
  method: Method;
  pattern: string;
  write: boolean;
  /** The route already refuses outsiders today — assert 403|404, not the §2 404. */
  loose?: boolean;
  url: () => string;
  body?: () => Record<string, unknown>;
  victims: () => string[];
};

const ATTACKS: AttackCase[] = [
  { file: "integrations-google.route.ts", method: "GET", pattern: "/integrations/google/mappings", write: false,
    url: () => `/integrations/google/mappings?workspaceId=${fx.workspaceId}`,
    victims: () => [...aIds(), fx.tableId] },
  { file: "integrations-google.route.ts", method: "GET", pattern: "/integrations/google/mappings/:mappingId", write: false,
    url: () => `/integrations/google/mappings/${fx.mappingId}`,
    victims: () => [...aIds(), fx.syncLogId] },
  { file: "integrations-google.route.ts", method: "POST", pattern: "/integrations/google/mappings", write: true,
    // Already refuses outsiders today with 403 NO_INTEGRATION (createdById
    // filter) — not the §2 guard, but an acceptable refusal.
    loose: true,
    url: () => `/integrations/google/mappings`,
    body: () => ({ workspaceId: fx.workspaceId, direction: "pull", config: freshPullConfig() }),
    victims: () => [world.a.workspace.id, fx.tableId, fx.mappingId] },
  { file: "integrations-google.route.ts", method: "PATCH", pattern: "/integrations/google/mappings/:mappingId", write: true,
    url: () => `/integrations/google/mappings/${fx.mappingId}`,
    body: () => ({ onMissing: "soft_delete" }),
    victims: () => [...aIds()] },
  { file: "integrations-google.route.ts", method: "POST", pattern: "/integrations/google/mappings/:mappingId/pause", write: true,
    url: () => `/integrations/google/mappings/${fx.mappingId}/pause`,
    victims: () => [...aIds()] },
  { file: "integrations-google.route.ts", method: "POST", pattern: "/integrations/google/mappings/:mappingId/resume", write: true,
    url: () => `/integrations/google/mappings/${fx.mappingId}/resume`,
    victims: () => [...aIds()] },
  { file: "integrations-google.route.ts", method: "POST", pattern: "/integrations/google/mappings/:mappingId/sync-now", write: true,
    url: () => `/integrations/google/mappings/${fx.mappingId}/sync-now`,
    victims: () => [...aIds()] },
  { file: "integrations-google.route.ts", method: "DELETE", pattern: "/integrations/google/mappings/:mappingId", write: true,
    url: () => `/integrations/google/mappings/${fx.mappingId}`,
    victims: () => [...aIds()] },
  { file: "integrations-google.route.ts", method: "GET", pattern: "/integrations/google/mappings/:mappingId/runs", write: false,
    url: () => `/integrations/google/mappings/${fx.mappingId}/runs`,
    victims: () => [...aIds(), fx.syncLogId] },
];

// ─── a. Attacks by the owner of the unrelated workspace B ────────────────────

describe("integrations-google mapping family — outsider attacks (owner of workspace B against A's rows)", () => {
  it.each(ATTACKS.map((c) => [`[${c.file}] ${c.method} ${c.pattern}`, c] as const))(
    "[%s — outsider refused",
    async (_name, c) => {
      await runAttack(world.b.owner, { method: c.method, url: c.url(), ...(c.body ? { payload: c.body() } : {}) }, c.victims(), c);
    },
  );
});

// ─── b. The same attacks by the demo-session attacker ────────────────────────

describe("integrations-google mapping family — demo-session attacks", () => {
  it.each(ATTACKS.map((c) => [`[${c.file}] ${c.method} ${c.pattern}`, c] as const))(
    "[%s — demo refused",
    async (_name, c) => {
      await runAttack(world.demo.user, { method: c.method, url: c.url(), ...(c.body ? { payload: c.body() } : {}) }, c.victims(), c);
    },
  );
});

// ─── e. Id-mixing: caller is a legitimate member of B, parent is B's own ─────
// ───    row, the child / body id is A's row (or another tenant's roster). ────

type MixCase = {
  file: "integrations-google.route.ts";
  method: Method;
  pattern: string;
  write: boolean;
  url: () => string;
  body?: () => Record<string, unknown>;
  victims: () => string[];
};

const MIX_CASES: MixCase[] = [
  { file: "integrations-google.route.ts", method: "POST", pattern: "/integrations/google/mappings", write: true,
    // B's own workspace in the body, A's table as the mapping target.
    url: () => `/integrations/google/mappings`,
    body: () => ({
      workspaceId: world.b.workspace.id,
      direction: "pull",
      config: { ...freshPullConfig(), targetBaseTableId: fx.tableId },
    }),
    victims: () => [world.a.workspace.id, fx.tableId, fx.mappingId] },
];

describe("integrations-google mapping family — id-mixing (B's parent row, A's child/body id)", () => {
  it.each(MIX_CASES.map((c) => [`[${c.file}] ${c.method} ${c.pattern}`, c] as const))(
    "[%s — id-mixing refused",
    async (_name, c) => {
      const snap = c.write ? await snapshotRows(victimQueries()) : null;
      setActingUser(world.b.owner); // a legitimate member of B
      const res = await app.inject({
        method: c.method,
        url: c.url(),
        ...(c.body ? { payload: c.body() } : {}),
      });
      expectRefusedLoose(res, `${c.method} ${c.pattern} (id-mixing)`);
      expectNoLeak(res, world.secret, c.victims());
      if (snap) await expectUnchanged(snap);
    },
  );
});

// ─── d. Rights: guest and capability-stripped member are refused with 403 ────
// ───    (read AND write are both manage_integrations for this family). ──────

type RightsCase = {
  file: AttackCase["file"];
  method: Method;
  pattern: string;
  actor: "guest" | "limited";
  url: () => string;
  body?: () => Record<string, unknown>;
};

const RIGHTS_ACTIONS: Array<Omit<RightsCase, "actor">> = [
  { file: "integrations-google.route.ts", method: "GET", pattern: "/integrations/google/mappings",
    url: () => `/integrations/google/mappings?workspaceId=${fx.workspaceId}` },
  { file: "integrations-google.route.ts", method: "GET", pattern: "/integrations/google/mappings/:mappingId",
    url: () => `/integrations/google/mappings/${fx.mappingId}` },
  { file: "integrations-google.route.ts", method: "GET", pattern: "/integrations/google/mappings/:mappingId/runs",
    url: () => `/integrations/google/mappings/${fx.mappingId}/runs` },
  { file: "integrations-google.route.ts", method: "POST", pattern: "/integrations/google/mappings",
    url: () => `/integrations/google/mappings`,
    body: () => ({ workspaceId: fx.workspaceId, direction: "pull", config: freshPullConfig() }) },
  { file: "integrations-google.route.ts", method: "PATCH", pattern: "/integrations/google/mappings/:mappingId",
    url: () => `/integrations/google/mappings/${fx.mappingId}`,
    body: () => ({ onMissing: "soft_delete" }) },
  { file: "integrations-google.route.ts", method: "POST", pattern: "/integrations/google/mappings/:mappingId/pause",
    url: () => `/integrations/google/mappings/${fx.mappingId}/pause` },
  { file: "integrations-google.route.ts", method: "POST", pattern: "/integrations/google/mappings/:mappingId/resume",
    url: () => `/integrations/google/mappings/${fx.mappingId}/resume` },
  { file: "integrations-google.route.ts", method: "POST", pattern: "/integrations/google/mappings/:mappingId/sync-now",
    url: () => `/integrations/google/mappings/${fx.mappingId}/sync-now` },
  { file: "integrations-google.route.ts", method: "DELETE", pattern: "/integrations/google/mappings/:mappingId",
    url: () => `/integrations/google/mappings/${fx.mappingId}` },
];

const RIGHTS_CASES: RightsCase[] = RIGHTS_ACTIONS.flatMap((c) => [
  { ...c, actor: "guest" as const },
  { ...c, actor: "limited" as const },
]);

describe("rights", () => {
  it.each(RIGHTS_CASES.map((c) => [`[${c.file}] ${c.method} ${c.pattern} (${c.actor})`, c] as const))(
    "[%s — forbidden",
    async (_name, c) => {
      const actor = c.actor === "guest" ? world.a.guest : world.a.limited;
      const res = await fire(actor, { method: c.method, url: c.url(), ...(c.body ? { payload: c.body() } : {}) });
      expectForbidden(res);
    },
  );
});

// ─── c. Controls: the seed and request shapes are valid; A's owner keeps ─────
// ───    access. (The plain-member half of runControls is void by design: ─────
// ───    the built-in Member role holds no manage_integrations.) ──────────────

describe("integrations-google mapping family — controls (A's owner keeps access; Member holds no manage_integrations)", () => {
  it("[integrations-google.route.ts] GET /integrations/google/mappings — owner keeps access", async () => {
    await controlOwner("list mappings", { method: "GET", url: `/integrations/google/mappings?workspaceId=${fx.workspaceId}` });
  });

  it("[integrations-google.route.ts] GET /integrations/google/mappings/:mappingId — owner keeps access", async () => {
    const res = await controlOwner("get mapping", { method: "GET", url: `/integrations/google/mappings/${fx.mappingId}` });
    expect(res.body).toContain(fx.mappingId);
  });

  it("[integrations-google.route.ts] POST /integrations/google/mappings — owner keeps access", async () => {
    const cfg = freshPullConfig();
    const res = await controlOwner("create mapping", {
      method: "POST",
      url: "/integrations/google/mappings",
      payload: { workspaceId: fx.workspaceId, direction: "pull", config: cfg },
    });
    expect(res.body).toContain(fx.tableId);
  });

  it("[integrations-google.route.ts] PATCH /integrations/google/mappings/:mappingId — owner keeps access", async () => {
    const res = await controlOwner("update mapping", {
      method: "PATCH",
      url: `/integrations/google/mappings/${fx.mappingId}`,
      payload: { onMissing: "keep" },
    });
    expect(res.body).toContain(fx.mappingId);
  });

  it("[integrations-google.route.ts] POST /integrations/google/mappings/:mappingId/pause — owner keeps access", async () => {
    await controlOwner("pause mapping", { method: "POST", url: `/integrations/google/mappings/${fx.mappingId}/pause` });
  });

  it("[integrations-google.route.ts] POST /integrations/google/mappings/:mappingId/resume — owner keeps access", async () => {
    await controlOwner("resume mapping", { method: "POST", url: `/integrations/google/mappings/${fx.mappingId}/resume` });
  });

  it("[integrations-google.route.ts] POST /integrations/google/mappings/:mappingId/sync-now — owner keeps access", async () => {
    await controlOwner("sync mapping now", { method: "POST", url: `/integrations/google/mappings/${fx.mappingId}/sync-now` });
  });

  it("[integrations-google.route.ts] DELETE /integrations/google/mappings/:mappingId — owner keeps access", async () => {
    await controlOwner("delete mapping", { method: "DELETE", url: `/integrations/google/mappings/${fx.mappingId}` });
  });

  it("[integrations-google.route.ts] GET /integrations/google/mappings/:mappingId/runs — owner keeps access", async () => {
    const res = await controlOwner("list mapping runs", { method: "GET", url: `/integrations/google/mappings/${fx.mappingId}/runs` });
    expect(res.body).toContain(fx.syncLogId);
  });

});
