/**
 * Cross-workspace access-control family tests (spec 078, T026).
 *
 * Family: form processes + process attachments + process checklists
 *   (routes/form-process.route.ts, routes/process-attachments.route.ts,
 *    routes/process-checklists.route.ts — incl. the `sourceFormProcessInstanceId`
 *    body field on the checklist run-start route).
 *
 * Rights (access-control.md §2a): read `view_processes`; write `edit_processes`;
 * start `trigger_processes`; act on a step `act_on_process_stages` OR being the
 * assigned participant; cancel `manage_process_status`.
 *
 * Per §6, for EVERY enumerated route the file proves:
 *   a. an outsider (owner of workspace B, no relation to A) aiming at A's rows
 *      is refused with the §2 404 not-found envelope, receives none of A's
 *      marked values and leaves A's rows byte-identical;
 *   b. the same for a demo-session attacker;
 *   c. controls: A's owner (and, where the rights above allow, A's plain
 *      member) keep access — a control MUST pass today;
 *   d. rights: A's guest and a member whose role lacks `edit_processes` are
 *      refused the family's writes with 403 FORBIDDEN;
 *   e. id-mixing: a legitimate member of B pairing B's own parent row with
 *      A's child/body id is refused.
 *
 * EXPECTED STATE TODAY: every control passes; attack and rights cases fail on
 * every route that is unguarded (sign-in only) — that is the correct outcome.
 * Attack cases that already pass are listed in the task report (the route is
 * already guarded).
 *
 * NOTE on seeding: `src/__tests__/setup.ts` truncates the database before
 * EVERY test (resetDb), so the world is re-seeded in beforeEach rather than
 * once in beforeAll — the app itself is built once for the file.
 *
 * NOTE on refusal shape (decision 2026-12-11): a route that ALREADY refuses
 * the outsider/demo attacker today with 403 FORBIDDEN — through an existing
 * capability check or a service-level membership check — is acceptably
 * guarded. Those cases use `expectAttackRefused403or404` (403 or 404 with an
 * error envelope). The strict §2 404-only shape (`expectAttackRefused`) is
 * kept for routes that answer the attacker with a 2xx or a 5xx today, for
 * every rights case, and for every control.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { Prisma } from "@prisma/client";
import type { FormProcessNodeDef, FormProcessEdgeDef, NodeState, CompletedNodeEntry } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import formProcessRoutes from "../form-process.route.js";
import processAttachmentsRoutes from "../process-attachments.route.js";
import processChecklistsRoute from "../process-checklists.route.js";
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
import type { TwoWorkspaceWorld, UserRow, RowSnapshot, HarnessResponse } from "./authz-harness.js";

// ─── JSON helper (single cast; the seeded shapes are JSON by construction) ──
function json(v: unknown): Prisma.InputJsonValue {
  return v as Prisma.InputJsonValue;
}

const sfx = (): string => Math.random().toString(36).slice(2, 9);

// ─── Graph constants (shared by template + instance seeds) ──────────────────
const TRIGGER = "trigger";
const STAGE_A = "stageA";
const STAGE_B = "stageB";
const STAGE_C = "stageC";
const TERMINAL = "terminal";
const ORPHAN = "orphan";

type NodeDef = FormProcessNodeDef;
type EdgeDef = FormProcessEdgeDef;
type StateWithPrefills = NodeState & {
  prefills?: {
    values: Record<string, unknown>;
    byUserId: string;
    draftedAt: string;
    accepted: boolean;
    acceptedById: string | null;
    acceptedAt: string | null;
  };
};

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
function statePending(ref: string): NodeState {
  return { ref, status: "pending", assigneeId: null, currentRevision: 0, submissions: [] };
}
function completedTrigger(submitterId: string): CompletedNodeEntry {
  return { nodeRef: TRIGGER, submissionId: "trigger", submitterId, completedAt: new Date().toISOString(), revisionNumber: 1 };
}

// ─── Fixtures ────────────────────────────────────────────────────────────────

type Fixtures = Awaited<ReturnType<typeof seedFixtures>>;

async function seedTemplate(opts: {
  workspaceId: string; formId: string; masterTableId: string; createdById: string;
  name: string; status?: string; nodes: NodeDef[]; edges: EdgeDef[];
}) {
  return prisma.formProcessTemplate.create({
    data: {
      workspaceId: opts.workspaceId,
      name: opts.name,
      status: opts.status ?? "DRAFT",
      triggerFormId: opts.formId,
      triggerFormRef: TRIGGER,
      masterTableId: opts.masterTableId,
      slaHours: 168,
      nodes: json(opts.nodes),
      edges: json(opts.edges),
      createdById: opts.createdById,
    },
  });
}

async function seedInstance(opts: {
  templateId: string; workspaceId: string; masterRecordId: string; triggeredById: string;
  status?: string; activeRefs: string[]; states: StateWithPrefills[]; searchBlob?: string;
  nodesSnapshot?: NodeDef[]; edgesSnapshot?: EdgeDef[];
}) {
  return prisma.formProcessInstance.create({
    data: {
      templateId: opts.templateId,
      workspaceId: opts.workspaceId,
      masterRecordId: opts.masterRecordId,
      triggeredById: opts.triggeredById,
      status: opts.status ?? "ACTIVE",
      activeNodeRefs: json(opts.activeRefs),
      nodeStates: json(opts.states),
      completedNodes: json([completedTrigger(opts.triggeredById)]),
      transitionLog: json([]),
      ...(opts.searchBlob ? { searchBlob: opts.searchBlob } : {}),
      ...(opts.nodesSnapshot ? { nodesSnapshot: json(opts.nodesSnapshot) } : {}),
      ...(opts.edgesSnapshot ? { edgesSnapshot: json(opts.edgesSnapshot) } : {}),
    },
  });
}

async function seedFixtures(w: TwoWorkspaceWorld) {
  const { a, b, secret } = w;
  const uid = { owner: a.owner.id, member: a.member.id };

  // A user who is NOT a member of A: the assigned external participant (§2a).
  const participant = await prisma.user.create({
    data: { clerkId: `p_${sfx()}`, email: `participant-${sfx()}@local`, name: "External participant" },
  });

  // Master table + primary field + marked master record.
  const masterTableA = await prisma.baseTable.create({
    data: { workspaceId: a.workspace.id, name: `${secret} master table`, createdById: a.owner.id },
  });
  const nameFieldA = await prisma.baseField.create({
    data: { tableId: masterTableA.id, name: "Name", type: "text", config: json({}), position: 0, isPrimary: true },
  });
  await prisma.baseTable.update({ where: { id: masterTableA.id }, data: { primaryFieldId: nameFieldA.id } });
  const masterRecordA = await prisma.baseRecord.create({
    data: {
      tableId: masterTableA.id, createdById: a.owner.id,
      sourceType: "form_process", sourceEntityName: secret,
      values: json({ [nameFieldA.id]: secret }),
    },
  });

  // Trigger form.
  const formA = await prisma.form.create({
    data: {
      workspaceId: a.workspace.id, slug: `fp-${sfx()}`, name: `${secret} trigger form`,
      tableId: masterTableA.id,
      fields: json([{ key: "title", type: "text", label: "Title" }]),
      fieldMappings: json({}),
      createdById: a.owner.id,
    },
  });

  // tplMain — PUBLISHED, drives every instance + trigger/publish/read tests.
  const mainNodes: NodeDef[] = [
    nodeDef(TRIGGER, formA.id, `${secret} trigger stage`, uid.owner),
    nodeDef(STAGE_A, formA.id, `${secret} review stage`, uid.member),
    nodeDef(TERMINAL, formA.id, `${secret} done stage`, uid.member, { isTerminal: true }),
  ];
  const mainEdges: EdgeDef[] = [
    { fromRef: TRIGGER, toRef: STAGE_A, trigger: "on_submit", kind: "forward" },
    { fromRef: STAGE_A, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
    { fromRef: STAGE_A, toRef: TRIGGER, trigger: "on_reject", kind: "back" },
  ];
  const tplMain = await seedTemplate({
    workspaceId: a.workspace.id, formId: formA.id, masterTableId: masterTableA.id,
    createdById: a.owner.id, name: `${secret} main process`, status: "PUBLISHED",
    nodes: mainNodes, edges: mainEdges,
  });

  // tplEdit — DRAFT, target for every template-mutation route + the orphan
  // node gives DELETE node a deletable target (no referencing edge).
  const editNodes: NodeDef[] = [...mainNodes, nodeDef(ORPHAN, formA.id, "orphan stage", uid.member)];
  const editEdges: EdgeDef[] = [
    { fromRef: TRIGGER, toRef: STAGE_A, trigger: "on_submit", kind: "forward" },
    { fromRef: STAGE_A, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
  ];
  const tplEdit = await seedTemplate({
    workspaceId: a.workspace.id, formId: formA.id, masterTableId: masterTableA.id,
    // The plain member's own process: edit_processes is "own" on the Member role (spec 081).
    createdById: a.member.id, name: `${secret} edit target`,
    nodes: editNodes, edges: editEdges,
  });

  // Instances (hand-seeded state; the engine accepts this shape).
  const instMain = await seedInstance({
    templateId: tplMain.id, workspaceId: a.workspace.id, masterRecordId: masterRecordA.id,
    triggeredById: a.owner.id, activeRefs: [STAGE_A], searchBlob: secret,
    states: [stateTrigger(a.owner.id), stateActive(STAGE_A, a.member.id), statePending(TERMINAL)],
  });
  const instPrefill = await seedInstance({
    templateId: tplMain.id, workspaceId: a.workspace.id, masterRecordId: masterRecordA.id,
    triggeredById: a.owner.id, activeRefs: [STAGE_A],
    states: [
      stateTrigger(a.owner.id),
      {
        ...stateActive(STAGE_A, participant.id),
        prefills: { values: { title: "drafted by trigger user" }, byUserId: a.owner.id, draftedAt: new Date().toISOString(), accepted: false, acceptedById: null, acceptedAt: null },
      },
      statePending(TERMINAL),
    ],
  });
  const instResume = await seedInstance({
    templateId: tplMain.id, workspaceId: a.workspace.id, masterRecordId: masterRecordA.id,
    triggeredById: a.owner.id, status: "REJECTED", activeRefs: [STAGE_A],
    states: [stateTrigger(a.owner.id), stateActive(STAGE_A, a.owner.id), statePending(TERMINAL)],
  });
  // instActions — three parallel active stages so the owner, plain member and
  // external participant can each fire one Request without consuming another's.
  const instActions = await seedInstance({
    templateId: tplMain.id, workspaceId: a.workspace.id, masterRecordId: masterRecordA.id,
    triggeredById: a.owner.id,
    activeRefs: [STAGE_A, STAGE_B, STAGE_C],
    states: [
      stateTrigger(a.owner.id),
      stateActive(STAGE_A, participant.id),
      stateActive(STAGE_B, a.owner.id),
      stateActive(STAGE_C, a.member.id),
      statePending(TERMINAL),
    ],
    nodesSnapshot: [
      mainNodes[0]!, mainNodes[1]!, mainNodes[2]!,
      nodeDef(STAGE_B, formA.id, "stage B", uid.owner),
      nodeDef(STAGE_C, formA.id, "stage C", uid.member),
    ],
    edgesSnapshot: [
      { fromRef: TRIGGER, toRef: STAGE_A, trigger: "on_submit", kind: "forward" },
      { fromRef: TRIGGER, toRef: STAGE_B, trigger: "on_submit", kind: "forward" },
      { fromRef: TRIGGER, toRef: STAGE_C, trigger: "on_submit", kind: "forward" },
      { fromRef: STAGE_A, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
      { fromRef: STAGE_B, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
      { fromRef: STAGE_C, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
    ],
  });
  const instSubmit = await seedInstance({
    templateId: tplMain.id, workspaceId: a.workspace.id, masterRecordId: masterRecordA.id,
    triggeredById: a.owner.id, activeRefs: [STAGE_A],
    states: [stateTrigger(a.owner.id), stateActive(STAGE_A, a.member.id), statePending(TERMINAL)],
  });
  const instSubmitPart = await seedInstance({
    templateId: tplMain.id, workspaceId: a.workspace.id, masterRecordId: masterRecordA.id,
    triggeredById: a.owner.id, activeRefs: [STAGE_A],
    states: [stateTrigger(a.owner.id), stateActive(STAGE_A, participant.id), statePending(TERMINAL)],
  });
  const instRejectOwner = await seedInstance({
    templateId: tplMain.id, workspaceId: a.workspace.id, masterRecordId: masterRecordA.id,
    triggeredById: a.owner.id, activeRefs: [STAGE_A],
    states: [stateTrigger(a.owner.id), stateActive(STAGE_A, a.owner.id), statePending(TERMINAL)],
  });
  const instRejectMember = await seedInstance({
    templateId: tplMain.id, workspaceId: a.workspace.id, masterRecordId: masterRecordA.id,
    triggeredById: a.owner.id, activeRefs: [STAGE_A],
    states: [stateTrigger(a.owner.id), stateActive(STAGE_A, a.member.id), statePending(TERMINAL)],
  });
  const instRejectPart = await seedInstance({
    templateId: tplMain.id, workspaceId: a.workspace.id, masterRecordId: masterRecordA.id,
    triggeredById: a.owner.id, activeRefs: [STAGE_A],
    states: [stateTrigger(a.owner.id), stateActive(STAGE_A, participant.id), statePending(TERMINAL)],
  });
  const instCancel = await seedInstance({
    templateId: tplMain.id, workspaceId: a.workspace.id, masterRecordId: masterRecordA.id,
    triggeredById: a.owner.id, activeRefs: [STAGE_A],
    states: [stateTrigger(a.owner.id), stateActive(STAGE_A, a.member.id), statePending(TERMINAL)],
  });

  // Attachment audit row on A's instance (fileName carries the marker).
  await prisma.processAttachmentEvent.create({
    data: {
      instanceId: instMain.id, stageRef: STAGE_A, fieldKey: "title", action: "added",
      fileId: "seed-file-1", fileName: `${secret}.pdf`, mimeType: "application/pdf",
      size: 4, dataUrl: "data:application/pdf;base64,QUFB", byUserId: a.owner.id,
    },
  });

  // Process checklists: A's template/item/run/run-item, plus B's own template
  // for the run-start id-mixing case.
  const clA = await prisma.processChecklistTemplate.create({
    data: { workspaceId: a.workspace.id, name: `${secret} checklist`, createdById: a.owner.id },
  });
  const clItemA = await prisma.processChecklistItem.create({
    data: { templateId: clA.id, title: `${secret} checklist item`, position: 0 },
  });
  const runA = await prisma.processChecklistRun.create({
    data: { templateId: clA.id, workspaceId: a.workspace.id, startedById: a.owner.id, status: "ACTIVE" },
  });
  const runItemA = await prisma.processChecklistRunItem.create({
    // Assigned to the plain member: the built-in Member role holds
    // `act_on_process_stages` at scope "own" (spec 078 T209), so the control
    // below needs the item to be theirs.
    data: { runId: runA.id, itemId: clItemA.id, status: "ready", assigneeId: a.member.id },
  });
  const clB = await prisma.processChecklistTemplate.create({
    data: { workspaceId: b.workspace.id, name: "B own checklist", createdById: b.owner.id },
  });
  // A run-free template for the DELETE control — clA itself is pinned by runA.
  const clDelete = await prisma.processChecklistTemplate.create({
    data: { workspaceId: a.workspace.id, name: `${secret} deletable checklist`, createdById: a.owner.id },
  });

  return {
    participant, masterTableA, nameFieldA, masterRecordA, formA,
    tplMain, tplEdit,
    instMain, instPrefill, instResume, instActions, instSubmit, instSubmitPart,
    instRejectOwner, instRejectMember, instRejectPart, instCancel,
    clA, clItemA, runA, runItemA, clB, clDelete,
  };
}

// ─── App + world (world re-seeded per test: setup.ts truncates between tests) ─

let app: Awaited<ReturnType<typeof buildAuthzApp>>;
let world: TwoWorkspaceWorld;
let fx: Fixtures;

beforeAll(async () => {
  app = await buildAuthzApp([formProcessRoutes, processAttachmentsRoutes, processChecklistsRoute]);
});

beforeEach(async () => {
  world = await seedTwoWorkspaces({ lacksCapability: "edit_processes" });
  fx = await seedFixtures(world);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

// ─── Request helpers ─────────────────────────────────────────────────────────

type Method = "GET" | "POST" | "PATCH" | "DELETE";
type Req = { method: Method; url: string; payload?: Record<string, unknown> };

async function fire(user: UserRow, req: Req) {
  setActingUser(user);
  return app.inject({
    method: req.method,
    url: req.url,
    ...(req.payload !== undefined ? { payload: req.payload } : {}),
  });
}

/** A's ids most likely to leak back out of the family's responses. */
function aTemplateIds(): string[] {
  return [world.a.workspace.id, fx.formA.id, fx.masterTableA.id, fx.tplMain.id, fx.tplEdit.id];
}
function aInstanceIds(): string[] {
  return [world.a.workspace.id, fx.tplMain.id, fx.instMain.id];
}
function aChecklistIds(): string[] {
  return [world.a.workspace.id, fx.clA.id, fx.runA.id, fx.runItemA.id];
}

/** The §6 attack triple: refused (404 envelope) + nothing of A's + A unchanged. */
async function expectAttackRefused(user: UserRow, req: Req, victimIds: readonly string[], snap?: RowSnapshot): Promise<void> {
  const res = await fire(user, req);
  expectRefused(res);
  expectNoLeak(res, world.secret, victimIds);
  if (snap) await expectUnchanged(snap);
}

/**
 * True when the body is the standard error envelope
 * `{ success: false, error: { code, message, details? } }`.
 */
function isErrorEnvelope(res: HarnessResponse): boolean {
  let parsed: unknown;
  try {
    parsed = res.json();
  } catch {
    return false;
  }
  if (typeof parsed !== "object" || parsed === null) return false;
  const rec = parsed as Record<string, unknown>;
  if (rec["success"] !== false) return false;
  const err = rec["error"];
  return typeof err === "object" && err !== null && typeof (err as Record<string, unknown>)["code"] === "string";
}

/**
 * Acceptable refusal for a route that ALREADY guards today (decision
 * 2026-12-11): 403 FORBIDDEN (existing capability / service membership check)
 * or the §2 404, always carrying an error envelope. Strict `expectRefused`
 * stays for routes answering 2xx or 5xx today.
 */
async function expectAttackRefused403or404(user: UserRow, req: Req, victimIds: readonly string[], snap?: RowSnapshot): Promise<void> {
  const res = await fire(user, req);
  expect(
    [403, 404],
    `expected an existing-guard refusal (403 or 404), got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toContain(res.statusCode);
  expect(
    isErrorEnvelope(res),
    `expected an error envelope, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toBe(true);
  expectNoLeak(res, world.secret, victimIds);
  if (snap) await expectUnchanged(snap);
}

/** §2a refusal: a member of A lacking the route's right gets 403 FORBIDDEN. */
async function expectRightsForbidden(user: UserRow, req: Req): Promise<void> {
  const res = await fire(user, req);
  expectForbidden(res);
}

/** Owner-only control (runControls demands a member 2xx, which the rights above forbid here). */
async function controlOwner(name: string, req: Req): Promise<void> {
  const res = await fire(world.a.owner, req);
  expect(
    res.statusCode,
    `CONTROL FAILED — "${name}": A's OWNER must keep access, got ${res.statusCode} ${res.body.slice(0, 200)}`,
  ).toBeGreaterThanOrEqual(200);
  expect(
    res.statusCode,
    `CONTROL FAILED — "${name}": A's OWNER must keep access, got ${res.statusCode}`,
  ).toBeLessThan(300);
}

// Snapshot helpers for the rows each write route could change.
const snapTemplate = (id: string): Promise<RowSnapshot> =>
  snapshotRows({ tpl: () => prisma.formProcessTemplate.findUniqueOrThrow({ where: { id } }) });
const snapInstance = (id: string): Promise<RowSnapshot> =>
  snapshotRows({ inst: () => prisma.formProcessInstance.findUniqueOrThrow({ where: { id } }) });
const snapInstanceCount = (workspaceId: string): Promise<RowSnapshot> =>
  snapshotRows({ count: () => prisma.formProcessInstance.count({ where: { workspaceId } }) });
const snapTemplateCount = (workspaceId: string): Promise<RowSnapshot> =>
  snapshotRows({ count: () => prisma.formProcessTemplate.count({ where: { workspaceId } }) });
const snapChecklistCount = (workspaceId: string): Promise<RowSnapshot> =>
  snapshotRows({ count: () => prisma.processChecklistTemplate.count({ where: { workspaceId } }) });
const snapChecklistRow = (id: string): Promise<RowSnapshot> =>
  snapshotRows({
    row: () => prisma.processChecklistTemplate.findUniqueOrThrow({ where: { id } }),
    itemCount: () => prisma.processChecklistItem.count({ where: { templateId: id } }),
  });
const snapRunCount = (workspaceId: string): Promise<RowSnapshot> =>
  snapshotRows({ count: () => prisma.processChecklistRun.count({ where: { workspaceId } }) });
const snapRunsOnInstance = (instanceId: string): Promise<RowSnapshot> =>
  snapshotRows({
    inst: () => prisma.formProcessInstance.findUniqueOrThrow({ where: { id: instanceId } }),
    runsPointingAtIt: () => prisma.processChecklistRun.count({ where: { sourceFormProcessInstanceId: instanceId } }),
  });
const snapRunItem = (id: string): Promise<RowSnapshot> =>
  snapshotRows({ item: () => prisma.processChecklistRunItem.findUniqueOrThrow({ where: { id } }) });
const snapCommentCount = (instanceId: string): Promise<RowSnapshot> =>
  snapshotRows({ count: () => prisma.formProcessComment.count({ where: { instanceId } }) });
const snapAttachmentCount = (instanceId: string): Promise<RowSnapshot> =>
  snapshotRows({ count: () => prisma.processAttachmentEvent.count({ where: { instanceId } }) });

// A valid spec matching the seeded tplEdit — used by the from-spec attack
// bodies so an unguarded route would really mutate/create.
function specForEditTarget(name: string) {
  return {
    name,
    triggerFormRef: TRIGGER,
    masterTableId: fx.masterTableA.id,
    slaHours: 168,
    nodes: [
      nodeDef(TRIGGER, fx.formA.id, "trigger stage", world.a.owner.id),
      nodeDef(STAGE_A, fx.formA.id, "review stage", world.a.member.id),
      nodeDef(TERMINAL, fx.formA.id, "done stage", world.a.member.id, { isTerminal: true }),
    ],
    edges: [
      { fromRef: TRIGGER, toRef: STAGE_A, trigger: "on_submit", kind: "forward" },
      { fromRef: STAGE_A, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
    ],
  };
}

const attachmentPostBody = (fileName: string): Record<string, unknown> => ({
  stageRef: STAGE_A,
  fieldKey: "title",
  action: "added",
  file: { fileId: `atk-${sfx()}`, fileName, mimeType: "text/plain", size: 3, dataUrl: "data:text/plain;base64,QUFB" },
});

// ═════════════════════════════════════════════════════════════════════════════
// form-process.route.ts — 28 routes
// ═════════════════════════════════════════════════════════════════════════════

describe("form-process.route.ts — cross-workspace access", () => {
  // ── 1. GET /workspaces/:workspaceId/form-process-templates ───────────────
  describe("GET /workspaces/:workspaceId/form-process-templates", () => {
    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-templates — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-templates` },
        aTemplateIds(),
      );
    });

    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-templates — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-templates` },
        aTemplateIds(),
      );
    });

    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-templates — control: owner and plain member keep access", async () => {
      const { owner } = await runControls("list form-process templates", world, (actor) =>
        fire(actor, { method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-templates` }),
      );
      expect(owner.body).toContain(world.secret); // the seed really is visible inside A
    });
  });

  // ── 2. GET /form-process-templates/:templateId ───────────────────────────
  describe("GET /form-process-templates/:templateId", () => {
    it("[form-process.route.ts] GET /form-process-templates/:templateId — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "GET", url: `/form-process-templates/${fx.tplMain.id}` },
        aTemplateIds(),
      );
    });

    it("[form-process.route.ts] GET /form-process-templates/:templateId — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "GET", url: `/form-process-templates/${fx.tplMain.id}` },
        aTemplateIds(),
      );
    });

    it("[form-process.route.ts] GET /form-process-templates/:templateId — control: owner and plain member keep access", async () => {
      const { owner } = await runControls("get form-process template", world, (actor) =>
        fire(actor, { method: "GET", url: `/form-process-templates/${fx.tplMain.id}` }),
      );
      expect(owner.body).toContain(world.secret);
    });
  });

  // ── 3. POST /workspaces/:workspaceId/form-process-templates/from-spec ────
  describe("POST /workspaces/:workspaceId/form-process-templates/from-spec", () => {
    it("[form-process.route.ts] POST /workspaces/:workspaceId/form-process-templates/from-spec — outsider refused", async () => {
      const snap = await snapTemplateCount(world.a.workspace.id);
      await expectAttackRefused403or404(
        world.b.owner,
        {
          method: "POST",
          url: `/workspaces/${world.a.workspace.id}/form-process-templates/from-spec`,
          payload: { spec: specForEditTarget("planted by outsider") },
        },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /workspaces/:workspaceId/form-process-templates/from-spec — demo refused", async () => {
      const snap = await snapTemplateCount(world.a.workspace.id);
      await expectAttackRefused403or404(
        world.demo.user,
        {
          method: "POST",
          url: `/workspaces/${world.a.workspace.id}/form-process-templates/from-spec`,
          payload: { spec: specForEditTarget("planted by demo") },
        },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /workspaces/:workspaceId/form-process-templates/from-spec — control: owner keeps access (dry run; create_processes is not a plain-member right)", async () => {
      await controlOwner("create form-process template (dry run)", {
        method: "POST",
        url: `/workspaces/${world.a.workspace.id}/form-process-templates/from-spec`,
        payload: { spec: specForEditTarget("owner dry-run spec"), dryRun: true },
      });
    });
  });

  // ── 4. PATCH /form-process-templates/:templateId/from-spec ───────────────
  describe("PATCH /form-process-templates/:templateId/from-spec", () => {
    it("[form-process.route.ts] PATCH /form-process-templates/:templateId/from-spec — outsider refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused403or404(
        world.b.owner,
        {
          method: "PATCH",
          url: `/form-process-templates/${fx.tplEdit.id}/from-spec`,
          payload: { spec: specForEditTarget("defaced by outsider") },
        },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] PATCH /form-process-templates/:templateId/from-spec — demo refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused403or404(
        world.demo.user,
        {
          method: "PATCH",
          url: `/form-process-templates/${fx.tplEdit.id}/from-spec`,
          payload: { spec: specForEditTarget("defaced by demo") },
        },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] PATCH /form-process-templates/:templateId/from-spec — control: owner and plain member keep access (dry run)", async () => {
      await runControls("update form-process template (dry run)", world, (actor) =>
        fire(actor, {
          method: "PATCH",
          url: `/form-process-templates/${fx.tplEdit.id}/from-spec`,
          payload: { spec: specForEditTarget(`ctrl ${actor.id}`), dryRun: true },
        }),
      );
    });
  });

  // ── 5. POST /form-process-templates/:templateId/publish ──────────────────
  describe("POST /form-process-templates/:templateId/publish", () => {
    it("[form-process.route.ts] POST /form-process-templates/:templateId/publish — outsider refused", async () => {
      const snap = await snapTemplate(fx.tplMain.id);
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "POST", url: `/form-process-templates/${fx.tplMain.id}/publish` },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/publish — demo refused", async () => {
      const snap = await snapTemplate(fx.tplMain.id);
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "POST", url: `/form-process-templates/${fx.tplMain.id}/publish` },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/publish — control: owner keeps access (manage_process_status is not a plain-member right)", async () => {
      await controlOwner("publish form-process template", {
        method: "POST", url: `/form-process-templates/${fx.tplMain.id}/publish`,
      });
    });
  });

  // ── 6. POST /form-process-templates/:templateId/archive ──────────────────
  describe("POST /form-process-templates/:templateId/archive", () => {
    it("[form-process.route.ts] POST /form-process-templates/:templateId/archive — outsider refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "POST", url: `/form-process-templates/${fx.tplEdit.id}/archive` },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/archive — demo refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "POST", url: `/form-process-templates/${fx.tplEdit.id}/archive` },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/archive — control: owner keeps access (manage_process_status is not a plain-member right)", async () => {
      await controlOwner("archive form-process template", {
        method: "POST", url: `/form-process-templates/${fx.tplEdit.id}/archive`,
      });
    });
  });

  // ── 7. PATCH /form-process-templates/:templateId/status ──────────────────
  describe("PATCH /form-process-templates/:templateId/status", () => {
    it("[form-process.route.ts] PATCH /form-process-templates/:templateId/status — outsider refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "PATCH", url: `/form-process-templates/${fx.tplEdit.id}/status`, payload: { status: "PUBLISHED" } },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] PATCH /form-process-templates/:templateId/status — demo refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "PATCH", url: `/form-process-templates/${fx.tplEdit.id}/status`, payload: { status: "PUBLISHED" } },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] PATCH /form-process-templates/:templateId/status — control: owner keeps access (manage_process_status is not a plain-member right)", async () => {
      await controlOwner("set form-process template status", {
        method: "PATCH", url: `/form-process-templates/${fx.tplEdit.id}/status`, payload: { status: "DRAFT" },
      });
    });
  });

  // ── 8. POST /form-process-templates/:templateId/clone ────────────────────
  describe("POST /form-process-templates/:templateId/clone", () => {
    it("[form-process.route.ts] POST /form-process-templates/:templateId/clone — outsider refused", async () => {
      const snap = await snapTemplateCount(world.a.workspace.id);
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "POST", url: `/form-process-templates/${fx.tplEdit.id}/clone`, payload: { name: "stolen copy" } },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/clone — demo refused", async () => {
      const snap = await snapTemplateCount(world.a.workspace.id);
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "POST", url: `/form-process-templates/${fx.tplEdit.id}/clone`, payload: { name: "stolen copy" } },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/clone — control: owner keeps access (create_processes is not a plain-member right)", async () => {
      await controlOwner("clone form-process template", {
        method: "POST", url: `/form-process-templates/${fx.tplEdit.id}/clone`, payload: { name: "owner clone" },
      });
    });
  });

  // ── 9. POST /form-process-templates/:templateId/nodes ────────────────────
  describe("POST /form-process-templates/:templateId/nodes", () => {
    const req = (label: string): Req => ({
      method: "POST",
      url: `/form-process-templates/${fx.tplEdit.id}/nodes`,
      payload: { ref: `atk-${sfx()}`, formId: fx.formA.id, label, ownerResolver: { type: "user", userId: world.b.owner.id } },
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/nodes — outsider refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused(world.b.owner, req("planted by outsider"), aTemplateIds(), snap);
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/nodes — demo refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused(world.demo.user, req("planted by demo"), aTemplateIds(), snap);
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/nodes — control: owner and plain member keep access", async () => {
      await runControls("add form-process template node", world, (actor) =>
        fire(actor, {
          method: "POST",
          url: `/form-process-templates/${fx.tplEdit.id}/nodes`,
          payload: { ref: `ctrl-${actor.id.slice(-6)}`, formId: fx.formA.id, label: "control node", ownerResolver: { type: "user", userId: actor.id } },
        }),
      );
    });
  });

  // ── 10. PATCH /form-process-templates/:templateId/nodes/:nodeRef ─────────
  describe("PATCH /form-process-templates/:templateId/nodes/:nodeRef", () => {
    it("[form-process.route.ts] PATCH /form-process-templates/:templateId/nodes/:nodeRef — outsider refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused(
        world.b.owner,
        { method: "PATCH", url: `/form-process-templates/${fx.tplEdit.id}/nodes/${STAGE_A}`, payload: { label: "defaced" } },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] PATCH /form-process-templates/:templateId/nodes/:nodeRef — demo refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused(
        world.demo.user,
        { method: "PATCH", url: `/form-process-templates/${fx.tplEdit.id}/nodes/${STAGE_A}`, payload: { label: "defaced" } },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] PATCH /form-process-templates/:templateId/nodes/:nodeRef — control: owner and plain member keep access", async () => {
      await runControls("update form-process template node", world, (actor) =>
        fire(actor, {
          method: "PATCH",
          url: `/form-process-templates/${fx.tplEdit.id}/nodes/${STAGE_A}`,
          payload: { description: `seen by ${actor.id}` },
        }),
      );
    });
  });

  // ── 11. DELETE /form-process-templates/:templateId/nodes/:nodeRef ────────
  describe("DELETE /form-process-templates/:templateId/nodes/:nodeRef", () => {
    it("[form-process.route.ts] DELETE /form-process-templates/:templateId/nodes/:nodeRef — outsider refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused(
        world.b.owner,
        { method: "DELETE", url: `/form-process-templates/${fx.tplEdit.id}/nodes/${ORPHAN}` },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] DELETE /form-process-templates/:templateId/nodes/:nodeRef — demo refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused(
        world.demo.user,
        { method: "DELETE", url: `/form-process-templates/${fx.tplEdit.id}/nodes/${ORPHAN}` },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] DELETE /form-process-templates/:templateId/nodes/:nodeRef — control: owner and plain member keep access", async () => {
      await runControls("delete form-process template node", world, (actor) =>
        fire(actor, { method: "DELETE", url: `/form-process-templates/${fx.tplEdit.id}/nodes/${ORPHAN}` }),
      );
    });
  });

  // ── 12. POST /form-process-templates/:templateId/edges ───────────────────
  describe("POST /form-process-templates/:templateId/edges", () => {
    it("[form-process.route.ts] POST /form-process-templates/:templateId/edges — outsider refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused(
        world.b.owner,
        {
          method: "POST",
          url: `/form-process-templates/${fx.tplEdit.id}/edges`,
          payload: { fromRef: TRIGGER, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
        },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/edges — demo refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused(
        world.demo.user,
        {
          method: "POST",
          url: `/form-process-templates/${fx.tplEdit.id}/edges`,
          payload: { fromRef: TRIGGER, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
        },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/edges — control: owner and plain member keep access", async () => {
      await runControls("add form-process template edge", world, (actor) =>
        fire(actor, {
          method: "POST",
          url: `/form-process-templates/${fx.tplEdit.id}/edges`,
          payload: { fromRef: STAGE_A, toRef: ORPHAN, trigger: "on_submit", kind: "forward" },
        }),
      );
    });
  });

  // ── 13. DELETE /form-process-templates/:templateId/edges ─────────────────
  describe("DELETE /form-process-templates/:templateId/edges", () => {
    it("[form-process.route.ts] DELETE /form-process-templates/:templateId/edges — outsider refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused(
        world.b.owner,
        {
          method: "DELETE",
          url: `/form-process-templates/${fx.tplEdit.id}/edges`,
          payload: { fromRef: STAGE_A, toRef: TERMINAL },
        },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] DELETE /form-process-templates/:templateId/edges — demo refused", async () => {
      const snap = await snapTemplate(fx.tplEdit.id);
      await expectAttackRefused(
        world.demo.user,
        {
          method: "DELETE",
          url: `/form-process-templates/${fx.tplEdit.id}/edges`,
          payload: { fromRef: STAGE_A, toRef: TERMINAL },
        },
        aTemplateIds(),
        snap,
      );
    });

    it("[form-process.route.ts] DELETE /form-process-templates/:templateId/edges — control: owner and plain member keep access", async () => {
      await runControls("delete form-process template edge", world, (actor) =>
        fire(actor, {
          method: "DELETE",
          url: `/form-process-templates/${fx.tplEdit.id}/edges`,
          payload: { fromRef: STAGE_A, toRef: TERMINAL },
        }),
      );
    });
  });

  // ── 14. GET /workspaces/:workspaceId/form-process-instances ──────────────
  describe("GET /workspaces/:workspaceId/form-process-instances", () => {
    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-instances` },
        aInstanceIds(),
      );
    });

    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-instances` },
        aInstanceIds(),
      );
    });

    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances — id-mixing leaks nothing (B's workspace + A's template id in the query)", async () => {
      const res = await fire(world.b.owner, {
        method: "GET",
        url: `/workspaces/${world.b.workspace.id}/form-process-instances?templateId=${fx.tplMain.id}`,
      });
      expectNoLeak(res, world.secret, aInstanceIds());
    });

    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances — control: owner and plain member keep access", async () => {
      const { owner } = await runControls("list form-process instances", world, (actor) =>
        fire(actor, { method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-instances` }),
      );
      expect(owner.body).toContain(world.secret);
    });
  });

  // ── 15. GET /workspaces/:workspaceId/form-process-instances/export.csv ───
  describe("GET /workspaces/:workspaceId/form-process-instances/export.csv", () => {
    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances/export.csv — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-instances/export.csv` },
        aInstanceIds(),
      );
    });

    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances/export.csv — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-instances/export.csv` },
        aInstanceIds(),
      );
    });

    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances/export.csv — id-mixing leaks nothing (B's workspace + A's template id in the query)", async () => {
      const res = await fire(world.b.owner, {
        method: "GET",
        url: `/workspaces/${world.b.workspace.id}/form-process-instances/export.csv?templateId=${fx.tplMain.id}`,
      });
      expectNoLeak(res, world.secret, aInstanceIds());
    });

    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances/export.csv — control: owner and plain member keep access", async () => {
      const { owner } = await runControls("export form-process instances csv", world, (actor) =>
        fire(actor, { method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-instances/export.csv` }),
      );
      expect(owner.body).toContain(world.secret);
    });
  });

  // ── 16. GET /me/form-process-instances (self-scoped by design) ───────────
  describe("GET /me/form-process-instances", () => {
    it("[form-process.route.ts] GET /me/form-process-instances — outsider sees none of A (self-scoped: searches A's marker, gets none)", async () => {
      const res = await fire(world.b.owner, {
        method: "GET",
        url: `/me/form-process-instances?search=${encodeURIComponent(world.secret)}`,
      });
      expectNoLeak(res, world.secret, aInstanceIds());
    });

    it("[form-process.route.ts] GET /me/form-process-instances — demo sees none of A (self-scoped)", async () => {
      const res = await fire(world.demo.user, {
        method: "GET",
        url: `/me/form-process-instances?search=${encodeURIComponent(world.secret)}`,
      });
      expectNoLeak(res, world.secret, aInstanceIds());
    });

    it("[form-process.route.ts] GET /me/form-process-instances — control: owner and plain member still see their own workspace's instances", async () => {
      const { owner } = await runControls("cross-workspace instance palette search", world, (actor) =>
        fire(actor, { method: "GET", url: `/me/form-process-instances?search=${encodeURIComponent(world.secret)}` }),
      );
      expect(owner.body).toContain(world.secret); // their own workspace's hit survives
    });
  });

  // ── 17. GET /form-process-instances/:instanceId ──────────────────────────
  describe("GET /form-process-instances/:instanceId", () => {
    it("[form-process.route.ts] GET /form-process-instances/:instanceId — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "GET", url: `/form-process-instances/${fx.instMain.id}` },
        aInstanceIds(),
      );
    });

    it("[form-process.route.ts] GET /form-process-instances/:instanceId — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "GET", url: `/form-process-instances/${fx.instMain.id}` },
        aInstanceIds(),
      );
    });

    it("[form-process.route.ts] GET /form-process-instances/:instanceId — control: owner and plain member keep access", async () => {
      const { owner } = await runControls("get form-process instance", world, (actor) =>
        fire(actor, { method: "GET", url: `/form-process-instances/${fx.instMain.id}` }),
      );
      expect(owner.body).toContain(world.secret);
    });
  });

  // ── 18. POST /form-process-instances/:instanceId/resume ──────────────────
  describe("POST /form-process-instances/:instanceId/resume", () => {
    it("[form-process.route.ts] POST /form-process-instances/:instanceId/resume — outsider refused", async () => {
      const snap = await snapInstance(fx.instResume.id);
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "POST", url: `/form-process-instances/${fx.instResume.id}/resume` },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/resume — demo refused", async () => {
      const snap = await snapInstance(fx.instResume.id);
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "POST", url: `/form-process-instances/${fx.instResume.id}/resume` },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/resume — control: the process owner (who triggered it) keeps access", async () => {
      await controlOwner("resume rejected form-process instance", {
        method: "POST", url: `/form-process-instances/${fx.instResume.id}/resume`,
      });
    });
  });

  // ── 19. PATCH /form-process-instances/:instanceId/working-values ─────────
  describe("PATCH /form-process-instances/:instanceId/working-values", () => {
    it("[form-process.route.ts] PATCH /form-process-instances/:instanceId/working-values — outsider refused", async () => {
      const snap = await snapInstance(fx.instMain.id);
      await expectAttackRefused403or404(
        world.b.owner,
        {
          method: "PATCH",
          url: `/form-process-instances/${fx.instMain.id}/working-values`,
          payload: { values: { [STAGE_A]: { title: "hax" } } },
        },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] PATCH /form-process-instances/:instanceId/working-values — demo refused", async () => {
      const snap = await snapInstance(fx.instMain.id);
      await expectAttackRefused403or404(
        world.demo.user,
        {
          method: "PATCH",
          url: `/form-process-instances/${fx.instMain.id}/working-values`,
          payload: { values: { [STAGE_A]: { title: "hax" } } },
        },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] PATCH /form-process-instances/:instanceId/working-values — control: owner and plain member keep access", async () => {
      await runControls("save working values", world, (actor) =>
        fire(actor, {
          method: "PATCH",
          url: `/form-process-instances/${fx.instMain.id}/working-values`,
          payload: { values: { [STAGE_A]: { title: `saved by ${actor.id}` } } },
        }),
      );
    });

    it("[form-process.route.ts] PATCH /form-process-instances/:instanceId/working-values — control: the assigned participant (no membership) may still act on their step", async () => {
      // instPrefill's STAGE_A is assigned to the external participant (instMain's
      // STAGE_A belongs to a.member — the participant must aim at THEIR step).
      const res = await fire(fx.participant, {
        method: "PATCH",
        url: `/form-process-instances/${fx.instPrefill.id}/working-values`,
        payload: { values: { [STAGE_A]: { title: "participant draft" } } },
      });
      expect(
        res.statusCode,
        `CONTROL FAILED — assigned participant must be able to act on their step, got ${res.statusCode} ${res.body.slice(0, 200)}`,
      ).toBeGreaterThanOrEqual(200);
      expect(res.statusCode).toBeLessThan(300);
    });

    it("[form-process.route.ts] PATCH /form-process-instances/:instanceId/working-values — participant mixing their step with someone else's step is refused", async () => {
      // instActions: STAGE_A → participant, STAGE_B → owner, both active. The
      // participant carve-out covers ONLY steps assigned to them; a payload that
      // also touches the owner's step must be refused whole.
      const snap = await snapInstance(fx.instActions.id);
      await expectAttackRefused(
        fx.participant,
        {
          method: "PATCH",
          url: `/form-process-instances/${fx.instActions.id}/working-values`,
          payload: { values: { [STAGE_A]: { title: "mine" }, [STAGE_B]: { title: "not mine" } } },
        },
        aInstanceIds(),
        snap,
      );
    });
  });

  // ── 20. POST /form-process-instances/:instanceId/actions/:actionType ─────
  describe("POST /form-process-instances/:instanceId/actions/:actionType", () => {
    it("[form-process.route.ts] POST /form-process-instances/:instanceId/actions/:actionType — outsider refused", async () => {
      const snap = await snapInstance(fx.instMain.id);
      await expectAttackRefused403or404(
        world.b.owner,
        {
          method: "POST",
          url: `/form-process-instances/${fx.instMain.id}/actions/cancel`,
          payload: { nodeRef: STAGE_A, reason: "outsider cancel" },
        },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/actions/:actionType — demo refused", async () => {
      const snap = await snapInstance(fx.instMain.id);
      await expectAttackRefused403or404(
        world.demo.user,
        {
          method: "POST",
          url: `/form-process-instances/${fx.instMain.id}/actions/cancel`,
          payload: { nodeRef: STAGE_A, reason: "demo cancel" },
        },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/actions/:actionType — control: owner and plain member keep access (each fires their own stage)", async () => {
      await runControls("fire stage action", world, (actor) =>
        fire(actor, {
          method: "POST",
          url: `/form-process-instances/${fx.instActions.id}/actions/request`,
          payload: { nodeRef: actor.id === world.a.owner.id ? STAGE_B : STAGE_C, values: { title: "ok" } },
        }),
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/actions/:actionType — control: the assigned participant (no membership) may still act on their step", async () => {
      const res = await fire(fx.participant, {
        method: "POST",
        url: `/form-process-instances/${fx.instActions.id}/actions/request`,
        payload: { nodeRef: STAGE_A, values: { title: "participant" } },
      });
      expect(
        res.statusCode,
        `CONTROL FAILED — assigned participant must be able to act on their step, got ${res.statusCode} ${res.body.slice(0, 200)}`,
      ).toBeGreaterThanOrEqual(200);
      expect(res.statusCode).toBeLessThan(300);
    });
  });

  // ── 21. POST /form-process-templates/:templateId/trigger ─────────────────
  describe("POST /form-process-templates/:templateId/trigger", () => {
    it("[form-process.route.ts] POST /form-process-templates/:templateId/trigger — outsider refused", async () => {
      const snap = await snapInstanceCount(world.a.workspace.id);
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "POST", url: `/form-process-templates/${fx.tplMain.id}/trigger`, payload: { values: {} } },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/trigger — demo refused", async () => {
      const snap = await snapInstanceCount(world.a.workspace.id);
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "POST", url: `/form-process-templates/${fx.tplMain.id}/trigger`, payload: { values: {} } },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/trigger — control: owner and plain member keep access", async () => {
      await runControls("trigger form-process instance", world, (actor) =>
        fire(actor, { method: "POST", url: `/form-process-templates/${fx.tplMain.id}/trigger`, payload: { values: {} } }),
      );
    });
  });

  // ── 22. POST /form-process-instances/:instanceId/nodes/:nodeRef/accept-prefills
  describe("POST /form-process-instances/:instanceId/nodes/:nodeRef/accept-prefills", () => {
    it("[form-process.route.ts] POST /form-process-instances/:instanceId/nodes/:nodeRef/accept-prefills — outsider refused", async () => {
      const snap = await snapInstance(fx.instPrefill.id);
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/form-process-instances/${fx.instPrefill.id}/nodes/${STAGE_A}/accept-prefills` },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/nodes/:nodeRef/accept-prefills — demo refused", async () => {
      const snap = await snapInstance(fx.instPrefill.id);
      await expectAttackRefused(
        world.demo.user,
        { method: "POST", url: `/form-process-instances/${fx.instPrefill.id}/nodes/${STAGE_A}/accept-prefills` },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/nodes/:nodeRef/accept-prefills — control: owner and plain member keep access", async () => {
      await runControls("accept prefills", world, () =>
        fire(world.a.owner, { method: "POST", url: `/form-process-instances/${fx.instPrefill.id}/nodes/${STAGE_A}/accept-prefills` }),
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/nodes/:nodeRef/accept-prefills — control: the assigned participant (no membership) may still act on their step", async () => {
      const res = await fire(fx.participant, {
        method: "POST",
        url: `/form-process-instances/${fx.instPrefill.id}/nodes/${STAGE_A}/accept-prefills`,
      });
      expect(
        res.statusCode,
        `CONTROL FAILED — assigned participant must be able to act on their step, got ${res.statusCode} ${res.body.slice(0, 200)}`,
      ).toBeGreaterThanOrEqual(200);
      expect(res.statusCode).toBeLessThan(300);
    });
  });

  // ── 23. POST /form-process-instances/:instanceId/nodes/:nodeRef/submit ───
  describe("POST /form-process-instances/:instanceId/nodes/:nodeRef/submit", () => {
    it("[form-process.route.ts] POST /form-process-instances/:instanceId/nodes/:nodeRef/submit — outsider refused", async () => {
      const snap = await snapInstance(fx.instMain.id);
      await expectAttackRefused(
        world.b.owner,
        {
          method: "POST",
          url: `/form-process-instances/${fx.instMain.id}/nodes/${STAGE_A}/submit`,
          payload: { submissionId: "atk-1", values: { title: "hax" } },
        },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/nodes/:nodeRef/submit — demo refused", async () => {
      const snap = await snapInstance(fx.instMain.id);
      await expectAttackRefused(
        world.demo.user,
        {
          method: "POST",
          url: `/form-process-instances/${fx.instMain.id}/nodes/${STAGE_A}/submit`,
          payload: { submissionId: "atk-2", values: { title: "hax" } },
        },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/nodes/:nodeRef/submit — control: owner and plain member keep access (staged through the terminal node)", async () => {
      await runControls("submit process step", world, (actor) =>
        fire(actor, {
          method: "POST",
          url: `/form-process-instances/${fx.instSubmit.id}/nodes/${actor.id === world.a.owner.id ? STAGE_A : TERMINAL}/submit`,
          payload: { submissionId: `ctrl-${actor.id.slice(-6)}`, values: { title: "ok" } },
        }),
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/nodes/:nodeRef/submit — control: the assigned participant (no membership) may still act on their step", async () => {
      const res = await fire(fx.participant, {
        method: "POST",
        url: `/form-process-instances/${fx.instSubmitPart.id}/nodes/${STAGE_A}/submit`,
        payload: { submissionId: "ctrl-participant", values: { title: "participant" } },
      });
      expect(
        res.statusCode,
        `CONTROL FAILED — assigned participant must be able to act on their step, got ${res.statusCode} ${res.body.slice(0, 200)}`,
      ).toBeGreaterThanOrEqual(200);
      expect(res.statusCode).toBeLessThan(300);
    });
  });

  // ── 24. POST /form-process-instances/:instanceId/reject ──────────────────
  describe("POST /form-process-instances/:instanceId/reject", () => {
    it("[form-process.route.ts] POST /form-process-instances/:instanceId/reject — outsider refused", async () => {
      const snap = await snapInstance(fx.instMain.id);
      await expectAttackRefused(
        world.b.owner,
        {
          method: "POST",
          url: `/form-process-instances/${fx.instMain.id}/reject`,
          payload: { fromNodeRef: STAGE_A, toNodeRef: TRIGGER, comment: "outsider reject" },
        },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/reject — demo refused", async () => {
      const snap = await snapInstance(fx.instMain.id);
      await expectAttackRefused(
        world.demo.user,
        {
          method: "POST",
          url: `/form-process-instances/${fx.instMain.id}/reject`,
          payload: { fromNodeRef: STAGE_A, toNodeRef: TRIGGER, comment: "demo reject" },
        },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/reject — control: owner and plain member keep access (one instance each)", async () => {
      await runControls("reject process step", world, (actor) =>
        fire(actor, {
          method: "POST",
          url: `/form-process-instances/${actor.id === world.a.owner.id ? fx.instRejectOwner.id : fx.instRejectMember.id}/reject`,
          payload: { fromNodeRef: STAGE_A, toNodeRef: TRIGGER, comment: "control reject" },
        }),
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/reject — control: the assigned participant (no membership) may still act on their step", async () => {
      const res = await fire(fx.participant, {
        method: "POST",
        url: `/form-process-instances/${fx.instRejectPart.id}/reject`,
        payload: { fromNodeRef: STAGE_A, toNodeRef: TRIGGER, comment: "participant reject" },
      });
      expect(
        res.statusCode,
        `CONTROL FAILED — assigned participant must be able to act on their step, got ${res.statusCode} ${res.body.slice(0, 200)}`,
      ).toBeGreaterThanOrEqual(200);
      expect(res.statusCode).toBeLessThan(300);
    });
  });

  // ── 25. POST /form-process-instances/:instanceId/cancel ──────────────────
  describe("POST /form-process-instances/:instanceId/cancel", () => {
    it("[form-process.route.ts] POST /form-process-instances/:instanceId/cancel — outsider refused", async () => {
      const snap = await snapInstance(fx.instMain.id);
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/form-process-instances/${fx.instMain.id}/cancel` },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/cancel — demo refused", async () => {
      const snap = await snapInstance(fx.instMain.id);
      await expectAttackRefused(
        world.demo.user,
        { method: "POST", url: `/form-process-instances/${fx.instMain.id}/cancel` },
        aInstanceIds(),
        snap,
      );
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/cancel — control: owner keeps access (manage_process_status is not a plain-member right)", async () => {
      await controlOwner("cancel form-process instance", {
        method: "POST", url: `/form-process-instances/${fx.instCancel.id}/cancel`,
      });
    });
  });

  // ── 26. POST /form-process-templates/:templateId/simulate ────────────────
  describe("POST /form-process-templates/:templateId/simulate", () => {
    it("[form-process.route.ts] POST /form-process-templates/:templateId/simulate — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/form-process-templates/${fx.tplMain.id}/simulate`, payload: { steps: [] } },
        aTemplateIds(),
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/simulate — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "POST", url: `/form-process-templates/${fx.tplMain.id}/simulate`, payload: { steps: [] } },
        aTemplateIds(),
      );
    });

    it("[form-process.route.ts] POST /form-process-templates/:templateId/simulate — control: owner and plain member keep access", async () => {
      await runControls("simulate form-process template", world, (actor) =>
        fire(actor, { method: "POST", url: `/form-process-templates/${fx.tplMain.id}/simulate`, payload: { steps: [] } }),
      );
    });
  });

  // ── 27. GET /workspaces/:workspaceId/form-process-instances/:instanceId/document.pdf
  describe("GET /workspaces/:workspaceId/form-process-instances/:instanceId/document.pdf", () => {
    // NOTE: controls are n/a in this environment — the route's happy path
    // spawns a headless Chromium and navigates to the web container, neither
    // of which exists in API unit tests (documented in the task report).
    it(
      "[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances/:instanceId/document.pdf — outsider refused",
      { timeout: 120_000 },
      async () => {
        await expectAttackRefused(
          world.b.owner,
          { method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-instances/${fx.instMain.id}/document.pdf` },
          aInstanceIds(),
        );
      },
    );

    it(
      "[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances/:instanceId/document.pdf — demo refused",
      { timeout: 120_000 },
      async () => {
        await expectAttackRefused(
          world.demo.user,
          { method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-instances/${fx.instMain.id}/document.pdf` },
          aInstanceIds(),
        );
      },
    );

    it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances/:instanceId/document.pdf — id-mixing refused (B's workspace id + A's instance id)", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "GET", url: `/workspaces/${world.b.workspace.id}/form-process-instances/${fx.instMain.id}/document.pdf` },
        aInstanceIds(),
      );
    });
  });

  // ── 28. POST /form-process-instances/:instanceId/comments ────────────────
  describe("POST /form-process-instances/:instanceId/comments", () => {
    const req = (text: string): Req => ({
      method: "POST",
      url: `/form-process-instances/${fx.instMain.id}/comments`,
      payload: { content: { type: "doc", content: [{ type: "text", text }] } },
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/comments — outsider refused", async () => {
      const snap = await snapCommentCount(fx.instMain.id);
      await expectAttackRefused(world.b.owner, req("planted by outsider"), aInstanceIds(), snap);
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/comments — demo refused", async () => {
      const snap = await snapCommentCount(fx.instMain.id);
      await expectAttackRefused(world.demo.user, req("planted by demo"), aInstanceIds(), snap);
    });

    it("[form-process.route.ts] POST /form-process-instances/:instanceId/comments — control: owner and plain member keep access", async () => {
      await runControls("comment on form-process instance", world, (actor) =>
        fire(actor, req(`control comment by ${actor.id}`)),
      );
    });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// process-attachments.route.ts — 2 routes
// ═════════════════════════════════════════════════════════════════════════════

describe("process-attachments.route.ts — cross-workspace access", () => {
  describe("GET /form-process-instances/:instanceId/attachments", () => {
    it("[process-attachments.route.ts] GET /form-process-instances/:instanceId/attachments — outsider refused", async () => {
      await expectAttackRefused(
        world.b.owner,
        { method: "GET", url: `/form-process-instances/${fx.instMain.id}/attachments` },
        aInstanceIds(),
      );
    });

    it("[process-attachments.route.ts] GET /form-process-instances/:instanceId/attachments — demo refused", async () => {
      await expectAttackRefused(
        world.demo.user,
        { method: "GET", url: `/form-process-instances/${fx.instMain.id}/attachments` },
        aInstanceIds(),
      );
    });

    it("[process-attachments.route.ts] GET /form-process-instances/:instanceId/attachments — control: owner and plain member keep access", async () => {
      const { owner } = await runControls("list instance attachments", world, (actor) =>
        fire(actor, { method: "GET", url: `/form-process-instances/${fx.instMain.id}/attachments` }),
      );
      expect(owner.body).toContain(world.secret);
    });
  });

  describe("POST /form-process-instances/:instanceId/attachments", () => {
    it("[process-attachments.route.ts] POST /form-process-instances/:instanceId/attachments — outsider refused", async () => {
      const snap = await snapAttachmentCount(fx.instMain.id);
      await expectAttackRefused(
        world.b.owner,
        { method: "POST", url: `/form-process-instances/${fx.instMain.id}/attachments`, payload: attachmentPostBody("outsider.txt") },
        aInstanceIds(),
        snap,
      );
    });

    it("[process-attachments.route.ts] POST /form-process-instances/:instanceId/attachments — demo refused", async () => {
      const snap = await snapAttachmentCount(fx.instMain.id);
      await expectAttackRefused(
        world.demo.user,
        { method: "POST", url: `/form-process-instances/${fx.instMain.id}/attachments`, payload: attachmentPostBody("demo.txt") },
        aInstanceIds(),
        snap,
      );
    });

    it("[process-attachments.route.ts] POST /form-process-instances/:instanceId/attachments — control: owner and plain member keep access", async () => {
      await runControls("append instance attachment event", world, (actor) =>
        fire(actor, {
          method: "POST",
          url: `/form-process-instances/${fx.instMain.id}/attachments`,
          payload: attachmentPostBody(`control-${actor.id.slice(-6)}.txt`),
        }),
      );
    });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// process-checklists.route.ts — 9 routes
// ═════════════════════════════════════════════════════════════════════════════

describe("process-checklists.route.ts — cross-workspace access", () => {
  // ── GET /workspaces/:workspaceId/process-checklists ──────────────────────
  describe("GET /workspaces/:workspaceId/process-checklists", () => {
    it("[process-checklists.route.ts] GET /workspaces/:workspaceId/process-checklists — outsider refused", async () => {
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/process-checklists` },
        aChecklistIds(),
      );
    });

    it("[process-checklists.route.ts] GET /workspaces/:workspaceId/process-checklists — demo refused", async () => {
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/process-checklists` },
        aChecklistIds(),
      );
    });

    it("[process-checklists.route.ts] GET /workspaces/:workspaceId/process-checklists — control: owner and plain member keep access", async () => {
      const { owner } = await runControls("list process checklists", world, (actor) =>
        fire(actor, { method: "GET", url: `/workspaces/${world.a.workspace.id}/process-checklists` }),
      );
      expect(owner.body).toContain(world.secret);
    });
  });

  // ── POST /workspaces/:workspaceId/process-checklists ─────────────────────
  describe("POST /workspaces/:workspaceId/process-checklists", () => {
    it("[process-checklists.route.ts] POST /workspaces/:workspaceId/process-checklists — outsider refused", async () => {
      const snap = await snapChecklistCount(world.a.workspace.id);
      await expectAttackRefused403or404(
        world.b.owner,
        {
          method: "POST",
          url: `/workspaces/${world.a.workspace.id}/process-checklists`,
          payload: { name: "planted by outsider", items: [{ clientId: "i1", title: "one" }] },
        },
        aChecklistIds(),
        snap,
      );
    });

    it("[process-checklists.route.ts] POST /workspaces/:workspaceId/process-checklists — demo refused", async () => {
      const snap = await snapChecklistCount(world.a.workspace.id);
      await expectAttackRefused403or404(
        world.demo.user,
        {
          method: "POST",
          url: `/workspaces/${world.a.workspace.id}/process-checklists`,
          payload: { name: "planted by demo", items: [{ clientId: "i1", title: "one" }] },
        },
        aChecklistIds(),
        snap,
      );
    });

    it("[process-checklists.route.ts] POST /workspaces/:workspaceId/process-checklists — control: owner keeps access (the stricter existing admin/owner rule wins)", async () => {
      await controlOwner("create process checklist", {
        method: "POST",
        url: `/workspaces/${world.a.workspace.id}/process-checklists`,
        payload: { name: "owner checklist", items: [{ clientId: "i1", title: "one" }] },
      });
    });
  });

  // ── GET /process-checklists/:templateId ──────────────────────────────────
  describe("GET /process-checklists/:templateId", () => {
    it("[process-checklists.route.ts] GET /process-checklists/:templateId — outsider refused", async () => {
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "GET", url: `/process-checklists/${fx.clA.id}` },
        aChecklistIds(),
      );
    });

    it("[process-checklists.route.ts] GET /process-checklists/:templateId — demo refused", async () => {
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "GET", url: `/process-checklists/${fx.clA.id}` },
        aChecklistIds(),
      );
    });

    it("[process-checklists.route.ts] GET /process-checklists/:templateId — control: owner and plain member keep access", async () => {
      const { owner } = await runControls("get process checklist", world, (actor) =>
        fire(actor, { method: "GET", url: `/process-checklists/${fx.clA.id}` }),
      );
      expect(owner.body).toContain(world.secret);
    });
  });

  // ── PATCH /process-checklists/:templateId ────────────────────────────────
  describe("PATCH /process-checklists/:templateId", () => {
    it("[process-checklists.route.ts] PATCH /process-checklists/:templateId — outsider refused", async () => {
      const snap = await snapChecklistRow(fx.clA.id);
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "PATCH", url: `/process-checklists/${fx.clA.id}`, payload: { name: "defaced" } },
        aChecklistIds(),
        snap,
      );
    });

    it("[process-checklists.route.ts] PATCH /process-checklists/:templateId — demo refused", async () => {
      const snap = await snapChecklistRow(fx.clA.id);
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "PATCH", url: `/process-checklists/${fx.clA.id}`, payload: { name: "defaced" } },
        aChecklistIds(),
        snap,
      );
    });

    it("[process-checklists.route.ts] PATCH /process-checklists/:templateId — control: owner keeps access (the stricter existing admin/owner rule wins)", async () => {
      await controlOwner("update process checklist", {
        method: "PATCH", url: `/process-checklists/${fx.clA.id}`, payload: { name: "owner rename" },
      });
    });
  });

  // ── DELETE /process-checklists/:templateId ───────────────────────────────
  describe("DELETE /process-checklists/:templateId", () => {
    it("[process-checklists.route.ts] DELETE /process-checklists/:templateId — outsider refused", async () => {
      const snap = await snapChecklistRow(fx.clA.id);
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "DELETE", url: `/process-checklists/${fx.clA.id}` },
        aChecklistIds(),
        snap,
      );
    });

    it("[process-checklists.route.ts] DELETE /process-checklists/:templateId — demo refused", async () => {
      const snap = await snapChecklistRow(fx.clA.id);
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "DELETE", url: `/process-checklists/${fx.clA.id}` },
        aChecklistIds(),
        snap,
      );
    });

    it("[process-checklists.route.ts] DELETE /process-checklists/:templateId — control: owner keeps access (the stricter existing admin/owner rule wins)", async () => {
      await controlOwner("delete process checklist", {
        method: "DELETE", url: `/process-checklists/${fx.clDelete.id}`,
      });
    });
  });

  // ── POST /process-checklists/:templateId/runs ────────────────────────────
  describe("POST /process-checklists/:templateId/runs", () => {
    it("[process-checklists.route.ts] POST /process-checklists/:templateId/runs — outsider refused", async () => {
      const snap = await snapRunCount(world.a.workspace.id);
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "POST", url: `/process-checklists/${fx.clA.id}/runs`, payload: {} },
        aChecklistIds(),
        snap,
      );
    });

    it("[process-checklists.route.ts] POST /process-checklists/:templateId/runs — demo refused", async () => {
      const snap = await snapRunCount(world.a.workspace.id);
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "POST", url: `/process-checklists/${fx.clA.id}/runs`, payload: {} },
        aChecklistIds(),
        snap,
      );
    });

    it("[process-checklists.route.ts] POST /process-checklists/:templateId/runs — id-mixing refused (B's own checklist template + A's instance id in the body)", async () => {
      const snap = await snapRunsOnInstance(fx.instMain.id);
      await expectAttackRefused(
        world.b.owner,
        {
          method: "POST",
          url: `/process-checklists/${fx.clB.id}/runs`,
          payload: { sourceFormProcessInstanceId: fx.instMain.id, sourceNodeRef: STAGE_A },
        },
        aInstanceIds(),
        snap,
      );
    });

    it("[process-checklists.route.ts] POST /process-checklists/:templateId/runs — control: owner and plain member keep access", async () => {
      await runControls("start checklist run", world, (actor) =>
        fire(actor, { method: "POST", url: `/process-checklists/${fx.clA.id}/runs`, payload: {} }),
      );
    });
  });

  // ── GET /workspaces/:workspaceId/process-checklist-runs ──────────────────
  describe("GET /workspaces/:workspaceId/process-checklist-runs", () => {
    it("[process-checklists.route.ts] GET /workspaces/:workspaceId/process-checklist-runs — outsider refused", async () => {
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/process-checklist-runs` },
        aChecklistIds(),
      );
    });

    it("[process-checklists.route.ts] GET /workspaces/:workspaceId/process-checklist-runs — demo refused", async () => {
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "GET", url: `/workspaces/${world.a.workspace.id}/process-checklist-runs` },
        aChecklistIds(),
      );
    });

    it("[process-checklists.route.ts] GET /workspaces/:workspaceId/process-checklist-runs — control: owner and plain member keep access", async () => {
      const { owner } = await runControls("list checklist runs", world, (actor) =>
        fire(actor, { method: "GET", url: `/workspaces/${world.a.workspace.id}/process-checklist-runs` }),
      );
      expect(owner.body).toContain(world.secret);
    });
  });

  // ── GET /process-checklist-runs/:runId ───────────────────────────────────
  describe("GET /process-checklist-runs/:runId", () => {
    it("[process-checklists.route.ts] GET /process-checklist-runs/:runId — outsider refused", async () => {
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "GET", url: `/process-checklist-runs/${fx.runA.id}` },
        aChecklistIds(),
      );
    });

    it("[process-checklists.route.ts] GET /process-checklist-runs/:runId — demo refused", async () => {
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "GET", url: `/process-checklist-runs/${fx.runA.id}` },
        aChecklistIds(),
      );
    });

    it("[process-checklists.route.ts] GET /process-checklist-runs/:runId — control: owner and plain member keep access", async () => {
      await runControls("get checklist run", world, (actor) =>
        fire(actor, { method: "GET", url: `/process-checklist-runs/${fx.runA.id}` }),
      );
    });
  });

  // ── PATCH /process-checklist-run-items/:runItemId/status ─────────────────
  describe("PATCH /process-checklist-run-items/:runItemId/status", () => {
    it("[process-checklists.route.ts] PATCH /process-checklist-run-items/:runItemId/status — outsider refused", async () => {
      const snap = await snapRunItem(fx.runItemA.id);
      await expectAttackRefused403or404(
        world.b.owner,
        { method: "PATCH", url: `/process-checklist-run-items/${fx.runItemA.id}/status`, payload: { status: "completed" } },
        aChecklistIds(),
        snap,
      );
    });

    it("[process-checklists.route.ts] PATCH /process-checklist-run-items/:runItemId/status — demo refused", async () => {
      const snap = await snapRunItem(fx.runItemA.id);
      await expectAttackRefused403or404(
        world.demo.user,
        { method: "PATCH", url: `/process-checklist-run-items/${fx.runItemA.id}/status`, payload: { status: "completed" } },
        aChecklistIds(),
        snap,
      );
    });

    it("[process-checklists.route.ts] PATCH /process-checklist-run-items/:runItemId/status — control: owner and plain member keep access", async () => {
      await runControls("set checklist run item status", world, (actor) =>
        fire(actor, {
          method: "PATCH",
          url: `/process-checklist-run-items/${fx.runItemA.id}/status`,
          payload: { status: "in_progress" },
        }),
      );
    });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// Rights (§2a) — guests and members whose role lacks edit_processes
// ═════════════════════════════════════════════════════════════════════════════

describe("rights — a guest and a member without edit_processes are refused with 403", () => {
  // ── read = view_processes (guest lacks it; the limited member keeps it) ──
  it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-templates — guest read forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-templates`,
    });
  });

  it("[form-process.route.ts] GET /form-process-templates/:templateId — guest read forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "GET", url: `/form-process-templates/${fx.tplMain.id}`,
    });
  });

  it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances — guest read forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-instances`,
    });
  });

  it("[form-process.route.ts] GET /workspaces/:workspaceId/form-process-instances/export.csv — guest read forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "GET", url: `/workspaces/${world.a.workspace.id}/form-process-instances/export.csv`,
    });
  });

  it("[form-process.route.ts] GET /form-process-instances/:instanceId — guest read forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "GET", url: `/form-process-instances/${fx.instMain.id}`,
    });
  });

  it("[process-attachments.route.ts] GET /form-process-instances/:instanceId/attachments — guest read forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "GET", url: `/form-process-instances/${fx.instMain.id}/attachments`,
    });
  });

  it("[process-checklists.route.ts] GET /workspaces/:workspaceId/process-checklists — guest read forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "GET", url: `/workspaces/${world.a.workspace.id}/process-checklists`,
    });
  });

  it("[process-checklists.route.ts] GET /process-checklists/:templateId — guest read forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "GET", url: `/process-checklists/${fx.clA.id}`,
    });
  });

  it("[process-checklists.route.ts] GET /workspaces/:workspaceId/process-checklist-runs — guest read forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "GET", url: `/workspaces/${world.a.workspace.id}/process-checklist-runs`,
    });
  });

  it("[process-checklists.route.ts] GET /process-checklist-runs/:runId — guest read forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "GET", url: `/process-checklist-runs/${fx.runA.id}`,
    });
  });

  // ── write = edit_processes (guest lacks it; the limited member lacks it) ─
  it("[form-process.route.ts] PATCH /form-process-templates/:templateId/from-spec — limited write forbidden", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "PATCH", url: `/form-process-templates/${fx.tplEdit.id}/from-spec`,
      payload: { spec: specForEditTarget("limited rename"), dryRun: true },
    });
  });

  it("[form-process.route.ts] POST /form-process-templates/:templateId/nodes — guest write forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST",
      url: `/form-process-templates/${fx.tplEdit.id}/nodes`,
      payload: { ref: "g-node", formId: fx.formA.id, label: "guest node", ownerResolver: { type: "user", userId: world.a.guest.id } },
    });
  });

  it("[form-process.route.ts] POST /form-process-templates/:templateId/nodes — limited write forbidden", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "POST",
      url: `/form-process-templates/${fx.tplEdit.id}/nodes`,
      payload: { ref: "l-node", formId: fx.formA.id, label: "limited node", ownerResolver: { type: "user", userId: world.a.limited.id } },
    });
  });

  it("[form-process.route.ts] PATCH /form-process-templates/:templateId/nodes/:nodeRef — guest write forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "PATCH", url: `/form-process-templates/${fx.tplEdit.id}/nodes/${STAGE_A}`, payload: { label: "defaced" },
    });
  });

  it("[form-process.route.ts] PATCH /form-process-templates/:templateId/nodes/:nodeRef — limited write forbidden", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "PATCH", url: `/form-process-templates/${fx.tplEdit.id}/nodes/${STAGE_A}`, payload: { label: "defaced" },
    });
  });

  it("[form-process.route.ts] DELETE /form-process-templates/:templateId/nodes/:nodeRef — guest write forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "DELETE", url: `/form-process-templates/${fx.tplEdit.id}/nodes/${ORPHAN}`,
    });
  });

  it("[form-process.route.ts] DELETE /form-process-templates/:templateId/nodes/:nodeRef — limited write forbidden", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "DELETE", url: `/form-process-templates/${fx.tplEdit.id}/nodes/${ORPHAN}`,
    });
  });

  it("[form-process.route.ts] POST /form-process-templates/:templateId/edges — guest write forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST",
      url: `/form-process-templates/${fx.tplEdit.id}/edges`,
      payload: { fromRef: TRIGGER, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
    });
  });

  it("[form-process.route.ts] POST /form-process-templates/:templateId/edges — limited write forbidden", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "POST",
      url: `/form-process-templates/${fx.tplEdit.id}/edges`,
      payload: { fromRef: TRIGGER, toRef: TERMINAL, trigger: "on_submit", kind: "forward" },
    });
  });

  it("[form-process.route.ts] DELETE /form-process-templates/:templateId/edges — guest write forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "DELETE", url: `/form-process-templates/${fx.tplEdit.id}/edges`, payload: { fromRef: STAGE_A, toRef: TERMINAL },
    });
  });

  it("[form-process.route.ts] DELETE /form-process-templates/:templateId/edges — limited write forbidden", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "DELETE", url: `/form-process-templates/${fx.tplEdit.id}/edges`, payload: { fromRef: STAGE_A, toRef: TERMINAL },
    });
  });

  it("[form-process.route.ts] POST /form-process-instances/:instanceId/comments — guest write forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST",
      url: `/form-process-instances/${fx.instMain.id}/comments`,
      payload: { content: { type: "doc", content: [{ type: "text", text: "guest comment" }] } },
    });
  });

  it("[process-attachments.route.ts] POST /form-process-instances/:instanceId/attachments — guest write forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST", url: `/form-process-instances/${fx.instMain.id}/attachments`, payload: attachmentPostBody("guest.txt"),
    });
  });

  it("[process-attachments.route.ts] POST /form-process-instances/:instanceId/attachments — limited write forbidden", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "POST", url: `/form-process-instances/${fx.instMain.id}/attachments`, payload: attachmentPostBody("limited.txt"),
    });
  });

  // Notes and files belong to the run and its steps, not to "Edit Processes" (spec 088).
  it("[form-process.route.ts] POST /form-process-instances/:instanceId/comments — whoever may open the run may write a note", async () => {
    const res = await fire(world.a.limited, {
      method: "POST",
      url: `/form-process-instances/${fx.instMain.id}/comments`,
      payload: { content: { type: "doc", content: [{ type: "text", text: "limited comment" }] } },
    });
    expect(res.statusCode, res.body).toBe(201);
  });

  it("[process-attachments.route.ts] POST /form-process-instances/:instanceId/attachments — only on a step the person may act on", async () => {
    const add = (user: UserRow, instanceId: string) =>
      fire(user, { method: "POST", url: `/form-process-instances/${instanceId}/attachments`, payload: attachmentPostBody("step.txt") });
    const others = await prisma.formProcessInstance.findUniqueOrThrow({ where: { id: fx.instRejectOwner.id } });
    const count = (instanceId: string) => prisma.processAttachmentEvent.count({ where: { instanceId } });

    expectForbidden(await add(world.a.member, others.id));
    expect(await count(others.id)).toBe(0);

    // The step is given to the person whose role does not include editing processes.
    await prisma.formProcessInstance.update({
      where: { id: others.id },
      data: { nodeStates: json([stateTrigger(world.a.owner.id), stateActive(STAGE_A, world.a.limited.id), statePending(TERMINAL)]) },
    });
    const own = await add(world.a.limited, others.id);
    expect(own.statusCode, own.body).toBe(201);
  });

  it("[form-process.route.ts] POST /form-process-templates/:templateId/simulate — guest forbidden, member not", async () => {
    const req: Req = { method: "POST", url: `/form-process-templates/${fx.tplMain.id}/simulate`, payload: { steps: [] } };
    await expectRightsForbidden(world.a.guest, req);
    expect((await fire(world.a.member, req)).statusCode).toBeLessThan(400);
  });

  // ── create = create_processes (neither guest nor limited member has it) ──
  it("[form-process.route.ts] POST /workspaces/:workspaceId/form-process-templates/from-spec — guest create forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST",
      url: `/workspaces/${world.a.workspace.id}/form-process-templates/from-spec`,
      payload: { spec: specForEditTarget("guest spec"), dryRun: true },
    });
  });

  it("[form-process.route.ts] POST /workspaces/:workspaceId/form-process-templates/from-spec — limited create forbidden", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "POST",
      url: `/workspaces/${world.a.workspace.id}/form-process-templates/from-spec`,
      payload: { spec: specForEditTarget("limited spec"), dryRun: true },
    });
  });

  it("[form-process.route.ts] POST /form-process-templates/:templateId/clone — guest create forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST", url: `/form-process-templates/${fx.tplEdit.id}/clone`, payload: { name: "guest copy" },
    });
  });

  // ── status management = manage_process_status (neither has it) ───────────
  it("[form-process.route.ts] POST /form-process-templates/:templateId/publish — guest forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST", url: `/form-process-templates/${fx.tplMain.id}/publish`,
    });
  });

  it("[form-process.route.ts] POST /form-process-templates/:templateId/archive — guest forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST", url: `/form-process-templates/${fx.tplEdit.id}/archive`,
    });
  });

  it("[form-process.route.ts] PATCH /form-process-templates/:templateId/status — guest forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "PATCH", url: `/form-process-templates/${fx.tplEdit.id}/status`, payload: { status: "PUBLISHED" },
    });
  });

  it("[form-process.route.ts] POST /form-process-instances/:instanceId/cancel — guest forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST", url: `/form-process-instances/${fx.instMain.id}/cancel`,
    });
  });

  it("[form-process.route.ts] POST /form-process-instances/:instanceId/cancel — limited forbidden (Member has no manage_process_status)", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "POST", url: `/form-process-instances/${fx.instMain.id}/cancel`,
    });
  });

  // ── start = trigger_processes (guest lacks it; the limited member keeps it)
  it("[form-process.route.ts] POST /form-process-templates/:templateId/trigger — guest forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST", url: `/form-process-templates/${fx.tplMain.id}/trigger`, payload: { values: {} },
    });
  });

  it("[process-checklists.route.ts] POST /process-checklists/:templateId/runs — guest start forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST", url: `/process-checklists/${fx.clA.id}/runs`, payload: {},
    });
  });

  // ── checklist writes under the stricter existing admin/owner rule ────────
  it("[process-checklists.route.ts] POST /workspaces/:workspaceId/process-checklists — guest write forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "POST",
      url: `/workspaces/${world.a.workspace.id}/process-checklists`,
      payload: { name: "guest checklist", items: [{ clientId: "i1", title: "one" }] },
    });
  });

  it("[process-checklists.route.ts] POST /workspaces/:workspaceId/process-checklists — limited write forbidden", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "POST",
      url: `/workspaces/${world.a.workspace.id}/process-checklists`,
      payload: { name: "limited checklist", items: [{ clientId: "i1", title: "one" }] },
    });
  });

  it("[process-checklists.route.ts] PATCH /process-checklists/:templateId — guest write forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "PATCH", url: `/process-checklists/${fx.clA.id}`, payload: { name: "guest rename" },
    });
  });

  it("[process-checklists.route.ts] PATCH /process-checklists/:templateId — limited write forbidden", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "PATCH", url: `/process-checklists/${fx.clA.id}`, payload: { name: "limited rename" },
    });
  });

  it("[process-checklists.route.ts] DELETE /process-checklists/:templateId — guest write forbidden", async () => {
    await expectRightsForbidden(world.a.guest, {
      method: "DELETE", url: `/process-checklists/${fx.clA.id}`,
    });
  });

  it("[process-checklists.route.ts] DELETE /process-checklists/:templateId — limited write forbidden", async () => {
    await expectRightsForbidden(world.a.limited, {
      method: "DELETE", url: `/process-checklists/${fx.clA.id}`,
    });
  });
});

// ═════════════════════════════════════════════════════════════════════════════
// The participant carve-out is for people who were never members, not for
// people who were shut out (review round on T041–T043): a deactivated member
// (isActive false) or a member of a soft-deleted workspace gets the same 404
// as a stranger, even on the step assigned to them.
// ═════════════════════════════════════════════════════════════════════════════

describe("shut-out members — deactivated membership acts as a stranger on their own step", () => {
  it("[form-process.route.ts] PATCH /form-process-instances/:instanceId/working-values — deactivated member refused on their own step", async () => {
    await prisma.workspaceMember.update({
      where: {
        workspaceId_userId: { workspaceId: world.a.workspace.id, userId: world.a.member.id },
      },
      data: { isActive: false },
    });
    const snap = await snapInstance(fx.instMain.id);
    await expectAttackRefused(
      world.a.member,
      {
        method: "PATCH",
        url: `/form-process-instances/${fx.instMain.id}/working-values`,
        payload: { values: { [STAGE_A]: { title: "still here" } } },
      },
      aInstanceIds(),
      snap,
    );
  });

  it("[form-process.route.ts] POST /form-process-instances/:instanceId/nodes/:nodeRef/submit — deactivated member refused on their own step", async () => {
    await prisma.workspaceMember.update({
      where: {
        workspaceId_userId: { workspaceId: world.a.workspace.id, userId: world.a.member.id },
      },
      data: { isActive: false },
    });
    const snap = await snapInstance(fx.instMain.id);
    await expectAttackRefused(
      world.a.member,
      {
        method: "POST",
        url: `/form-process-instances/${fx.instMain.id}/nodes/${STAGE_A}/submit`,
        payload: { submissionId: "deactivated-1", values: { title: "still here" } },
      },
      aInstanceIds(),
      snap,
    );
  });
});
