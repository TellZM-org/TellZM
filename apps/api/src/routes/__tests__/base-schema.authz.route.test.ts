/**
 * Cross-workspace access control on the base-schema family (spec 078, T023).
 *
 * Routes under test (every route the four files register, enumerated by hand):
 *   base-tables.route.ts      (7)  GET/POST /workspaces/:workspaceId/base-tables,
 *                                   GET/PATCH/DELETE /base-tables/:tableId,
 *                                   POST /base-tables/:tableId/restore,
 *                                   GET /workspaces/:workspaceId/base-tables/system-fields
 *   base-fields.route.ts      (5)  POST /base-tables/:tableId/fields,
 *                                   POST /base-tables/:tableId/fields/reorder,
 *                                   PATCH/DELETE /base-fields/:fieldId,
 *                                   POST /base-fields/:fieldId/restore
 *   base-table-rules.route.ts (4)  GET/POST /base-tables/:tableId/rules,
 *                                   PATCH/DELETE /base-table-rules/:ruleId
 *   base-views.route.ts       (10) GET/POST /workspaces/:workspaceId/base-views,
 *                                   GET/PATCH/DELETE /base-views/:viewId,
 *                                   POST /base-views/:viewId/{duplicate,publish,unpublish,restore},
 *                                   GET /workspaces/:workspaceId/published-forms
 *                                  (the brief said 8; the file registers 10 — 26 routes total)
 *
 * For every route: an outsider (owner of unrelated workspace B) and a demo-session
 * attacker must be refused with the standard 404 envelope, must receive nothing
 * of A's (secret marker or victim ids in the body), and must leave A's rows
 * unchanged. Controls prove the seed and the request shape are valid: A's owner
 * (and A's plain member where the rights allow) get a 2xx for the same request.
 * Rights (access-control.md §2a, "Data tables, fields, rules, views" row — this
 * family has no capability key, so `limited` is a second plain Member and is not
 * asserted): a guest of A is refused every write with 403; table delete and
 * table restore are workspace admin/owner only, so a plain member is refused
 * those two with 403.
 *
 * The tests are written BEFORE the guards (spec 078 T023): attack and rights
 * cases are expected to FAIL today on the unguarded routes; every control must
 * PASS today or the run is void.
 *
 * NOTE on seeding: `__tests__/setup.ts` truncates the DB in a global
 * `beforeEach`, so the world cannot be seeded once per file — every test seeds
 * its own world (`seedTwoWorkspaces`) plus its own victim rows. This also makes
 * destructive attacks (delete/restore) order-independent.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import baseTablesRoute from "../base-tables.route.js";
import baseFieldsRoute from "../base-fields.route.js";
import baseTableRulesRoute from "../base-table-rules.route.js";
import baseViewsRoute from "../base-views.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectForbidden,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  runControls,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type {
  TwoWorkspaceWorld,
  UserRow,
  HarnessResponse,
  RowSnapshot,
} from "./authz-harness.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

// ─── Victim-row seeding ──────────────────────────────────────────────────────

type VictimRows = {
  tableId: string;
  primaryFieldId: string;
  fieldId: string;
  ruleId: string;
  viewId: string;
  formViewId: string;
  publishedFormViewId: string;
  deletedTableId: string;
  deletedFieldId: string;
  deletedViewId: string;
  systemTableId: string;
  systemFieldId: string;
  /** B's own table — the parent for every id-mixing case. */
  attackerTableId: string;
};

const viewConfig = (): Record<string, unknown> => ({
  filter: { op: "and", children: [] },
  sort: [],
  groupBy: null,
  visibleFieldIds: [],
  typeConfig: { type: "table" },
});

async function seedVictimRows(world: TwoWorkspaceWorld): Promise<VictimRows> {
  const wsId = world.a.workspace.id;
  const ownerId = world.a.owner.id;
  const now = new Date();

  const table = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: `${world.secret} table`, createdById: ownerId },
  });
  const primaryField = await prisma.baseField.create({
    data: {
      tableId: table.id,
      name: "Name",
      type: "text",
      config: { type: "text" } as Prisma.InputJsonValue,
      position: 0,
      isPrimary: true,
    },
  });
  await prisma.baseTable.update({ where: { id: table.id }, data: { primaryFieldId: primaryField.id } });
  const field = await prisma.baseField.create({
    data: {
      tableId: table.id,
      name: `${world.secret} field`,
      type: "text",
      config: { type: "text" } as Prisma.InputJsonValue,
      position: 1,
    },
  });
  const rule = await prisma.baseTableRule.create({
    data: {
      tableId: table.id,
      workspaceId: wsId,
      name: `${world.secret} rule`,
      trigger: "updated",
      conditions: [] as Prisma.InputJsonValue,
      actions: [{ type: "set", fieldId: primaryField.id, value: "rule-marker" }] as Prisma.InputJsonValue,
      createdById: ownerId,
    },
  });
  const view = await prisma.baseView.create({
    data: {
      workspaceId: wsId,
      sourceKind: "custom",
      sourceId: table.id,
      name: `${world.secret} view`,
      type: "table",
      privacy: "workspace",
      createdById: ownerId,
      config: {
        filter: { op: "and", children: [] },
        sort: [{ fieldId: "__createdAt", direction: "desc" }],
        groupBy: null,
        visibleFieldIds: [],
        typeConfig: { type: "table" },
      } as Prisma.InputJsonValue,
    },
  });
  const formView = await prisma.baseView.create({
    data: {
      workspaceId: wsId,
      sourceKind: "custom",
      sourceId: table.id,
      name: `${world.secret} form`,
      type: "form",
      privacy: "workspace",
      createdById: ownerId,
      config: {
        filter: { op: "and", children: [] },
        sort: [],
        groupBy: null,
        visibleFieldIds: [primaryField.id],
        typeConfig: { type: "form", visibleFieldIds: [primaryField.id], requiresAuth: true },
      } as Prisma.InputJsonValue,
    },
  });
  const publishedForm = await prisma.baseView.create({
    data: {
      workspaceId: wsId,
      sourceKind: "custom",
      sourceId: table.id,
      name: `${world.secret} published form`,
      type: "form",
      privacy: "workspace",
      createdById: ownerId,
      config: {
        filter: { op: "and", children: [] },
        sort: [],
        groupBy: null,
        visibleFieldIds: [primaryField.id],
        typeConfig: {
          type: "form",
          visibleFieldIds: [primaryField.id],
          requiresAuth: false,
          token: `tok-${world.secret}`,
          publishAcknowledgedAt: now.toISOString(),
        },
      } as Prisma.InputJsonValue,
    },
  });
  const deletedTable = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: `${world.secret} deleted table`, createdById: ownerId, deletedAt: now },
  });
  const deletedField = await prisma.baseField.create({
    data: {
      tableId: table.id,
      name: `${world.secret} deleted field`,
      type: "text",
      config: { type: "text" } as Prisma.InputJsonValue,
      position: 2,
      deletedAt: now,
    },
  });
  const deletedView = await prisma.baseView.create({
    data: {
      workspaceId: wsId,
      sourceKind: "custom",
      sourceId: table.id,
      name: `${world.secret} deleted view`,
      type: "table",
      privacy: "workspace",
      createdById: ownerId,
      deletedAt: now,
      config: viewConfig() as Prisma.InputJsonValue,
    },
  });
  // The system table the system-fields route reads, with a marked relation field.
  const systemTable = await prisma.baseTable.create({
    data: { workspaceId: wsId, name: "__system_tasks", createdById: ownerId },
  });
  const systemField = await prisma.baseField.create({
    data: {
      tableId: systemTable.id,
      name: `${world.secret} tasks-link`,
      type: "relation",
      config: { type: "relation", targetTableId: table.id, cardinality: "multi" } as Prisma.InputJsonValue,
      position: 0,
      isPrimary: true,
    },
  });
  const attackerTable = await prisma.baseTable.create({
    data: { workspaceId: world.b.workspace.id, name: "B own table", createdById: world.b.owner.id },
  });

  return {
    tableId: table.id,
    primaryFieldId: primaryField.id,
    fieldId: field.id,
    ruleId: rule.id,
    viewId: view.id,
    formViewId: formView.id,
    publishedFormViewId: publishedForm.id,
    deletedTableId: deletedTable.id,
    deletedFieldId: deletedField.id,
    deletedViewId: deletedView.id,
    systemTableId: systemTable.id,
    systemFieldId: systemField.id,
    attackerTableId: attackerTable.id,
  };
}

type CaseCtx = { world: TwoWorkspaceWorld; rows: VictimRows };

async function seedCase(): Promise<CaseCtx> {
  const world = await seedTwoWorkspaces();
  const rows = await seedVictimRows(world);
  return { world, rows };
}

// ─── Route cases ─────────────────────────────────────────────────────────────

type CaseDef = {
  file: string;
  method: "GET" | "POST" | "PATCH" | "DELETE";
  pattern: string;
  /** read = nothing it can mutate (no snapshot); write = snapshot + expectUnchanged. */
  kind: "read" | "write";
  /**
   * "member"  → runControls (owner + plain member must both get 2xx).
   * "owner"   → owner-only control: the rights table reserves these routes for
   *             admin/owner (table delete/restore) or the service restricts them
   *             to the creator (view delete/restore), so a member 2xx would be
   *             wrong; the member side is asserted as a 403 rights case instead.
   * "custom"  → the route consumes its target row (field delete/restore), so the
   *             control fires fresh rows per actor — asserted explicitly below.
   */
  control: "member" | "owner" | "custom";
  url: (r: VictimRows, w: TwoWorkspaceWorld) => string;
  payload?: (r: VictimRows, w: TwoWorkspaceWorld, nonce: string) => Record<string, unknown>;
  snapshot?: (r: VictimRows, w: TwoWorkspaceWorld) => Record<string, () => Promise<unknown>>;
  victims: (r: VictimRows, w: TwoWorkspaceWorld) => string[];
};

const TABLES = "base-tables.route.ts";
const FIELDS = "base-fields.route.ts";
const RULES = "base-table-rules.route.ts";
const VIEWS = "base-views.route.ts";

const CASES: CaseDef[] = [
  // ── base-tables.route.ts (7) ──────────────────────────────────────────────
  {
    file: TABLES,
    method: "GET",
    pattern: "/workspaces/:workspaceId/base-tables",
    kind: "read",
    control: "member",
    url: (r, w) => `/workspaces/${w.a.workspace.id}/base-tables`,
    victims: (r, w) => [w.a.workspace.id, r.tableId, r.primaryFieldId, r.fieldId],
  },
  {
    file: TABLES,
    method: "GET",
    pattern: "/base-tables/:tableId",
    kind: "read",
    control: "member",
    url: (r) => `/base-tables/${r.tableId}`,
    victims: (r) => [r.tableId, r.primaryFieldId, r.fieldId],
  },
  {
    file: TABLES,
    method: "POST",
    pattern: "/workspaces/:workspaceId/base-tables",
    kind: "write",
    control: "member",
    url: (_r, w) => `/workspaces/${w.a.workspace.id}/base-tables`,
    payload: (_r, _w, nonce) => ({ name: `planted table ${nonce}` }),
    snapshot: (_r, w) => ({
      tableCount: () => prisma.baseTable.count({ where: { workspaceId: w.a.workspace.id } }),
    }),
    victims: (_r, w) => [w.a.workspace.id],
  },
  {
    file: TABLES,
    method: "PATCH",
    pattern: "/base-tables/:tableId",
    kind: "write",
    control: "member",
    url: (r) => `/base-tables/${r.tableId}`,
    payload: () => ({ name: "defaced" }),
    snapshot: (r) => ({
      table: () => prisma.baseTable.findUniqueOrThrow({ where: { id: r.tableId } }),
    }),
    victims: (r) => [r.tableId, r.primaryFieldId, r.fieldId],
  },
  {
    file: TABLES,
    method: "DELETE",
    pattern: "/base-tables/:tableId",
    kind: "write",
    control: "owner", // rights: table delete is workspace admin/owner only
    url: (r) => `/base-tables/${r.tableId}`,
    snapshot: (r) => ({
      table: () => prisma.baseTable.findUniqueOrThrow({ where: { id: r.tableId } }),
    }),
    victims: (r) => [r.tableId],
  },
  {
    file: TABLES,
    method: "POST",
    pattern: "/base-tables/:tableId/restore",
    kind: "write",
    control: "owner", // rights: table restore is workspace admin/owner only
    url: (r) => `/base-tables/${r.deletedTableId}/restore`,
    snapshot: (r) => ({
      deletedTable: () => prisma.baseTable.findUniqueOrThrow({ where: { id: r.deletedTableId } }),
    }),
    victims: (r) => [r.deletedTableId],
  },
  {
    file: TABLES,
    method: "GET",
    pattern: "/workspaces/:workspaceId/base-tables/system-fields",
    kind: "read",
    control: "member",
    // entityType is singular here: the route builds `__system_${entityType}s`.
    url: (_r, w) => `/workspaces/${w.a.workspace.id}/base-tables/system-fields?entityType=task`,
    victims: (r, w) => [w.a.workspace.id, r.systemTableId, r.systemFieldId],
  },

  // ── base-fields.route.ts (5) ──────────────────────────────────────────────
  {
    file: FIELDS,
    method: "POST",
    pattern: "/base-tables/:tableId/fields",
    kind: "write",
    control: "member",
    url: (r) => `/base-tables/${r.tableId}/fields`,
    payload: (_r, _w, nonce) => ({ name: `planted field ${nonce}`, type: "text", config: { type: "text" } }),
    snapshot: (r) => ({
      fieldCount: () => prisma.baseField.count({ where: { tableId: r.tableId, deletedAt: null } }),
    }),
    victims: (r) => [r.tableId, r.primaryFieldId, r.fieldId],
  },
  {
    file: FIELDS,
    method: "PATCH",
    pattern: "/base-fields/:fieldId",
    kind: "write",
    control: "member",
    url: (r) => `/base-fields/${r.fieldId}`,
    payload: () => ({ name: "defaced field" }),
    snapshot: (r) => ({
      field: () => prisma.baseField.findUniqueOrThrow({ where: { id: r.fieldId } }),
    }),
    victims: (r) => [r.fieldId, r.tableId],
  },
  {
    file: FIELDS,
    method: "POST",
    pattern: "/base-tables/:tableId/fields/reorder",
    kind: "write",
    control: "member",
    url: (r) => `/base-tables/${r.tableId}/fields/reorder`,
    payload: (r) => ({ fieldIds: [r.fieldId, r.primaryFieldId] }),
    snapshot: (r) => ({
      primaryField: () => prisma.baseField.findUniqueOrThrow({ where: { id: r.primaryFieldId } }),
      secondField: () => prisma.baseField.findUniqueOrThrow({ where: { id: r.fieldId } }),
    }),
    victims: (r) => [r.tableId, r.primaryFieldId, r.fieldId],
  },
  {
    file: FIELDS,
    method: "DELETE",
    pattern: "/base-fields/:fieldId",
    kind: "write",
    control: "custom", // delete consumes the row — explicit control test below
    url: (r) => `/base-fields/${r.fieldId}`,
    snapshot: (r) => ({
      field: () => prisma.baseField.findUniqueOrThrow({ where: { id: r.fieldId } }),
    }),
    victims: (r) => [r.fieldId, r.tableId],
  },
  {
    file: FIELDS,
    method: "POST",
    pattern: "/base-fields/:fieldId/restore",
    kind: "write",
    control: "custom", // restore un-deletes the row — explicit control test below
    url: (r) => `/base-fields/${r.deletedFieldId}/restore`,
    snapshot: (r) => ({
      deletedField: () => prisma.baseField.findUniqueOrThrow({ where: { id: r.deletedFieldId } }),
    }),
    victims: (r) => [r.deletedFieldId, r.tableId],
  },

  // ── base-table-rules.route.ts (4) ─────────────────────────────────────────
  {
    file: RULES,
    method: "GET",
    pattern: "/base-tables/:tableId/rules",
    kind: "read",
    control: "member",
    url: (r) => `/base-tables/${r.tableId}/rules`,
    victims: (r) => [r.tableId, r.ruleId],
  },
  {
    file: RULES,
    method: "POST",
    pattern: "/base-tables/:tableId/rules",
    kind: "write",
    control: "member",
    url: (r) => `/base-tables/${r.tableId}/rules`,
    payload: (r, _w, nonce) => ({
      name: `planted rule ${nonce}`,
      trigger: "updated",
      conditions: [],
      actions: [{ type: "set", fieldId: r.primaryFieldId, value: "planted" }],
    }),
    snapshot: (r) => ({
      ruleCount: () => prisma.baseTableRule.count({ where: { tableId: r.tableId, deletedAt: null } }),
    }),
    victims: (r) => [r.tableId, r.primaryFieldId],
  },
  {
    file: RULES,
    method: "PATCH",
    pattern: "/base-table-rules/:ruleId",
    kind: "write",
    control: "member",
    url: (r) => `/base-table-rules/${r.ruleId}`,
    payload: () => ({ name: "defaced rule" }),
    snapshot: (r) => ({
      rule: () => prisma.baseTableRule.findUniqueOrThrow({ where: { id: r.ruleId } }),
    }),
    victims: (r) => [r.ruleId, r.tableId],
  },
  {
    file: RULES,
    method: "DELETE",
    pattern: "/base-table-rules/:ruleId",
    kind: "write",
    control: "member",
    url: (r) => `/base-table-rules/${r.ruleId}`,
    snapshot: (r) => ({
      rule: () => prisma.baseTableRule.findUniqueOrThrow({ where: { id: r.ruleId } }),
    }),
    victims: (r) => [r.ruleId, r.tableId],
  },

  // ── base-views.route.ts (10) ──────────────────────────────────────────────
  {
    file: VIEWS,
    method: "GET",
    pattern: "/workspaces/:workspaceId/base-views",
    kind: "read",
    control: "member",
    url: (_r, w) => `/workspaces/${w.a.workspace.id}/base-views`,
    victims: (r, w) => [w.a.workspace.id, r.viewId, r.formViewId, r.publishedFormViewId],
  },
  {
    file: VIEWS,
    method: "GET",
    pattern: "/base-views/:viewId",
    kind: "read",
    control: "member",
    url: (r) => `/base-views/${r.viewId}`,
    victims: (r) => [r.viewId],
  },
  {
    file: VIEWS,
    method: "POST",
    pattern: "/workspaces/:workspaceId/base-views",
    kind: "write",
    control: "member",
    url: (_r, w) => `/workspaces/${w.a.workspace.id}/base-views`,
    payload: (r, _w, nonce) => ({
      source: { kind: "custom", id: r.tableId },
      name: `planted view ${nonce}`,
      type: "table",
      config: viewConfig(),
    }),
    snapshot: (_r, w) => ({
      viewCount: () => prisma.baseView.count({ where: { workspaceId: w.a.workspace.id } }),
    }),
    victims: (r, w) => [w.a.workspace.id, r.tableId],
  },
  {
    file: VIEWS,
    method: "PATCH",
    pattern: "/base-views/:viewId",
    kind: "write",
    control: "member",
    url: (r) => `/base-views/${r.viewId}`,
    payload: () => ({ name: "defaced view" }),
    snapshot: (r) => ({
      view: () => prisma.baseView.findUniqueOrThrow({ where: { id: r.viewId } }),
    }),
    victims: (r) => [r.viewId],
  },
  {
    file: VIEWS,
    method: "POST",
    pattern: "/base-views/:viewId/duplicate",
    kind: "write",
    control: "member",
    url: (r) => `/base-views/${r.viewId}/duplicate`,
    snapshot: (_r, w) => ({
      viewCount: () => prisma.baseView.count({ where: { workspaceId: w.a.workspace.id } }),
    }),
    victims: (r) => [r.viewId],
  },
  {
    file: VIEWS,
    method: "DELETE",
    pattern: "/base-views/:viewId",
    kind: "write",
    control: "owner", // service restricts view delete to creator or workspace admin
    url: (r) => `/base-views/${r.viewId}`,
    snapshot: (r) => ({
      view: () => prisma.baseView.findUniqueOrThrow({ where: { id: r.viewId } }),
    }),
    victims: (r) => [r.viewId],
  },
  {
    file: VIEWS,
    method: "POST",
    pattern: "/base-views/:viewId/publish",
    kind: "write",
    control: "member",
    url: (r) => `/base-views/${r.formViewId}/publish`,
    payload: () => ({ acknowledged: true }),
    snapshot: (r) => ({
      formView: () => prisma.baseView.findUniqueOrThrow({ where: { id: r.formViewId } }),
    }),
    victims: (r) => [r.formViewId],
  },
  {
    file: VIEWS,
    method: "POST",
    pattern: "/base-views/:viewId/unpublish",
    kind: "write",
    control: "member",
    url: (r) => `/base-views/${r.publishedFormViewId}/unpublish`,
    snapshot: (r) => ({
      publishedForm: () => prisma.baseView.findUniqueOrThrow({ where: { id: r.publishedFormViewId } }),
    }),
    victims: (r) => [r.publishedFormViewId],
  },
  {
    file: VIEWS,
    method: "GET",
    pattern: "/workspaces/:workspaceId/published-forms",
    kind: "read",
    control: "member",
    url: (_r, w) => `/workspaces/${w.a.workspace.id}/published-forms`,
    victims: (_r, w) => [w.a.workspace.id],
  },
  {
    file: VIEWS,
    method: "POST",
    pattern: "/base-views/:viewId/restore",
    kind: "write",
    control: "owner", // service restricts view restore to the creator
    url: (r) => `/base-views/${r.deletedViewId}/restore`,
    snapshot: (r) => ({
      deletedView: () => prisma.baseView.findUniqueOrThrow({ where: { id: r.deletedViewId } }),
    }),
    victims: (r) => [r.deletedViewId],
  },
];

const titleOf = (c: CaseDef): string => `[${c.file}] ${c.method} ${c.pattern}`;

const WRITE_CASES = CASES.filter((c) => c.kind === "write");
const READ_CASES = CASES.filter((c) => c.kind === "read");

// ─── App + shared runners ────────────────────────────────────────────────────

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([baseTablesRoute, baseFieldsRoute, baseTableRulesRoute, baseViewsRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

async function fireCase(c: CaseDef, ctx: CaseCtx): Promise<HarnessResponse> {
  const payload = c.payload ? c.payload(ctx.rows, ctx.world, sfx()) : undefined;
  return app.inject({
    method: c.method,
    url: c.url(ctx.rows, ctx.world),
    ...(payload !== undefined ? { payload } : {}),
  });
}

async function runAttack(c: CaseDef, attacker: UserRow, ctx: CaseCtx): Promise<void> {
  setActingUser(attacker);
  let snap: RowSnapshot | null = null;
  if (c.kind === "write" && c.snapshot) {
    snap = await snapshotRows(c.snapshot(ctx.rows, ctx.world));
  }
  const res = await fireCase(c, ctx);
  expectRefused(res);
  expectNoLeak(res, ctx.world.secret, c.victims(ctx.rows, ctx.world));
  if (snap) await expectUnchanged(snap);
}

/**
 * Owner-only control, for the routes whose rights sit above the plain member
 * (table delete/restore: admin/owner; view delete/restore: creator/admin in the
 * current service). runControls would demand a member 2xx that the rights table
 * itself forbids, so these routes assert the owner side only.
 */
async function runOwnerControl(
  name: string,
  world: TwoWorkspaceWorld,
  fire: (actor: UserRow) => Promise<HarnessResponse>,
): Promise<HarnessResponse> {
  setActingUser(world.a.owner);
  const res = await fire(world.a.owner);
  expect(
    res.statusCode,
    `CONTROL FAILED — "${name}": A's OWNER must keep access, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toBeGreaterThanOrEqual(200);
  expect(res.statusCode, `CONTROL FAILED — "${name}": A's OWNER must keep access`).toBeLessThan(300);
  return res;
}

/**
 * Refusal without a fixed shape, used only by the id-mixing cases: there the
 * URL parent legitimately belongs to the caller's own workspace, so the
 * workspace guard will pass them through and the durable defence is the
 * service's own parent-child validation (400/404 as the service sees fit).
 */
function expectRefusal(res: HarnessResponse): void {
  expect(
    res.statusCode,
    `expected a 4xx refusal, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toBeGreaterThanOrEqual(400);
  expect(res.statusCode, `expected a 4xx refusal, got ${res.statusCode}`).toBeLessThan(500);
}

// ─── a. Outsider attacks ─────────────────────────────────────────────────────

describe("base-schema family — an outsider (owner of workspace B) is refused on every route", () => {
  it.each(CASES.map((c) => [titleOf(c), c] as const))(
    "%s — outsider refused",
    async (_title, c) => {
      const ctx = await seedCase();
      await runAttack(c, ctx.world.b.owner, ctx);
    },
  );
});

// ─── b. Demo-session attacks ─────────────────────────────────────────────────

describe("base-schema family — a demo-session attacker is refused on every route", () => {
  it.each(CASES.map((c) => [titleOf(c), c] as const))(
    "%s — demo refused",
    async (_title, c) => {
      const ctx = await seedCase();
      await runAttack(c, ctx.world.demo.user, ctx);
    },
  );
});

// ─── c. Controls (must pass TODAY — a failing control voids the run) ────────

describe("base-schema family — controls keep legitimate access", () => {
  it.each(
    CASES.filter((c) => c.control !== "custom").map((c) => [titleOf(c), c] as const),
  )("%s — controls", async (_title, c) => {
    const ctx = await seedCase();
    const fire = (actor: UserRow) => {
      setActingUser(actor);
      return fireCase(c, ctx);
    };
    if (c.control === "owner") {
      await runOwnerControl(`${titleOf(c)} (owner)`, ctx.world, fire);
      return;
    }
    const { owner } = await runControls(`${titleOf(c)} (owner+member)`, ctx.world, fire);
    if (c.kind === "read") {
      // The control really returns A's data — the leak material the attacks check for is real.
      expect(owner.body, `owner control for ${titleOf(c)} should return A's seeded data`).toContain(
        ctx.world.secret,
      );
    }
  });
});

// ─── Controls for the consumptive routes: fresh row per fire ────────────────
// Field delete and field restore consume their target row (the field leaves the
// live set, or re-enters it), so owner and member must each fire their own row
// to prove both keep the right.

async function seedExtraLiveField(ctx: CaseCtx, nonce: string): Promise<string> {
  const field = await prisma.baseField.create({
    data: {
      tableId: ctx.rows.tableId,
      name: `ctrl field ${nonce}`,
      type: "text",
      config: { type: "text" } as Prisma.InputJsonValue,
      position: 3,
    },
  });
  return field.id;
}

async function seedExtraDeletedField(ctx: CaseCtx, nonce: string): Promise<string> {
  const field = await prisma.baseField.create({
    data: {
      tableId: ctx.rows.tableId,
      name: `ctrl gone field ${nonce}`,
      type: "text",
      config: { type: "text" } as Prisma.InputJsonValue,
      position: 4,
      deletedAt: new Date(),
    },
  });
  return field.id;
}

describe("base-schema family — controls for the consumptive field routes", () => {
  it(`[${FIELDS}] DELETE /base-fields/:fieldId — controls`, async () => {
    const ctx = await seedCase();
    const ownerFieldId = await seedExtraLiveField(ctx, sfx());
    setActingUser(ctx.world.a.owner);
    const ownerRes = await app.inject({ method: "DELETE", url: `/base-fields/${ownerFieldId}` });
    expect(
      ownerRes.statusCode,
      `CONTROL FAILED — field delete: A's OWNER must keep access, got ${ownerRes.statusCode} ${ownerRes.body.slice(0, 200)}`,
    ).toBe(204);

    const memberFieldId = await seedExtraLiveField(ctx, sfx());
    setActingUser(ctx.world.a.member);
    const memberRes = await app.inject({ method: "DELETE", url: `/base-fields/${memberFieldId}` });
    expect(
      memberRes.statusCode,
      `CONTROL FAILED — field delete: A's plain MEMBER must keep access, got ${memberRes.statusCode} ${memberRes.body.slice(0, 200)}`,
    ).toBe(204);
  });

  it(`[${FIELDS}] POST /base-fields/:fieldId/restore — controls`, async () => {
    const ctx = await seedCase();
    const ownerFieldId = await seedExtraDeletedField(ctx, sfx());
    setActingUser(ctx.world.a.owner);
    const ownerRes = await app.inject({ method: "POST", url: `/base-fields/${ownerFieldId}/restore` });
    expect(
      ownerRes.statusCode,
      `CONTROL FAILED — field restore: A's OWNER must keep access, got ${ownerRes.statusCode} ${ownerRes.body.slice(0, 200)}`,
    ).toBeLessThan(300);
    expect(ownerRes.statusCode).toBeGreaterThanOrEqual(200);

    const memberFieldId = await seedExtraDeletedField(ctx, sfx());
    setActingUser(ctx.world.a.member);
    const memberRes = await app.inject({ method: "POST", url: `/base-fields/${memberFieldId}/restore` });
    expect(
      memberRes.statusCode,
      `CONTROL FAILED — field restore: A's plain MEMBER must keep access, got ${memberRes.statusCode} ${memberRes.body.slice(0, 200)}`,
    ).toBeLessThan(300);
    expect(memberRes.statusCode).toBeGreaterThanOrEqual(200);
  });
});

// ─── e. Id-mixing: B's parent in the URL, A's child in the URL/body ─────────

describe("base-schema family — id-mixing (caller is B's member, parent is B's row, child is A's row)", () => {
  it(`[${TABLES}] PATCH /base-tables/:tableId — id-mixing refused (A's field id as primaryFieldId on B's table)`, async () => {
    const ctx = await seedCase();
    setActingUser(ctx.world.b.owner);
    const snap = await snapshotRows({
      primaryField: () =>
        prisma.baseField.findUniqueOrThrow({ where: { id: ctx.rows.primaryFieldId } }),
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/base-tables/${ctx.rows.attackerTableId}`,
      payload: { primaryFieldId: ctx.rows.primaryFieldId },
    });
    expectRefusal(res);
    expectNoLeak(res, ctx.world.secret, [ctx.rows.primaryFieldId, ctx.rows.fieldId]);
    await expectUnchanged(snap);
  });

  it(`[${FIELDS}] POST /base-tables/:tableId/fields — id-mixing refused (relation targeting A's table from B's table)`, async () => {
    const ctx = await seedCase();
    setActingUser(ctx.world.b.owner);
    const snap = await snapshotRows({
      fieldCount: () =>
        prisma.baseField.count({ where: { tableId: ctx.rows.tableId, deletedAt: null } }),
    });
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${ctx.rows.attackerTableId}/fields`,
      payload: {
        name: `mixin field ${sfx()}`,
        type: "relation",
        config: { type: "relation", targetTableId: ctx.rows.tableId, cardinality: "multi" },
      },
    });
    expectRefusal(res);
    expectNoLeak(res, ctx.world.secret, [ctx.rows.tableId]);
    await expectUnchanged(snap);
  });

  it(`[${FIELDS}] POST /base-tables/:tableId/fields/reorder — id-mixing refused (A's field ids against B's table)`, async () => {
    const ctx = await seedCase();
    setActingUser(ctx.world.b.owner);
    const snap = await snapshotRows({
      primaryField: () =>
        prisma.baseField.findUniqueOrThrow({ where: { id: ctx.rows.primaryFieldId } }),
      secondField: () => prisma.baseField.findUniqueOrThrow({ where: { id: ctx.rows.fieldId } }),
    });
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${ctx.rows.attackerTableId}/fields/reorder`,
      payload: { fieldIds: [ctx.rows.primaryFieldId, ctx.rows.fieldId] },
    });
    expectRefusal(res);
    expectNoLeak(res, ctx.world.secret, [ctx.rows.primaryFieldId, ctx.rows.fieldId]);
    await expectUnchanged(snap);
  });

  it(`[${RULES}] POST /base-tables/:tableId/rules — id-mixing refused (rule on B's table acting on A's field id)`, async () => {
    const ctx = await seedCase();
    setActingUser(ctx.world.b.owner);
    const snap = await snapshotRows({
      ruleCount: () =>
        prisma.baseTableRule.count({ where: { tableId: ctx.rows.tableId, deletedAt: null } }),
      rule: () => prisma.baseTableRule.findUniqueOrThrow({ where: { id: ctx.rows.ruleId } }),
    });
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${ctx.rows.attackerTableId}/rules`,
      payload: {
        name: `mixin rule ${sfx()}`,
        trigger: "updated",
        conditions: [],
        actions: [{ type: "set", fieldId: ctx.rows.primaryFieldId, value: "planted" }],
      },
    });
    expectRefusal(res);
    expectNoLeak(res, ctx.world.secret, [ctx.rows.primaryFieldId, ctx.rows.tableId]);
    await expectUnchanged(snap);
  });

  it(`[${VIEWS}] POST /workspaces/:workspaceId/base-views — id-mixing refused (view in B's workspace sourced from A's table)`, async () => {
    const ctx = await seedCase();
    setActingUser(ctx.world.b.owner);
    const snap = await snapshotRows({
      viewCount: () =>
        prisma.baseView.count({ where: { workspaceId: ctx.world.a.workspace.id } }),
    });
    const res = await app.inject({
      method: "POST",
      url: `/workspaces/${ctx.world.b.workspace.id}/base-views`,
      payload: {
        source: { kind: "custom", id: ctx.rows.tableId },
        name: `mixin view ${sfx()}`,
        type: "table",
        config: viewConfig(),
      },
    });
    expectRefusal(res);
    expectNoLeak(res, ctx.world.secret, [ctx.rows.tableId]);
    await expectUnchanged(snap);
  });
});

// ─── d. Rights (access-control.md §2a — no capability key in this family) ───

describe("rights", () => {
  it.each(WRITE_CASES.map((c) => [titleOf(c), c] as const))(
    "%s — guest refused",
    async (_title, c) => {
      const ctx = await seedCase();
      setActingUser(ctx.world.a.guest);
      const snap = c.snapshot ? await snapshotRows(c.snapshot(ctx.rows, ctx.world)) : null;
      const res = await fireCase(c, ctx);
      // Tables are closed to guests (table-access.ts), so one in the address answers like a missing one.
      if (c.pattern.startsWith("/workspaces/")) expectForbidden(res);
      else expectRefused(res);
      if (snap) await expectUnchanged(snap);
      expectNoLeak(res, ctx.world.secret, c.victims(ctx.rows, ctx.world));
    },
  );

  it(`[${TABLES}] DELETE /base-tables/:tableId — plain member refused (403, admin/owner only)`, async () => {
    const ctx = await seedCase();
    setActingUser(ctx.world.a.member);
    const res = await app.inject({ method: "DELETE", url: `/base-tables/${ctx.rows.tableId}` });
    expectForbidden(res);
    expect(
      (await prisma.baseTable.findUniqueOrThrow({ where: { id: ctx.rows.tableId } })).deletedAt,
    ).toBeNull();
  });

  it(`[${TABLES}] POST /base-tables/:tableId/restore — plain member refused (403, admin/owner only)`, async () => {
    const ctx = await seedCase();
    setActingUser(ctx.world.a.member);
    const res = await app.inject({
      method: "POST",
      url: `/base-tables/${ctx.rows.deletedTableId}/restore`,
    });
    expectForbidden(res);
    expect(
      (await prisma.baseTable.findUniqueOrThrow({ where: { id: ctx.rows.deletedTableId } })).deletedAt,
    ).not.toBeNull();
  });

  it.each(READ_CASES.filter((c) => !c.pattern.startsWith("/workspaces/")).map((c) => [titleOf(c), c] as const))(
    "%s — closed to a guest",
    async (_title, c) => {
      const ctx = await seedCase();
      setActingUser(ctx.world.a.guest);
      const res = await fireCase(c, ctx);
      expectRefused(res);
      expectNoLeak(res, ctx.world.secret, c.victims(ctx.rows, ctx.world));
    },
  );

  it.each(READ_CASES.filter((c) => c.pattern.startsWith("/workspaces/")).map((c) => [titleOf(c), c] as const))(
    "%s — answers a guest, the lists without closed tables",
    async (_title, c) => {
      const ctx = await seedCase();
      setActingUser(ctx.world.a.guest);
      const res = await fireCase(c, ctx);
      expect(res.statusCode, `guest read for ${titleOf(c)} must stay 2xx`).toBeGreaterThanOrEqual(200);
      expect(res.statusCode).toBeLessThan(300);
      for (const id of [ctx.rows.tableId, ctx.rows.viewId]) expect(res.body).not.toContain(id);
    },
  );
});
