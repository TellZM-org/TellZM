import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { seedTwoWorkspaces } from "../../../routes/__tests__/authz-harness.js";
import { triggerInstance } from "../engine.service.js";
import type { Prisma } from "@prisma/client";

const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;

describe("submitStep — mis-labelled terminal on trigger does not complete early", () => {
  it("keeps the instance ACTIVE after the trigger when a second stage exists", async () => {
    const world = await seedTwoWorkspaces();
    const { a } = world;
    const table = await prisma.baseTable.create({
      data: { workspaceId: a.workspace.id, name: "master", createdById: a.owner.id },
    });
    const record = await prisma.baseRecord.create({
      data: { tableId: table.id, createdById: a.owner.id, values: json({ title: "x" }) },
    });
    const triggerForm = await prisma.form.create({
      data: {
        workspaceId: a.workspace.id,
        slug: `t-${Math.random().toString(36).slice(2, 7)}`,
        name: "Trigger",
        tableId: table.id,
        fields: json([{ key: "title", type: "text", label: "Title", required: true }]),
        fieldMappings: json({ title: "title" }),
        createdById: a.owner.id,
      },
    });
    const stage2Form = await prisma.form.create({
      data: {
        workspaceId: a.workspace.id,
        slug: `s2-${Math.random().toString(36).slice(2, 7)}`,
        name: "Stage 2",
        tableId: table.id,
        fields: json([{ key: "note", type: "text", label: "Note" }]),
        fieldMappings: json({}),
        createdById: a.owner.id,
      },
    });
    const template = await prisma.formProcessTemplate.create({
      data: {
        workspaceId: a.workspace.id,
        name: "two-step",
        status: "PUBLISHED",
        triggerFormId: triggerForm.id,
        triggerFormRef: "trigger",
        masterTableId: table.id,
        slaHours: 168,
        nodes: json([
          {
            ref: "trigger",
            formId: triggerForm.id,
            label: "Trigger",
            ownerResolver: { type: "user", userId: a.owner.id },
            isTerminal: true,
          },
          {
            ref: "stage2",
            formId: stage2Form.id,
            label: "Stage 2",
            ownerResolver: { type: "user", userId: a.owner.id },
            isTerminal: true,
          },
        ]),
        edges: json([
          { fromRef: "trigger", toRef: "stage2", kind: "forward", trigger: "on_submit" },
        ]),
        createdById: a.owner.id,
      },
    });

    const triggered = await triggerInstance(prisma, template.id, a.owner.id, { title: "hello" });
    if ("error" in triggered) throw new Error(triggered.message);
    const inst = await prisma.formProcessInstance.findUniqueOrThrow({ where: { id: triggered.data.instanceId } });
    expect(inst.status).toBe("ACTIVE");
    expect((inst.activeNodeRefs as string[]).includes("stage2")).toBe(true);
  });
});
