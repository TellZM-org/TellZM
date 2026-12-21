import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { BUILT_IN_ROLE_DEFAULTS } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { requireStageActor, submitStep, rejectStep, applyAction } from "../engine.service.js";
import { setRunItemStatus } from "../../process-checklist.service.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import type { TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";

/**
 * Spec 078 T209 (owner decision 2026-12-11) — `act_on_process_stages` is a
 * scoped capability. Until now any scope other than "none" opened every step
 * of the workspace. Enforced here:
 *
 *   workspace — any step.
 *   team      — a step that is the caller's own or a teammate's.
 *   own       — a step that is the caller's own.
 *
 * A step belongs to its assignee; an unassigned step belongs to the person
 * who started the instance (or the checklist run). Workspace owners and
 * admins are not limited by scope.
 *
 * The world: A's owner (OWNER); A's plain member (built-in Member role:
 * scope "own"); A's guest (built-in Guest role: scope "own"); and A's team
 * lead — the harness's "limited" user moved onto the built-in Team Leader role
 * (scope "team"). The lead and the plain member share a team; the owner and
 * the guest are in no team.
 */

const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;
const sfx = (): string => Math.random().toString(36).slice(2, 9);
const STAGE = "stageA";

type Fx = { world: TwoWorkspaceWorld; templateId: string; recordId: string };

async function seed(): Promise<Fx> {
  const world = await seedTwoWorkspaces();
  const { a } = world;
  const leadRole = await prisma.workspaceRole.findUniqueOrThrow({
    where: {
      workspaceId_name: { workspaceId: a.workspace.id, name: BUILT_IN_ROLE_DEFAULTS.TEAM_LEADER.name },
    },
  });
  await prisma.workspaceMember.update({
    where: { workspaceId_userId: { workspaceId: a.workspace.id, userId: a.limited.id } },
    data: { roleId: leadRole.id },
  });
  const team = await prisma.team.create({ data: { workspaceId: a.workspace.id, name: `team-${sfx()}` } });
  await prisma.teamMember.createMany({
    data: [
      { teamId: team.id, userId: a.member.id },
      { teamId: team.id, userId: a.limited.id },
    ],
  });
  const table = await prisma.baseTable.create({
    data: { workspaceId: a.workspace.id, name: "master", createdById: a.owner.id },
  });
  const record = await prisma.baseRecord.create({
    data: { tableId: table.id, createdById: a.owner.id, values: json({}) },
  });
  const form = await prisma.form.create({
    data: {
      workspaceId: a.workspace.id,
      slug: `fp-${sfx()}`,
      name: "trigger form",
      tableId: table.id,
      fields: json([{ key: "title", type: "text", label: "Title" }]),
      fieldMappings: json({}),
      createdById: a.owner.id,
    },
  });
  const template = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: a.workspace.id,
      name: "process",
      status: "PUBLISHED",
      triggerFormId: form.id,
      triggerFormRef: "trigger",
      masterTableId: table.id,
      slaHours: 168,
      nodes: json([]),
      edges: json([]),
      createdById: a.owner.id,
    },
  });
  return { world, templateId: template.id, recordId: record.id };
}

/** An active instance with one active step. */
async function instance(fx: Fx, opts: { startedBy: string; assignee: string | null }): Promise<string> {
  const row = await prisma.formProcessInstance.create({
    data: {
      templateId: fx.templateId,
      workspaceId: fx.world.a.workspace.id,
      masterRecordId: fx.recordId,
      triggeredById: opts.startedBy,
      status: "ACTIVE",
      activeNodeRefs: json([STAGE]),
      nodeStates: json([
        { ref: STAGE, status: "active", assigneeId: opts.assignee, currentRevision: 0, submissions: [] },
      ]),
      completedNodes: json([]),
      transitionLog: json([]),
    },
  });
  return row.id;
}

describe("form process steps — the capability's scope is enforced (T209)", () => {
  let fx: Fx;
  beforeEach(async () => {
    fx = await seed();
  });

  const act = (instanceId: string, userId: string) => requireStageActor(prisma, instanceId, [STAGE], userId);

  describe('scope "own" (the built-in Guest role)', () => {
    it("guest: allowed on a step assigned to them", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: fx.world.a.guest.id });
      expect(await act(id, fx.world.a.guest.id)).toBeNull();
    });

    it("guest: refused on a step assigned to someone else", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: fx.world.a.member.id });
      expect(await act(id, fx.world.a.guest.id)).toMatchObject({ error: "FORBIDDEN" });
    });

    it("guest: refused on an unassigned step of an instance someone else started", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: null });
      expect(await act(id, fx.world.a.guest.id)).toMatchObject({ error: "FORBIDDEN" });
    });

    it("guest: allowed on an unassigned step of an instance they started", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.guest.id, assignee: null });
      expect(await act(id, fx.world.a.guest.id)).toBeNull();
    });

  });

  // The built-in Member role holds the capability at "team" (the owner's
  // decision of 2026-12-11); the team here is { member, limited }.
  describe('scope "team" (the built-in Member role)', () => {
    it("plain member: allowed on their own step", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: fx.world.a.member.id });
      expect(await act(id, fx.world.a.member.id)).toBeNull();
    });

    it("plain member: allowed on a teammate's step", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: fx.world.a.limited.id });
      expect(await act(id, fx.world.a.member.id)).toBeNull();
    });

    it("plain member: refused on a step assigned to someone outside their teams", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: fx.world.a.guest.id });
      expect(await act(id, fx.world.a.member.id)).toMatchObject({ error: "FORBIDDEN" });
    });

    it("plain member: refused on an unassigned step of an instance started outside their teams", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: null });
      expect(await act(id, fx.world.a.member.id)).toMatchObject({ error: "FORBIDDEN" });
    });
  });

  describe('scope "team" (the built-in Team Leader role)', () => {
    it("allowed on a step assigned to a teammate", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: fx.world.a.member.id });
      expect(await act(id, fx.world.a.limited.id)).toBeNull();
    });

    it("allowed on an unassigned step of an instance a teammate started", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.member.id, assignee: null });
      expect(await act(id, fx.world.a.limited.id)).toBeNull();
    });

    it("refused on a step assigned to someone outside their teams", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: fx.world.a.guest.id });
      expect(await act(id, fx.world.a.limited.id)).toMatchObject({ error: "FORBIDDEN" });
    });

    it("refused on an unassigned step of an instance started outside their teams", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: null });
      expect(await act(id, fx.world.a.limited.id)).toMatchObject({ error: "FORBIDDEN" });
    });

    it("allowed on their own step", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: fx.world.a.limited.id });
      expect(await act(id, fx.world.a.limited.id)).toBeNull();
    });

    it("a team in another workspace does not count", async () => {
      // The lead and the guest share a team that belongs to workspace B.
      const foreign = await prisma.team.create({
        data: { workspaceId: fx.world.b.workspace.id, name: `foreign-${sfx()}` },
      });
      await prisma.teamMember.createMany({
        data: [
          { teamId: foreign.id, userId: fx.world.a.limited.id },
          { teamId: foreign.id, userId: fx.world.a.guest.id },
        ],
      });
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: fx.world.a.guest.id });
      expect(await act(id, fx.world.a.limited.id)).toMatchObject({ error: "FORBIDDEN" });
    });
  });

  describe("workspace owner", () => {
    it("is not limited by scope", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.member.id, assignee: fx.world.a.guest.id });
      expect(await act(id, fx.world.a.owner.id)).toBeNull();
    });
  });

  describe("outsiders are still answered like a missing instance", () => {
    it("another workspace's owner gets NOT_FOUND", async () => {
      const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: null });
      expect(await act(id, fx.world.b.owner.id)).toMatchObject({ error: "NOT_FOUND" });
    });
  });
});

describe("an action is fired on an ACTIVE step — naming another step does not get around the scope", () => {
  let fx: Fx;
  beforeEach(async () => {
    fx = await seed();
  });

  it('scope "own": the starter cannot cancel through a step that is not active', async () => {
    // The guest started the instance; the one active step belongs to the member.
    const id = await instance(fx, { startedBy: fx.world.a.guest.id, assignee: fx.world.a.member.id });
    for (const ref of ["trigger", "no_such_step"]) {
      const r = await applyAction(prisma, id, ref, "cancel", fx.world.a.guest.id, { reason: "mine to cancel?" });
      expect("error" in r, `ref "${ref}" must be refused`).toBe(true);
    }
    expect((await prisma.formProcessInstance.findUniqueOrThrow({ where: { id } })).status).toBe("ACTIVE");
  });

  it("control: the assignee of the active step cancels through it", async () => {
    const id = await instance(fx, { startedBy: fx.world.a.guest.id, assignee: fx.world.a.member.id });
    const r = await applyAction(prisma, id, STAGE, "cancel", fx.world.a.member.id, { reason: "not needed" });
    expect("error" in r, JSON.stringify(r)).toBe(false);
    expect((await prisma.formProcessInstance.findUniqueOrThrow({ where: { id } })).status).toBe("CANCELLED");
  });

  it("a deactivated member who is still a step's assignee learns nothing about the instance", async () => {
    const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: fx.world.a.member.id });
    await prisma.formProcessInstance.update({ where: { id }, data: { status: "COMPLETED" } });
    await prisma.workspaceMember.update({
      where: { workspaceId_userId: { workspaceId: fx.world.a.workspace.id, userId: fx.world.a.member.id } },
      data: { isActive: false },
    });
    expect(await submitStep(prisma, id, STAGE, fx.world.a.member.id, "sub", {})).toMatchObject({ error: "NOT_FOUND" });
  });
});

describe("a stranger learns nothing about an instance's state", () => {
  let fx: Fx;
  beforeEach(async () => {
    fx = await seed();
  });

  it("submit and reject on a finished instance answer NOT_FOUND to a stranger, the state to a member", async () => {
    const id = await instance(fx, { startedBy: fx.world.a.owner.id, assignee: null });
    await prisma.formProcessInstance.update({ where: { id }, data: { status: "COMPLETED" } });

    const stranger = fx.world.b.owner.id;
    expect(await submitStep(prisma, id, STAGE, stranger, "sub", {})).toMatchObject({ error: "NOT_FOUND" });
    expect(await rejectStep(prisma, id, STAGE, "trigger", stranger)).toMatchObject({ error: "NOT_FOUND" });

    // Control: a member of the workspace still gets the real reason.
    expect(await submitStep(prisma, id, STAGE, fx.world.a.owner.id, "sub", {})).toMatchObject({
      error: "BAD_REQUEST",
    });
  });
});

describe("checklist run items — the same scope rule (T209)", () => {
  let fx: Fx;
  beforeEach(async () => {
    fx = await seed();
  });

  /** A run with one ready item. */
  async function runItem(opts: { startedBy: string; assignee: string | null; templateAssignee?: string | null }) {
    const { a } = fx.world;
    const template = await prisma.processChecklistTemplate.create({
      data: { workspaceId: a.workspace.id, name: `cl-${sfx()}`, createdById: a.owner.id },
    });
    const item = await prisma.processChecklistItem.create({
      data: { templateId: template.id, title: "step", assigneeId: opts.templateAssignee ?? null },
    });
    const run = await prisma.processChecklistRun.create({
      data: { templateId: template.id, workspaceId: a.workspace.id, startedById: opts.startedBy },
    });
    const ri = await prisma.processChecklistRunItem.create({
      data: { runId: run.id, itemId: item.id, status: "ready", assigneeId: opts.assignee },
    });
    return ri.id;
  }

  const setDone = (runItemId: string, actorUserId: string) =>
    setRunItemStatus(prisma, { runItemId, actorUserId, nextStatus: "in_progress" });

  const statusOf = async (runItemId: string) =>
    (await prisma.processChecklistRunItem.findUniqueOrThrow({ where: { id: runItemId } })).status;

  it('scope "own": refused on an item assigned to someone else; the item is unchanged', async () => {
    const id = await runItem({ startedBy: fx.world.a.owner.id, assignee: fx.world.a.member.id });
    const res = await setDone(id, fx.world.a.guest.id);
    expect(res).toMatchObject({ error: "FORBIDDEN" });
    expect(await statusOf(id)).toBe("ready");
  });

  it('scope "own": allowed on an item assigned to them', async () => {
    const id = await runItem({ startedBy: fx.world.a.owner.id, assignee: fx.world.a.guest.id });
    const res = await setDone(id, fx.world.a.guest.id);
    expect("error" in res).toBe(false);
    expect(await statusOf(id)).toBe("in_progress");
  });

  it('scope "own": the template\'s default assignee counts when the run item has none', async () => {
    const id = await runItem({
      startedBy: fx.world.a.owner.id,
      assignee: null,
      templateAssignee: fx.world.a.guest.id,
    });
    const res = await setDone(id, fx.world.a.guest.id);
    expect("error" in res).toBe(false);
  });

  it('scope "team": a plain member is allowed on a teammate\'s item, refused outside the team', async () => {
    const mates = await runItem({ startedBy: fx.world.a.owner.id, assignee: fx.world.a.limited.id });
    expect("error" in (await setDone(mates, fx.world.a.member.id))).toBe(false);

    const outside = await runItem({ startedBy: fx.world.a.owner.id, assignee: fx.world.a.guest.id });
    expect(await setDone(outside, fx.world.a.member.id)).toMatchObject({ error: "FORBIDDEN" });
    expect(await statusOf(outside)).toBe("ready");
  });

  it('scope "team": allowed on a teammate\'s item, refused outside the team', async () => {
    const mates = await runItem({ startedBy: fx.world.a.owner.id, assignee: fx.world.a.member.id });
    expect("error" in (await setDone(mates, fx.world.a.limited.id))).toBe(false);

    const outside = await runItem({ startedBy: fx.world.a.owner.id, assignee: fx.world.a.guest.id });
    expect(await setDone(outside, fx.world.a.limited.id)).toMatchObject({ error: "FORBIDDEN" });
    expect(await statusOf(outside)).toBe("ready");
  });

  it("the workspace owner is not limited by scope", async () => {
    const id = await runItem({ startedBy: fx.world.a.member.id, assignee: fx.world.a.guest.id });
    expect("error" in (await setDone(id, fx.world.a.owner.id))).toBe(false);
  });
});
