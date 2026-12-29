/**
 * Review round R2 (spec 078 T076) — ids that arrive in the request BODY or
 * QUERY are invisible to the route-level workspaceGuard, so the service must
 * tenancy-check them. Four findings, each traced by the reviewer and proven
 * here with a two-workspace attack (A = victim, B = attacker):
 *
 *   F1  option sources — create/update accept another workspace's table (and
 *       display/value columns); resolve then reads that table's records.
 *   F2  form processes —
 *       a. template create/update accept a foreign masterTableId / formId
 *          (and the nameTemplate validation message echoes the foreign
 *          form's slug + field keys); a pre-fix template TRIGGERS a record
 *          into the foreign table.
 *       b. stage submit accepts a foreign submissionId and foreign record ids
 *          in relation values; the flatten service (?format=table) loads both
 *          by id alone and renders the foreign values.
 *   F3  form automations — send_notification / create_task push into any
 *       user id named in the config (or arriving via a submission value)
 *       without a membership check.
 *   F4  instance comments — parentCommentId is accepted without checking it
 *       is a comment on the SAME instance.
 *
 * Every attack has a control beside it: the same request with an id from the
 * caller's OWN workspace still succeeds.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Prisma } from "@prisma/client";
import type { FormProcessNodeDef, FormProcessEdgeDef, NodeState, CompletedNodeEntry } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import formsRoute from "../forms.route.js";
import formProcessRoutes from "../form-process.route.js";
import optionSourcesRoute from "../option-sources.route.js";
import { executeFormAutomations } from "../../services/form-automation.service.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld, RowSnapshot, HarnessResponse } from "./authz-harness.js";

// ─── JSON helper (single cast; the seeded shapes are JSON by construction) ──
function json(v: unknown): Prisma.InputJsonValue {
  return v as Prisma.InputJsonValue;
}

const sfx = (): string => Math.random().toString(36).slice(2, 9);

// ─── Graph constants (form-process seeds) ───────────────────────────────────
const TRIGGER = "trigger";
const STAGE = "stage";
const TERMINAL = "terminal";

type NodeDef = FormProcessNodeDef;
type EdgeDef = FormProcessEdgeDef;

function nodeDef(ref: string, formId: string, label: string, userId: string, extra: Partial<NodeDef> = {}): NodeDef {
  return { ref, formId, label, ownerResolver: { type: "user", userId }, ...extra };
}
function stateTrigger(submitterId: string): NodeState {
  return {
    ref: TRIGGER, status: "completed", assigneeId: null, currentRevision: 1,
    submissions: [{ submissionId: "trigger", revisionNumber: 1, submitterId, completedAt: new Date().toISOString() }],
  };
}
function stateActive(ref: string, assigneeId: string | null): NodeState {
  return { ref, status: "active", assigneeId, currentRevision: 0, submissions: [] };
}
function stateCompletedWith(ref: string, submissionId: string, submitterId: string): NodeState {
  return {
    ref, status: "completed", assigneeId: submitterId, currentRevision: 1,
    submissions: [{ submissionId, revisionNumber: 1, submitterId, completedAt: new Date().toISOString() }],
  };
}
function statePending(ref: string): NodeState {
  return { ref, status: "pending", assigneeId: null, currentRevision: 0, submissions: [] };
}
function completedTrigger(submitterId: string): CompletedNodeEntry {
  return { nodeRef: TRIGGER, submissionId: "trigger", submitterId, completedAt: new Date().toISOString(), revisionNumber: 1 };
}
function completedEntry(ref: string, submissionId: string, submitterId: string): CompletedNodeEntry {
  return { nodeRef: ref, submissionId, submitterId, completedAt: new Date().toISOString(), revisionNumber: 1 };
}

// ─── Poll helper (form automations run fire-and-forget after submit) ────────
async function untilDead(fn: () => Promise<boolean>, ms = 8000): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (await fn()) return true;
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
}

// ─── Seeding ─────────────────────────────────────────────────────────────────

type Case = Awaited<ReturnType<typeof seedCase>>;

/**
 * A (victim) and B (attacker), each with a base table + fields + records, and
 * B with the form-process / form-automation surface its attacks run through.
 * A's rows carry `world.secret` (and unique slug/key markers) so any leak is
 * detectable. setup.ts truncates the DB before EVERY test — this runs per test.
 */
async function seedCase() {
  const world = await seedTwoWorkspaces();
  const s = sfx();
  const secret = world.secret;

  // ── A side (victim) ──
  const aTable = await prisma.baseTable.create({
    data: { workspaceId: world.a.workspace.id, name: `${secret} victim table`, createdById: world.a.owner.id },
  });
  const aDisplay = await prisma.baseField.create({
    data: { tableId: aTable.id, name: "Display", type: "text", config: json({}), position: 0, isPrimary: true },
  });
  const aValue = await prisma.baseField.create({
    data: { tableId: aTable.id, name: "Value", type: "text", config: json({}), position: 1 },
  });
  await prisma.baseTable.update({ where: { id: aTable.id }, data: { primaryFieldId: aDisplay.id } });
  const aRecord = await prisma.baseRecord.create({
    data: {
      tableId: aTable.id, createdById: world.a.owner.id,
      values: json({ [aDisplay.id]: `${secret}-RECORD`, [aValue.id]: "a-val" }),
    },
  });
  // A's form — slug and field key are unique markers (the template validator
  // echoes both when it leaks).
  const aForm = await prisma.form.create({
    data: {
      workspaceId: world.a.workspace.id, slug: `vf-${s}`, name: `${secret} victim form`,
      tableId: aTable.id,
      fields: json([{ key: `vk${s}`, type: "text", label: `${secret}-KEY`, required: false }]),
      fieldMappings: json([]),
      createdById: world.a.owner.id,
    },
  });
  const aSubmission = await prisma.formSubmission.create({
    data: {
      formId: aForm.id, submitterId: world.a.owner.id,
      values: json({ [`vk${s}`]: `${secret}-SUBVALUE` }),
      targetType: "base_table", targetId: aTable.id, status: "pending",
    },
  });
  // A's template + instance + comment (the F4 parent-comment target).
  const aTpl = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: world.a.workspace.id, name: `${secret} victim process`, status: "DRAFT",
      triggerFormId: aForm.id, triggerFormRef: TRIGGER, masterTableId: aTable.id,
      slaHours: 168,
      nodes: json([
        nodeDef(TRIGGER, aForm.id, "trigger stage", world.a.owner.id),
        nodeDef(STAGE, aForm.id, "stage", world.a.member.id),
        nodeDef(TERMINAL, aForm.id, "done", world.a.member.id, { isTerminal: true }),
      ]),
      edges: json([
        { fromRef: TRIGGER, toRef: STAGE, trigger: "on_submit", kind: "forward" },
        { fromRef: STAGE, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
      ]),
      createdById: world.a.owner.id,
    },
  });
  const aInstance = await prisma.formProcessInstance.create({
    data: {
      templateId: aTpl.id, workspaceId: world.a.workspace.id, masterRecordId: aRecord.id,
      triggeredById: world.a.owner.id, status: "ACTIVE", activeNodeRefs: json([STAGE]),
      nodeStates: json([stateTrigger(world.a.owner.id), stateActive(STAGE, world.a.member.id), statePending(TERMINAL)]),
      completedNodes: json([completedTrigger(world.a.owner.id)]),
      transitionLog: json([]),
    },
  });
  const aComment = await prisma.formProcessComment.create({
    data: {
      instanceId: aInstance.id, authorId: world.a.owner.id,
      content: json({ text: `${secret}-COMMENT` }),
    },
  });

  // ── B side (attacker's own workspace) ──
  const bTable = await prisma.baseTable.create({
    data: { workspaceId: world.b.workspace.id, name: "B own table", createdById: world.b.owner.id },
  });
  const bDisplay = await prisma.baseField.create({
    data: { tableId: bTable.id, name: "Display", type: "text", config: json({}), position: 0, isPrimary: true },
  });
  const bValue = await prisma.baseField.create({
    data: { tableId: bTable.id, name: "Value", type: "text", config: json({}), position: 1 },
  });
  await prisma.baseTable.update({ where: { id: bTable.id }, data: { primaryFieldId: bDisplay.id } });
  const bRecord = await prisma.baseRecord.create({
    data: {
      tableId: bTable.id, createdById: world.b.owner.id,
      values: json({ [bDisplay.id]: "B-ROW", [bValue.id]: "b-val" }),
    },
  });
  const bMasterRecord = await prisma.baseRecord.create({
    data: {
      tableId: bTable.id, createdById: world.b.owner.id, sourceEntityName: "B master",
      values: json({ [bDisplay.id]: "B-MASTER" }),
    },
  });
  const bTriggerForm = await prisma.form.create({
    data: {
      workspaceId: world.b.workspace.id, slug: `bf-${s}`, name: "B trigger form",
      tableId: bTable.id,
      fields: json([{ key: "title", type: "text", label: "Title", required: false }]),
      fieldMappings: json([]),
      createdById: world.b.owner.id,
    },
  });
  // Stage form with a relation-typed field — the id the attacker drops into it
  // is what the flatten service resolves into the foreign record's label.
  const bStageForm = await prisma.form.create({
    data: {
      workspaceId: world.b.workspace.id, slug: `bs-${s}`, name: "B stage form",
      tableId: bTable.id,
      fields: json([
        { key: "title", type: "text", label: "Title", required: false },
        { key: "rel", type: "relation", label: "Rel", required: false },
      ]),
      fieldMappings: json([]),
      createdById: world.b.owner.id,
    },
  });
  const bTpl = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: world.b.workspace.id, name: "B own process", status: "PUBLISHED",
      triggerFormId: bTriggerForm.id, triggerFormRef: TRIGGER, masterTableId: bTable.id,
      slaHours: 168,
      nodes: json([
        nodeDef(TRIGGER, bTriggerForm.id, "trigger stage", world.b.owner.id),
        nodeDef(STAGE, bStageForm.id, "stage", world.b.owner.id),
        nodeDef(TERMINAL, bStageForm.id, "done", world.b.owner.id, { isTerminal: true }),
      ]),
      edges: json([
        { fromRef: TRIGGER, toRef: STAGE, trigger: "on_submit", kind: "forward" },
        { fromRef: STAGE, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
      ]),
      createdById: world.b.owner.id,
    },
  });
  // A DRAFT B-side template whose ids are all B's own — the from-spec update target.
  const bTplOwn = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: world.b.workspace.id, name: "B draft process", status: "DRAFT",
      triggerFormId: bTriggerForm.id, triggerFormRef: TRIGGER, masterTableId: bTable.id,
      slaHours: 168,
      nodes: json([
        nodeDef(TRIGGER, bTriggerForm.id, "trigger stage", world.b.owner.id),
        nodeDef(STAGE, bStageForm.id, "stage", world.b.owner.id),
        nodeDef(TERMINAL, bStageForm.id, "done", world.b.owner.id, { isTerminal: true }),
      ]),
      edges: json([
        { fromRef: TRIGGER, toRef: STAGE, trigger: "on_submit", kind: "forward" },
        { fromRef: STAGE, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
      ]),
      createdById: world.b.owner.id,
    },
  });
  // B's automation form (F3) — a text field whose submitted value carries the
  // assignee id, exactly how the executor resolves it.
  const bForm = await prisma.form.create({
    data: {
      workspaceId: world.b.workspace.id, slug: `ba-${s}`, name: "B automation form", status: "published",
      tableId: bTable.id,
      fields: json([
        { key: "name", type: "text", label: "Name", required: false },
        { key: "assignee", type: "text", label: "Assignee", required: false },
      ]),
      fieldMappings: json([]),
      createdById: world.b.owner.id,
    },
  });
  const bProject = await prisma.project.create({
    data: { workspaceId: world.b.workspace.id, name: "B Project", slug: `bp-${s}` },
  });
  // B's own static option source — the update control target (F1).
  const bSource = await prisma.optionSource.create({
    data: {
      workspaceId: world.b.workspace.id, name: "B static source", type: "static",
      options: json([{ value: "b1", label: "B-1", active: true }]),
      createdById: world.b.owner.id,
    },
  });

  return {
    world, s, secret,
    aTable, aDisplay, aValue, aRecord, aForm, aSubmission, aInstance, aComment,
    bTable, bDisplay, bValue, bRecord, bMasterRecord, bTriggerForm, bStageForm,
    bTpl, bTplOwn, bForm, bProject, bSource,
  };
}

/** Every A id (plus the unique slug/key markers) most likely to leak back. */
function victimIds(c: Case): string[] {
  return [
    c.world.a.workspace.id, c.aTable.id, c.aDisplay.id, c.aValue.id, c.aRecord.id,
    c.aForm.id, c.aForm.slug, c.aSubmission.id, c.aInstance.id, c.world.secret,
  ];
}

// ─── App (one per file) ──────────────────────────────────────────────────────

let app: Awaited<ReturnType<typeof buildAuthzApp>>;

beforeAll(async () => {
  app = await buildAuthzApp([formsRoute, formProcessRoutes, optionSourcesRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

// ─── Request helpers ─────────────────────────────────────────────────────────

async function fire(user: { id: string }, method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload?: Record<string, unknown>): Promise<HarnessResponse> {
  setActingUser(user);
  return app.inject({ method, url, ...(payload !== undefined ? { payload } : {}) });
}

function successData(res: HarnessResponse): Record<string, unknown> {
  const parsed = res.json() as { success: boolean; data?: Record<string, unknown> };
  expect(parsed.success, `expected a success envelope, got ${res.statusCode} ${res.body.slice(0, 200)}`).toBe(true);
  return parsed.data ?? {};
}

/** Trigger an instance of B's own published template as B's owner. */
async function triggerBInstance(c: Case): Promise<string> {
  const res = await fire(c.world.b.owner, "POST", `/form-process-templates/${c.bTpl.id}/trigger`, { values: { title: "b trigger" } });
  expect(res.statusCode, `seed: triggering B's own template failed: ${res.body.slice(0, 200)}`).toBe(201);
  return String(successData(res)["instanceId"]);
}

/** Seed a stage submission of B's stage form. */
function seedBStageSubmission(c: Case, values: Record<string, unknown>): Promise<{ id: string }> {
  return prisma.formSubmission.create({
    data: {
      formId: c.bStageForm.id, submitterId: c.world.b.owner.id,
      values: json(values), targetType: "base_table", targetId: c.bTable.id, status: "pending",
    },
  });
}

/** Seed a B-side instance whose STAGE node is completed with the given submission id. */
async function seedBInstanceWithStageSubmission(c: Case, submissionId: string): Promise<{ id: string }> {
  return prisma.formProcessInstance.create({
    data: {
      templateId: c.bTpl.id, workspaceId: c.world.b.workspace.id, masterRecordId: c.bMasterRecord.id,
      triggeredById: c.world.b.owner.id, status: "ACTIVE", activeNodeRefs: json([TERMINAL]),
      nodeStates: json([
        stateTrigger(c.world.b.owner.id),
        stateCompletedWith(STAGE, submissionId, c.world.b.owner.id),
        statePending(TERMINAL),
      ]),
      completedNodes: json([completedTrigger(c.world.b.owner.id), completedEntry(STAGE, submissionId, c.world.b.owner.id)]),
      transitionLog: json([]),
    },
  });
}

// ═════════════════════════════════════════════════════════════════════════════
// F1 — option sources
// ═════════════════════════════════════════════════════════════════════════════

describe("F1 — option sources must tenancy-check tableId / columns from the body", () => {
  it("F1a: B creates a base_table source on A's table → refused, nothing readable", async () => {
    const c = await seedCase();
    setActingUser(c.world.b.owner);
    const snap = await snapshotRows({
      record: () => prisma.baseRecord.findUniqueOrThrow({ where: { id: c.aRecord.id } }),
      recordsInTable: () => prisma.baseRecord.count({ where: { tableId: c.aTable.id } }),
      sourcesInB: () => prisma.optionSource.count({ where: { workspaceId: c.world.b.workspace.id } }),
    });
    const res = await fire(c.world.b.owner, "POST", `/workspaces/${c.world.b.workspace.id}/option-sources`, {
      name: "stolen options", type: "base_table",
      tableId: c.aTable.id, displayColumn: c.aDisplay.id, valueColumn: c.aValue.id,
    });
    expectRefused(res);
    expectNoLeak(res, c.secret, victimIds(c));
    await expectUnchanged(snap);
  });

  it("F1a control: the same create with B's OWN table still succeeds and resolves", async () => {
    const c = await seedCase();
    const res = await fire(c.world.b.owner, "POST", `/workspaces/${c.world.b.workspace.id}/option-sources`, {
      name: "own options", type: "base_table",
      tableId: c.bTable.id, displayColumn: c.bDisplay.id, valueColumn: c.bValue.id,
    });
    expect(res.statusCode, `CONTROL FAILED — got ${res.statusCode} ${res.body.slice(0, 200)}`).toBe(201);
    const sourceId = String(successData(res)["id"]);
    const got = await fire(c.world.b.owner, "GET", `/option-sources/${sourceId}`);
    expect(got.statusCode).toBe(200);
    expect(String(got.body)).toContain("B own table");
    const resolved = await fire(c.world.b.owner, "GET", `/option-sources/${sourceId}/resolve`);
    expect(resolved.statusCode).toBe(200);
    expect(String(resolved.body)).toContain("B-ROW");
  });

  it("F1b: resolve of a PRE-STORED source pointing at A's table returns no rows of A", async () => {
    const c = await seedCase();
    // Stored before the fix — exactly the "rows stored before this fix must
    // not keep leaking" case.
    const stored = await prisma.optionSource.create({
      data: {
        workspaceId: c.world.b.workspace.id, name: "pre-fix stolen source", type: "base_table",
        tableId: c.aTable.id, displayColumn: c.aDisplay.id, valueColumn: c.aValue.id,
        createdById: c.world.b.owner.id,
      },
    });
    const res = await fire(c.world.b.owner, "GET", `/option-sources/${stored.id}/resolve`);
    expect(res.statusCode).toBe(200);
    expectNoLeak(res, c.secret, [c.aRecord.id, c.aTable.id, c.aDisplay.id]);
    // An empty dropdown, not an error — the source itself is B's own.
    expect(String(res.body)).not.toContain("error");
  });

  it("F1c: updating B's source onto A's table is refused and changes nothing", async () => {
    const c = await seedCase();
    setActingUser(c.world.b.owner);
    const snap = await snapshotRows({
      source: () => prisma.optionSource.findUniqueOrThrow({ where: { id: c.bSource.id } }),
      recordsInTable: () => prisma.baseRecord.count({ where: { tableId: c.aTable.id } }),
    });
    const res = await fire(c.world.b.owner, "PATCH", `/option-sources/${c.bSource.id}`, {
      type: "base_table", tableId: c.aTable.id, displayColumn: c.aDisplay.id, valueColumn: c.aValue.id,
    });
    expectRefused(res);
    expectNoLeak(res, c.secret, victimIds(c));
    await expectUnchanged(snap);
  });

  it("F1c control: updating B's source onto B's own table still succeeds", async () => {
    const c = await seedCase();
    const res = await fire(c.world.b.owner, "PATCH", `/option-sources/${c.bSource.id}`, {
      type: "base_table", tableId: c.bTable.id, displayColumn: c.bDisplay.id, valueColumn: c.bValue.id,
    });
    expect(res.statusCode, `CONTROL FAILED — got ${res.statusCode} ${res.body.slice(0, 200)}`).toBe(200);
    const stored = await prisma.optionSource.findUniqueOrThrow({ where: { id: c.bSource.id } });
    expect(stored.tableId).toBe(c.bTable.id);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// F2a — form-process template ids
// ═════════════════════════════════════════════════════════════════════════════

function specWith(c: Case, tableId: string, formId: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    name: "planted process",
    triggerFormRef: TRIGGER,
    masterTableId: tableId,
    slaHours: 168,
    nodes: [
      nodeDef(TRIGGER, formId, "trigger stage", c.world.b.owner.id),
      nodeDef(STAGE, formId, "stage", c.world.b.owner.id),
      nodeDef(TERMINAL, formId, "done", c.world.b.owner.id, { isTerminal: true }),
    ],
    edges: [
      { fromRef: TRIGGER, toRef: STAGE, trigger: "on_submit", kind: "forward" },
      { fromRef: STAGE, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
    ],
    ...extra,
  };
}

describe("F2a — template create/update must tenancy-check masterTableId and formIds", () => {
  it("F2a-1: create with A's masterTableId + A's formId is refused, nothing created", async () => {
    const c = await seedCase();
    setActingUser(c.world.b.owner);
    const snap = await snapshotRows({
      recordsInATable: () => prisma.baseRecord.count({ where: { tableId: c.aTable.id } }),
      templatesInB: () => prisma.formProcessTemplate.count({ where: { workspaceId: c.world.b.workspace.id } }),
    });
    const res = await fire(c.world.b.owner, "POST", `/workspaces/${c.world.b.workspace.id}/form-process-templates/from-spec`, {
      spec: specWith(c, c.aTable.id, c.aForm.id),
    });
    expectRefused(res);
    expectNoLeak(res, c.secret, victimIds(c));
    await expectUnchanged(snap);
  });

  it("F2a-2: a validation error must not echo the foreign form's slug or field keys", async () => {
    const c = await seedCase();
    setActingUser(c.world.b.owner);
    const res = await fire(c.world.b.owner, "POST", `/workspaces/${c.world.b.workspace.id}/form-process-templates/from-spec`, {
      spec: specWith(c, c.aTable.id, c.aForm.id, { nameTemplate: "Process for {{nope}}" }),
    });
    expectRefused(res);
    expectNoLeak(res, c.secret, [...victimIds(c), `vk${c.s}`]);
    expectNoLeak(res, `vf-${c.s}`, []);
  });

  it("F2a-1 control: the same create with B's OWN table + forms still succeeds", async () => {
    const c = await seedCase();
    const res = await fire(c.world.b.owner, "POST", `/workspaces/${c.world.b.workspace.id}/form-process-templates/from-spec`, {
      spec: specWith(c, c.bTable.id, c.bTriggerForm.id),
    });
    expect(res.statusCode, `CONTROL FAILED — got ${res.statusCode} ${res.body.slice(0, 200)}`).toBe(201);
  });

  it("F2a-3: update with A's masterTableId is refused and the template is unchanged", async () => {
    const c = await seedCase();
    setActingUser(c.world.b.owner);
    const snap = await snapshotRows({
      tpl: () => prisma.formProcessTemplate.findUniqueOrThrow({ where: { id: c.bTplOwn.id } }),
    });
    const res = await fire(c.world.b.owner, "PATCH", `/form-process-templates/${c.bTplOwn.id}/from-spec`, {
      spec: { masterTableId: c.aTable.id },
    });
    expectRefused(res);
    expectNoLeak(res, c.secret, victimIds(c));
    await expectUnchanged(snap);
  });

  it("F2a-3 control: update with B's own masterTableId still succeeds", async () => {
    const c = await seedCase();
    const res = await fire(c.world.b.owner, "PATCH", `/form-process-templates/${c.bTplOwn.id}/from-spec`, {
      spec: { masterTableId: c.bTable.id, name: "renamed" },
    });
    expect(res.statusCode, `CONTROL FAILED — got ${res.statusCode} ${res.body.slice(0, 200)}`).toBe(200);
  });

  it("F2a-4: triggering a PRE-FIX template whose masterTableId is A's writes nothing into A's table", async () => {
    const c = await seedCase();
    // Stored before the fix — the use-time re-check case.
    const poisoned = await prisma.formProcessTemplate.create({
      data: {
        workspaceId: c.world.b.workspace.id, name: "B pre-fix process", status: "PUBLISHED",
        triggerFormId: c.bTriggerForm.id, triggerFormRef: TRIGGER, masterTableId: c.aTable.id,
        slaHours: 168,
        nodes: json([
          nodeDef(TRIGGER, c.bTriggerForm.id, "trigger stage", c.world.b.owner.id),
          nodeDef(TERMINAL, c.bTriggerForm.id, "done", c.world.b.owner.id, { isTerminal: true }),
        ]),
        edges: json([{ fromRef: TRIGGER, toRef: TERMINAL, trigger: "on_submit", kind: "forward" }]),
        createdById: c.world.b.owner.id,
      },
    });
    setActingUser(c.world.b.owner);
    const snap = await snapshotRows({
      recordsInATable: () => prisma.baseRecord.count({ where: { tableId: c.aTable.id } }),
      aRecord: () => prisma.baseRecord.findUniqueOrThrow({ where: { id: c.aRecord.id } }),
    });
    const res = await fire(c.world.b.owner, "POST", `/form-process-templates/${poisoned.id}/trigger`, { values: { title: "x" } });
    expectRefused(res);
    expectNoLeak(res, c.secret, victimIds(c));
    await expectUnchanged(snap);
  });

  it("F2a-4 control: triggering B's own template still writes into B's table", async () => {
    const c = await seedCase();
    const before = await prisma.baseRecord.count({ where: { tableId: c.bTable.id } });
    const res = await fire(c.world.b.owner, "POST", `/form-process-templates/${c.bTpl.id}/trigger`, { values: { title: "ctl" } });
    expect(res.statusCode, `CONTROL FAILED — got ${res.statusCode} ${res.body.slice(0, 200)}`).toBe(201);
    const after = await prisma.baseRecord.count({ where: { tableId: c.bTable.id } });
    expect(after).toBe(before + 1);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// F2b — stage submit ids + the flatten service
// ═════════════════════════════════════════════════════════════════════════════

describe("F2b — stage submit must tenancy-check submissionId and relation values", () => {
  it("F2b-1: submitting B's stage with A's submissionId is refused and writes nothing", async () => {
    const c = await seedCase();
    const instanceId = await triggerBInstance(c);
    setActingUser(c.world.b.owner);
    const snap = await snapshotRows({
      instance: () => prisma.formProcessInstance.findUniqueOrThrow({ where: { id: instanceId } }),
      aSubmission: () => prisma.formSubmission.findUniqueOrThrow({ where: { id: c.aSubmission.id } }),
    });
    const res = await fire(c.world.b.owner, "POST", `/form-process-instances/${instanceId}/nodes/${STAGE}/submit`, {
      submissionId: c.aSubmission.id,
      values: { title: "b stage", rel: c.bRecord.id },
    });
    expectRefused(res);
    expectNoLeak(res, c.secret, victimIds(c));
    await expectUnchanged(snap);
  });

  it("F2b-2: a relation value naming A's record is refused", async () => {
    const c = await seedCase();
    const instanceId = await triggerBInstance(c);
    const bSub = await seedBStageSubmission(c, { title: "b stage" });
    setActingUser(c.world.b.owner);
    const snap = await snapshotRows({
      instance: () => prisma.formProcessInstance.findUniqueOrThrow({ where: { id: instanceId } }),
      aRecord: () => prisma.baseRecord.findUniqueOrThrow({ where: { id: c.aRecord.id } }),
    });
    const res = await fire(c.world.b.owner, "POST", `/form-process-instances/${instanceId}/nodes/${STAGE}/submit`, {
      submissionId: bSub.id,
      values: { title: "b stage", rel: c.aRecord.id },
    });
    expectRefused(res);
    expectNoLeak(res, c.secret, victimIds(c));
    await expectUnchanged(snap);
  });

  it("F2b control: B's own submission + B's own relation record still submits", async () => {
    const c = await seedCase();
    const instanceId = await triggerBInstance(c);
    const bSub = await seedBStageSubmission(c, { title: "b stage" });
    const res = await fire(c.world.b.owner, "POST", `/form-process-instances/${instanceId}/nodes/${STAGE}/submit`, {
      submissionId: bSub.id,
      values: { title: "b stage", rel: c.bRecord.id },
    });
    expect(res.statusCode, `CONTROL FAILED — got ${res.statusCode} ${res.body.slice(0, 200)}`).toBe(200);
    const inst = await prisma.formProcessInstance.findUniqueOrThrow({ where: { id: instanceId } });
    const states = inst.nodeStates as NodeState[];
    expect(states.find((st) => st.ref === STAGE)?.status).toBe("completed");
  });
});

describe("F2b — the flatten service must scope its lookups to the instance's workspace", () => {
  it("F2b-3: pre-stored foreign ids render empty — A's submission values and record label never appear", async () => {
    const c = await seedCase();
    // Instance 1: stage completed with A's submission (stored pre-fix).
    await seedBInstanceWithStageSubmission(c, c.aSubmission.id);
    // Instance 2: B's OWN submission whose relation value names A's record.
    const bSub = await seedBStageSubmission(c, { title: "B-STAGE-VALUE", rel: c.aRecord.id });
    await seedBInstanceWithStageSubmission(c, bSub.id);

    const res = await fire(c.world.b.owner, "GET", `/workspaces/${c.world.b.workspace.id}/form-process-instances?format=table`);
    expect(res.statusCode, `flatten failed: ${res.body.slice(0, 200)}`).toBe(200);
    // B's own values still render — the fix must not over-suppress.
    expect(String(res.body)).toContain("B-STAGE-VALUE");
    expectNoLeak(res, c.secret, [c.aSubmission.id, c.aRecord.id, c.aForm.id]);
    // The foreign record id must not surface as a `<deleted: id>` marker either.
    expect(String(res.body)).not.toContain(`<deleted: ${c.aRecord.id}>`);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// F3 — form automations must membership-check resolved recipients/assignees
// ═════════════════════════════════════════════════════════════════════════════

async function seedBAutomation(c: Case, actions: unknown[]): Promise<void> {
  await prisma.formAutomation.create({
    data: {
      formId: c.bForm.id, name: "attacker automation", triggerType: "submission_created",
      triggerConfig: json({}), conditions: json([]),
      actions: json(actions), createdById: c.world.b.owner.id,
    },
  });
}

describe("F3 — automation recipients/assignees must be active members of the form's workspace", () => {
  it("F3-1: a send_notification naming A's user is skipped — no notification, submission still succeeds", async () => {
    const c = await seedCase();
    await seedBAutomation(c, [{
      type: "send_notification",
      config: { recipientId: c.world.a.owner.id, title: "ATTACK-TITLE", body: "ATTACK-BODY" },
    }]);
    const snap = await snapshotRows({
      notificationsForAVictim: () => prisma.notification.count({ where: { userId: c.world.a.owner.id } }),
    });
    const res = await fire(c.world.b.owner, "POST", `/forms/${c.bForm.id}/submit`, {
      values: { name: "b submission", assignee: "nobody" },
    });
    expect(res.statusCode, `B's own submit must succeed: ${res.body.slice(0, 200)}`).toBe(201);
    const leaked = await untilDead(() =>
      prisma.notification.findFirst({ where: { userId: c.world.a.owner.id } }).then(Boolean),
    );
    expect(leaked, "A's user received the attacker's notification").toBe(false);
    await expectUnchanged(snap);
    // The submission itself must not be failed by the skip.
    expect(await prisma.formSubmission.count({ where: { formId: c.bForm.id } })).toBe(1);
  });

  it("F3-1 control: a recipient inside B is still notified", async () => {
    const c = await seedCase();
    await seedBAutomation(c, [{
      type: "send_notification",
      config: { recipientId: c.world.b.owner.id, title: "CTL-TITLE", body: "CTL-BODY" },
    }]);
    const res = await fire(c.world.b.owner, "POST", `/forms/${c.bForm.id}/submit`, {
      values: { name: "b submission", assignee: "nobody" },
    });
    expect(res.statusCode).toBe(201);
    const notified = await untilDead(() =>
      prisma.notification.findFirst({ where: { userId: c.world.b.owner.id, title: "CTL-TITLE" } }).then(Boolean),
    );
    expect(notified, "CONTROL FAILED — B's own recipient was not notified").toBe(true);
  });

  it("F3-2: the executor records the skip in its result and creates nothing", async () => {
    const c = await seedCase();
    await seedBAutomation(c, [{
      type: "send_notification",
      config: { recipientId: c.world.a.owner.id, title: "ATTACK-TITLE", body: "ATTACK-BODY" },
    }]);
    const out = await executeFormAutomations(prisma, c.bForm.id, "submission_created", {
      values: {}, userId: c.world.b.owner.id, workspaceId: c.world.b.workspace.id,
    });
    expect(out.results[0]?.status).toBe("ok");
    expect(out.results[0]?.skipped?.map((sk) => sk.type)).toContain("send_notification");
    expect(await prisma.notification.count({ where: { userId: c.world.a.owner.id } })).toBe(0);
  });

  it("F3-3: a create_task assignee arriving via a submission value from A is skipped", async () => {
    const c = await seedCase();
    await seedBAutomation(c, [{
      type: "create_task",
      config: { projectId: c.bProject.id, title: "ATTACK-TASK", assigneeField: "assignee" },
    }]);
    const snap = await snapshotRows({
      tasksInBProject: () => prisma.task.count({ where: { projectId: c.bProject.id } }),
    });
    const res = await fire(c.world.b.owner, "POST", `/forms/${c.bForm.id}/submit`, {
      values: { name: "b submission", assignee: c.world.a.owner.id },
    });
    expect(res.statusCode, `B's own submit must succeed: ${res.body.slice(0, 200)}`).toBe(201);
    const planted = await untilDead(() =>
      prisma.task.findFirst({ where: { projectId: c.bProject.id, assigneeId: c.world.a.owner.id } }).then(Boolean),
    );
    expect(planted, "a task was assigned to A's user").toBe(false);
    await expectUnchanged(snap);
  });

  it("F3-3 control: a create_task assignee inside B still gets the task", async () => {
    const c = await seedCase();
    await seedBAutomation(c, [{
      type: "create_task",
      config: { projectId: c.bProject.id, title: "CTL-TASK", assigneeField: "assignee" },
    }]);
    const res = await fire(c.world.b.owner, "POST", `/forms/${c.bForm.id}/submit`, {
      values: { name: "b submission", assignee: c.world.b.owner.id },
    });
    expect(res.statusCode).toBe(201);
    const created = await untilDead(() =>
      prisma.task.findFirst({ where: { projectId: c.bProject.id, title: "CTL-TASK" } }).then(Boolean),
    );
    expect(created, "CONTROL FAILED — B's own task was not created").toBe(true);
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// F4 — comment parent
// ═════════════════════════════════════════════════════════════════════════════

async function seedBInstanceForComment(c: Case): Promise<{ id: string }> {
  return prisma.formProcessInstance.create({
    data: {
      templateId: c.bTpl.id, workspaceId: c.world.b.workspace.id, masterRecordId: c.bMasterRecord.id,
      triggeredById: c.world.b.owner.id, status: "ACTIVE", activeNodeRefs: json([STAGE]),
      nodeStates: json([stateTrigger(c.world.b.owner.id), stateActive(STAGE, c.world.b.owner.id), statePending(TERMINAL)]),
      completedNodes: json([completedTrigger(c.world.b.owner.id)]),
      transitionLog: json([]),
    },
  });
}

describe("F4 — parentCommentId must be a comment on the same instance", () => {
  it("F4-1: B comments on B's instance with A's comment as parent → refused", async () => {
    const c = await seedCase();
    const bInstance = await seedBInstanceForComment(c);
    setActingUser(c.world.b.owner);
    const snap = await snapshotRows({
      aComment: () => prisma.formProcessComment.findUniqueOrThrow({ where: { id: c.aComment.id } }),
      commentsOnB: () => prisma.formProcessComment.count({ where: { instanceId: bInstance.id } }),
    });
    const res = await fire(c.world.b.owner, "POST", `/form-process-instances/${bInstance.id}/comments`, {
      content: { text: "attacker reply" },
      parentCommentId: c.aComment.id,
    });
    expectRefused(res);
    expectNoLeak(res, c.secret, victimIds(c));
    await expectUnchanged(snap);
  });

  it("F4-1 control: a parent comment on the SAME instance still succeeds", async () => {
    const c = await seedCase();
    const bInstance = await seedBInstanceForComment(c);
    const parent = await prisma.formProcessComment.create({
      data: { instanceId: bInstance.id, authorId: c.world.b.owner.id, content: json({ text: "parent" }) },
    });
    const res = await fire(c.world.b.owner, "POST", `/form-process-instances/${bInstance.id}/comments`, {
      content: { text: "own reply" },
      parentCommentId: parent.id,
    });
    expect(res.statusCode, `CONTROL FAILED — got ${res.statusCode} ${res.body.slice(0, 200)}`).toBe(201);
    const child = await prisma.formProcessComment.findFirst({
      where: { instanceId: bInstance.id, parentCommentId: parent.id },
    });
    expect(child).not.toBeNull();
  });
});
