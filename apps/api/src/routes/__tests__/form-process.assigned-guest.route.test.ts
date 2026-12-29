/**
 * Spec 078 T251 — a guest can be assigned a process step, but opening a process
 * asked for `view_processes`, which the Guest role does not hold. The guest was
 * refused by link and from the list, and so could not do the step.
 *
 * Owner decision 2026-12-13: whoever holds a step in a process (now, or one
 * already done) may open that process and read its attachments. No other
 * process.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { Prisma } from "@prisma/client";
import type { NodeState } from "@axon/shared-types";
import { prisma } from "../../__tests__/setup.js";
import formProcessRoutes from "../form-process.route.js";
import processAttachmentsRoutes from "../process-attachments.route.js";
import formsRoute from "../forms.route.js";
import optionSourcesRoute from "../option-sources.route.js";
import { seedTwoWorkspaces, buildAuthzApp, setActingUser, teardownAuthzHarness } from "./authz-harness.js";
import type { TwoWorkspaceWorld } from "./authz-harness.js";

const json = (v: unknown) => v as Prisma.InputJsonValue;
const sfx = () => Math.random().toString(36).slice(2, 9);

let app: Awaited<ReturnType<typeof buildAuthzApp>>;
let world: TwoWorkspaceWorld;
let formId: string;
let otherFormId: string;
let sourceId: string;
let otherSourceId: string;
let templateId: string;
let recordId: string;

async function instance(states: NodeState[]) {
  const row = await prisma.formProcessInstance.create({
    data: {
      templateId,
      workspaceId: world.a.workspace.id,
      masterRecordId: recordId,
      triggeredById: world.a.owner.id,
      status: "ACTIVE",
      activeNodeRefs: json(states.filter((s) => s.status === "active").map((s) => s.ref)),
      nodeStates: json(states),
      completedNodes: json([]),
      transitionLog: json([]),
    },
  });
  return row.id;
}

const step = (assigneeId: string, status: "active" | "completed" = "active"): NodeState => ({
  ref: "review", status, assigneeId, currentRevision: 0, submissions: [],
});

const get = (url: string) => app.inject({ method: "GET", url });
const reads = async (id: string) => [
  (await get(`/form-process-instances/${id}`)).statusCode,
  (await get(`/form-process-instances/${id}/attachments`)).statusCode,
];

beforeAll(async () => {
  app = await buildAuthzApp([formProcessRoutes, processAttachmentsRoutes, formsRoute, optionSourcesRoute]);
});

beforeEach(async () => {
  world = await seedTwoWorkspaces();
  const { a } = world;
  const table = await prisma.baseTable.create({
    data: { workspaceId: a.workspace.id, name: "t", createdById: a.owner.id },
  });
  const source = (name: string) => prisma.optionSource.create({
    data: { workspaceId: a.workspace.id, name, type: "static", options: json([{ value: "x", label: "x", active: true }]), createdById: a.owner.id },
  });
  sourceId = (await source("step list")).id;
  otherSourceId = (await source("other list")).id;
  const form = await prisma.form.create({
    data: {
      workspaceId: a.workspace.id, slug: `f-${sfx()}`, name: "step form", tableId: table.id,
      fields: json([{ key: "title", type: "text", label: "Title" }, { key: "kind", type: "select", label: "Kind", optionSourceId: sourceId }]),
      fieldMappings: json({}), createdById: a.owner.id,
    },
  });
  formId = form.id;
  otherFormId = (await prisma.form.create({
    data: {
      workspaceId: a.workspace.id, slug: `f-${sfx()}`, name: "other form", tableId: table.id,
      fields: json([{ key: "kind", type: "select", label: "Kind", optionSourceId: otherSourceId }]),
      fieldMappings: json({}), createdById: a.owner.id,
    },
  })).id;
  recordId = (await prisma.baseRecord.create({
    data: { tableId: table.id, createdById: a.owner.id, values: json({}) },
  })).id;
  templateId = (await prisma.formProcessTemplate.create({
    data: {
      workspaceId: a.workspace.id, name: "p", status: "PUBLISHED", triggerFormId: formId,
      triggerFormRef: "start", masterTableId: table.id, slaHours: 24, createdById: a.owner.id,
      nodes: json([{ ref: "review", formId, label: "Review", ownerResolver: { type: "user", userId: a.guest.id } }]),
      edges: json([]),
    },
  })).id;
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

describe("a guest who holds a step", () => {
  it("opens that process, reads its attachments and loads the step's form", async () => {
    const id = await instance([step(world.a.guest.id)]);
    setActingUser(world.a.guest);
    expect(await reads(id)).toEqual([200, 200]);
    expect((await get(`/forms/${formId}`)).statusCode).toBe(200);
    expect((await get(`/option-sources/${sourceId}/resolve`)).statusCode).toBe(200);
  });

  it("reads no other form and no other option list: the Guest role has no view_forms (owner decision, 2026-12-20)", async () => {
    await instance([step(world.a.guest.id)]);
    setActingUser(world.a.guest);
    expect((await get(`/forms/${otherFormId}`)).statusCode).toBe(403);
    expect((await get(`/option-sources/${otherSourceId}/resolve`)).statusCode).toBe(403);
  });

  it("without a step, the guest reads neither its form nor its list", async () => {
    await instance([step(world.a.member.id)]);
    setActingUser(world.a.guest);
    expect((await get(`/forms/${formId}`)).statusCode).toBe(403);
    expect((await get(`/option-sources/${sourceId}/resolve`)).statusCode).toBe(403);
  });

  it("still opens it after the step is done", async () => {
    const id = await instance([step(world.a.guest.id, "completed")]);
    setActingUser(world.a.guest);
    expect(await reads(id)).toEqual([200, 200]);
  });

  it("opens no other process", async () => {
    await instance([step(world.a.guest.id)]);
    const other = await instance([step(world.a.member.id)]);
    setActingUser(world.a.guest);
    expect(await reads(other)).toEqual([403, 403]);
  });

  // Since spec 088 a note is for whoever may open the run and a file for whoever may fill in the step.
  it("writes a note and adds a file to their own step, and neither cancels the run nor touches another step", async () => {
    const id = await instance([step(world.a.guest.id), { ...step(world.a.member.id), ref: "other" }]);
    setActingUser(world.a.guest);
    const send = async (what: string, payload: Record<string, unknown> = {}) =>
      (await app.inject({ method: "POST", url: `/form-process-instances/${id}/${what}`, payload })).statusCode;
    const file = (stageRef: string) => ({
      stageRef, fieldKey: "title", action: "added", file: { fileId: "f1", fileName: "a.txt", mimeType: "text/plain", size: 4, dataUrl: "data:text/plain;base64,QUFB" },
    });
    expect(await send("comments", { content: { type: "doc", content: [] } })).toBe(201);
    expect(await send("attachments", file("review"))).toBe(201);
    expect(await send("attachments", file("other"))).toBe(403);
    expect(await send("cancel")).toBe(403);
  });

  it("is refused once deactivated", async () => {
    const id = await instance([step(world.a.guest.id)]);
    await prisma.workspaceMember.updateMany({
      where: { workspaceId: world.a.workspace.id, userId: world.a.guest.id },
      data: { isActive: false },
    });
    setActingUser(world.a.guest);
    expect(await reads(id)).toEqual([404, 404]);
  });

  it("control: a member who may view processes still opens any of them", async () => {
    const id = await instance([step(world.a.guest.id)]);
    setActingUser(world.a.member);
    expect(await reads(id)).toEqual([200, 200]);
  });

  it("control: a stranger named on a step gets the answer for a missing process", async () => {
    const id = await instance([step(world.b.owner.id)]);
    setActingUser(world.b.owner);
    expect(await reads(id)).toEqual([404, 404]);
  });
});
