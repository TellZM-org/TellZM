// Live-DB tests for the save-time checks of an app wire (spec 080 fix round 21a): the condition is
// checked on create and update, {} is stored as no condition, and a source component that no event
// names (WORKFLOW, PAGE) is refused.
import { describe, it, expect, beforeEach } from "vitest";
import type { CreateWireInput, UpdateWireInput } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces, type TwoWorkspaceWorld } from "../../../routes/__tests__/authz-harness.js";
import { createWire, updateWire, type CallerCtx } from "../wire.service.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);

const GOOD_GROUP = { match: "all", items: [{ id: "c1", field: "task.title", op: "equals", value: "Launch" }] };

describe("app wire save checks (spec 080 fix round 21a)", () => {
  let world: TwoWorkspaceWorld;
  let appId: string;
  let caller: CallerCtx;

  beforeEach(async () => {
    world = await seedTwoWorkspaces();
    const app = await prisma.app.create({
      data: {
        workspaceId: world.b.workspace.id,
        slug: `wc-${sfx()}`,
        name: "[wire-condition-test] app",
        color: "#7C6FF7",
        createdById: world.b.owner.id,
      },
    });
    appId = app.id;
    caller = { userId: world.b.owner.id, role: "OWNER" };
  });

  function createInput(over: Partial<CreateWireInput> = {}): CreateWireInput {
    return {
      sourceEvent: "form.submitted",
      targetAction: "task.set_priority",
      actionConfig: { priority: "HIGH" },
      ...over,
    };
  }

  async function wireCount(): Promise<number> {
    return prisma.appWire.count({ where: { appId } });
  }

  it("a condition of the wrong shape is refused, and no wire is saved", async () => {
    const result = await createWire(prisma, null, appId, createInput({ condition: { match: "sometimes", items: [] } }), caller);

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
    expect(await wireCount()).toBe(0);
  });

  it("a condition with a repeated id is refused by the group checks", async () => {
    const repeated = {
      match: "all",
      items: [
        { id: "c1", field: "task.title", op: "equals", value: "A" },
        { id: "c1", field: "task.title", op: "equals", value: "B" },
      ],
    };

    const result = await createWire(prisma, null, appId, createInput({ condition: repeated }), caller);

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR", message: expect.stringContaining("more than once") } });
    expect(await wireCount()).toBe(0);
  });

  it("an empty object is stored as no condition", async () => {
    const result = await createWire(prisma, null, appId, createInput({ condition: {} }), caller);
    if (!result.ok) throw new Error(result.error.message);

    const row = await prisma.appWire.findUniqueOrThrow({ where: { id: result.data.id } });
    expect(row.condition).toBeNull();
  });

  it("a valid condition is stored as given", async () => {
    const result = await createWire(prisma, null, appId, createInput({ condition: GOOD_GROUP }), caller);
    if (!result.ok) throw new Error(result.error.message);

    const row = await prisma.appWire.findUniqueOrThrow({ where: { id: result.data.id } });
    expect(row.condition).toEqual(GOOD_GROUP);
  });

  it("a source component of kind WORKFLOW or PAGE is refused, and a FORM is accepted", async () => {
    const workflow = await prisma.appComponent.create({
      data: { appId, kind: "WORKFLOW", primitiveId: `wf-${sfx()}`, label: "Flow" },
    });
    const page = await prisma.appComponent.create({
      data: { appId, kind: "PAGE", primitiveId: `pg-${sfx()}`, label: "Page" },
    });
    const form = await prisma.appComponent.create({
      data: { appId, kind: "FORM", primitiveId: `fm-${sfx()}`, label: "Form" },
    });

    const fromWorkflow = await createWire(prisma, null, appId, createInput({ sourceComponentId: workflow.id }), caller);
    expect(fromWorkflow).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR", message: expect.stringContaining("WORKFLOW") } });

    const fromPage = await createWire(prisma, null, appId, createInput({ sourceComponentId: page.id }), caller);
    expect(fromPage).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR", message: expect.stringContaining("PAGE") } });

    const fromForm = await createWire(prisma, null, appId, createInput({ sourceComponentId: form.id }), caller);
    expect(fromForm.ok).toBe(true);
  });

  it("an update with a malformed condition is refused and leaves the wire as it was", async () => {
    const created = await createWire(prisma, null, appId, createInput({ condition: GOOD_GROUP }), caller);
    if (!created.ok) throw new Error(created.error.message);
    const patch: UpdateWireInput = { condition: { match: "all", items: [{ id: "c1" }] } };

    const result = await updateWire(prisma, null, appId, created.data.id, patch, caller);

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR" } });
    const row = await prisma.appWire.findUniqueOrThrow({ where: { id: created.data.id } });
    expect(row.condition).toEqual(GOOD_GROUP);
  });

  it("an update to an empty object clears the condition to null", async () => {
    const created = await createWire(prisma, null, appId, createInput({ condition: GOOD_GROUP }), caller);
    if (!created.ok) throw new Error(created.error.message);

    const result = await updateWire(prisma, null, appId, created.data.id, { condition: {} }, caller);

    expect(result.ok).toBe(true);
    const row = await prisma.appWire.findUniqueOrThrow({ where: { id: created.data.id } });
    expect(row.condition).toBeNull();
  });

  it("an update that moves the source to a WORKFLOW component is refused", async () => {
    const created = await createWire(prisma, null, appId, createInput(), caller);
    if (!created.ok) throw new Error(created.error.message);
    const workflow = await prisma.appComponent.create({
      data: { appId, kind: "WORKFLOW", primitiveId: `wf-${sfx()}`, label: "Flow" },
    });

    const result = await updateWire(prisma, null, appId, created.data.id, { sourceComponentId: workflow.id }, caller);

    expect(result).toMatchObject({ ok: false, error: { code: "VALIDATION_ERROR", message: expect.stringContaining("WORKFLOW") } });
  });
});
