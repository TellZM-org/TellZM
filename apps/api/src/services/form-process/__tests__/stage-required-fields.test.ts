/** A person cannot move a process on while the stage's form lacks what it asks for. */
import { beforeEach, describe, expect, it } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../../__tests__/setup.js";
import { seedProcessFixture, type ProcessSeedResult } from "../../../__tests__/fixtures/process-template.js";
import { submitDraft } from "../draft.service.js";
import { applyAction, setWorkingValues, submitStep, triggerInstance } from "../engine.service.js";

const STAGE = "stage_2_audience";
const filled = { segment: "studio_ops", source: "internal", size: 4 };

let seeded: ProcessSeedResult;
let instanceId: string;

const instance = () => prisma.formProcessInstance.findUniqueOrThrow({ where: { id: instanceId } });
const act = (action: "request" | "complete" | "reject", payload = {}) =>
  applyAction(prisma, instanceId, STAGE, action, seeded.userId, payload);

beforeEach(async () => {
  seeded = await seedProcessFixture(prisma);
  const started = await triggerInstance(prisma, seeded.templateId, seeded.userId, {});
  if (!("data" in started)) throw new Error(started.message);
  instanceId = started.data.instanceId;
});

describe("finishing a stage", () => {
  it.each(["request", "complete"] as const)("%s names the empty required fields and changes nothing", async (action) => {
    const before = await instance();
    expect(await act(action, { values: { segment: "studio_ops" } })).toMatchObject({
      error: "VALIDATION",
      message: expect.stringMatching(/^Please fill in first: .+, .+$/),
      details: { fields: ["source", "size"] },
    });
    expect(await instance()).toEqual(before);
  });

  it("works with what was saved while typing", async () => {
    await setWorkingValues(prisma, instanceId, seeded.userId, { [STAGE]: filled });
    expect(await act("request")).toHaveProperty("data");
    expect((await instance()).activeNodeRefs).not.toContain(STAGE);
  });

  it("counts pre-filled values once they were accepted", async () => {
    const states = (await instance()).nodeStates as Array<Record<string, unknown>>;
    const withPrefills = states.map((s) =>
      s.ref === STAGE ? { ...s, prefills: { values: filled, accepted: true, byUserId: seeded.userId, draftedAt: "2026-12-01" } } : s,
    );
    await prisma.formProcessInstance.update({
      where: { id: instanceId },
      data: { nodeStates: withPrefills as unknown as Prisma.InputJsonValue },
    });
    expect(await act("request")).toHaveProperty("data");
  });

  it("rejecting needs no filled form", async () => {
    expect(await act("reject", { reason: "Not now" })).toMatchObject({ data: { status: "REJECTED" } });
  });

  it("a stranger learns nothing about the form", async () => {
    const stranger = await prisma.user.create({ data: { clerkId: "c_stranger", email: "stranger@test.local", name: "S" } });
    expect(await submitStep(prisma, instanceId, STAGE, stranger.id, "s", {}, undefined, { checkFields: true })).toEqual({
      error: "NOT_FOUND",
      message: "Instance not found",
    });
  });

  it("the engine's own steps go on as before", async () => {
    expect(await submitStep(prisma, instanceId, STAGE, seeded.userId, "s", {})).toHaveProperty("data");
  });
});

describe("starting a process", () => {
  async function draftWith(values: Record<string, unknown>): Promise<string> {
    const template = await prisma.formProcessTemplate.findUniqueOrThrow({ where: { id: seeded.templateId } });
    const draft = await prisma.processInstanceDraft.create({
      data: {
        workspaceId: template.workspaceId,
        templateId: template.id,
        createdById: seeded.userId,
        lastEditedById: seeded.userId,
        values: { [template.triggerFormRef]: values } as Prisma.InputJsonValue,
      },
    });
    return draft.id;
  }

  it("names the empty required fields of the start form, starts nothing and keeps the draft", async () => {
    const before = await prisma.formProcessInstance.count();
    const draftId = await draftWith({});
    expect(await submitDraft(prisma, draftId, seeded.userId)).toMatchObject({
      error: "VALIDATION",
      message: expect.stringMatching(/^Please fill in first: /),
      details: { fields: expect.any(Array) },
    });
    expect(await prisma.formProcessInstance.count()).toBe(before);
    expect(await prisma.processInstanceDraft.count({ where: { id: draftId } })).toBe(1);
  });
});
