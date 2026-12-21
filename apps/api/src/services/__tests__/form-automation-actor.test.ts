/**
 * Spec 080, FR-020 (round 20b item 2): the events a form automation publishes name the person who
 * submitted, not the assignee the GTD item names, and no one for a public submission.
 *
 * The publisher is mocked; the GTD write itself is real.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import type { WorkflowEvent } from "../workflow/events.js";

vi.mock("../workflow/events.js", () => ({
  publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
}));

import { prisma } from "../../__tests__/setup.js";
import { publishWorkflowEvents } from "../workflow/events.js";
import { executeFormAutomations } from "../form-automation.service.js";

const rand = () => Math.random().toString(36).slice(2, 9);
const json = (v: unknown) => v as Prisma.InputJsonValue;

type Fx = { owner: string; submitter: string; assignee: string; ws: string; form: string; gtdTable: string; titleId: string };

let fx: Fx;

beforeEach(async () => {
  vi.mocked(publishWorkflowEvents).mockClear();
  const s = rand();
  const mk = (label: string) =>
    prisma.user.create({ data: { clerkId: `fa_${label}_${s}`, email: `fa-${label}-${s}@local`, name: label, updatedAt: new Date() } });
  const owner = await mk("owner");
  const submitter = await mk("submitter");
  const assignee = await mk("assignee");
  const company = await prisma.company.create({ data: { name: `Co ${s}`, slug: `fa-${s}` } });
  const ws = await prisma.workspace.create({ data: { name: "WS", slug: `fa-ws-${s}`, companyId: company.id, updatedAt: new Date() } });
  for (const u of [owner, submitter, assignee]) {
    await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: u.id, role: "MEMBER", isActive: true } });
  }
  const gtd = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: `GTD ${s}`, createdById: owner.id, isSystemGtd: true, updatedAt: new Date() },
  });
  const title = await prisma.baseField.create({
    data: { tableId: gtd.id, name: "Title", type: "text", config: json({}), position: 0, isPrimary: true },
  });
  const form = await prisma.form.create({
    data: { workspaceId: ws.id, slug: `fa-form-${s}`, name: "Intake", tableId: gtd.id, createdById: owner.id, fields: [], fieldMappings: {} },
  });
  await prisma.formAutomation.create({
    data: {
      formId: form.id,
      name: "gtd",
      triggerType: "submission_created",
      isActive: true,
      createdById: owner.id,
      actions: json([{ type: "create_gtd_item", config: { title: "Do {{what}}", assigneeField: "who" } }]),
    },
  });
  fx = { owner: owner.id, submitter: submitter.id, assignee: assignee.id, ws: ws.id, form: form.id, gtdTable: gtd.id, titleId: title.id };
});

function gtdEvents(): WorkflowEvent[] {
  return vi
    .mocked(publishWorkflowEvents)
    .mock.calls.flatMap((call) => call[1] as WorkflowEvent[])
    .filter((event) => event.type === "record.field_changed" && event.data["tableId"] === fx.gtdTable);
}

describe("form automation events name the submitter (FR-020)", () => {
  it("a signed-in submission: the GTD item's creator is the named assignee, the actor is the submitter", async () => {
    await executeFormAutomations(prisma, fx.form, "submission_created", {
      values: { who: fx.assignee, what: "the thing" },
      userId: fx.submitter,
      actorId: fx.submitter,
      workspaceId: fx.ws,
    });

    const row = await prisma.baseRecord.findFirst({ where: { tableId: fx.gtdTable } });
    expect(row?.createdById).toBe(fx.assignee);
    const events = gtdEvents();
    expect(events).toHaveLength(1);
    expect(events[0]!.actorId).toBe(fx.submitter);
  });

  it("a public submission: the events name no actor, and the record keeps the form owner as creator", async () => {
    await executeFormAutomations(prisma, fx.form, "submission_created", {
      values: { who: fx.assignee, what: "anonymous thing" },
      userId: fx.owner,
      actorId: null,
      workspaceId: fx.ws,
    });

    const row = await prisma.baseRecord.findFirst({ where: { tableId: fx.gtdTable } });
    expect(row?.createdById).toBe(fx.assignee);
    expect(gtdEvents()[0]!.actorId).toBeNull();
  });

  it("with no actorId given, the actor is userId (every signed-in caller that omits it)", async () => {
    await executeFormAutomations(prisma, fx.form, "submission_created", {
      values: { what: "no assignee" },
      userId: fx.submitter,
      workspaceId: fx.ws,
    });

    expect(gtdEvents()[0]!.actorId).toBe(fx.submitter);
  });
});
