import { describe, it, expect, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { executeFormAutomations } from "../form-automation.service.js";
import { publishTaskChange } from "../task-events.js";

// Spec 080 T036: the create_task action publishes its task. The sinks run for real; the
// spy only records the call.
vi.mock("../task-events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-events.js")>();
  return { ...actual, publishTaskChange: vi.fn(actual.publishTaskChange) };
});

/**
 * Form automations run with the FORM's workspace as context, but the
 * `create_space_entry` and `create_task` actions loaded their target by the id
 * written in the automation config alone. A form editor in workspace A could
 * therefore point an automation at workspace B's space or project and have every
 * submission create an entry / task THERE — a cross-tenant write that needs
 * nothing but a foreign cuid.
 */

const sfx = () => Math.random().toString(36).slice(2, 9);

async function seed(label: string) {
  const s = sfx();
  const user = await prisma.user.create({
    data: { clerkId: `c_${s}`, email: `${label}${s}@local`, name: label, updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: `Co ${label}`, slug: `co-${s}` } });
  const ws = await prisma.workspace.create({
    data: { name: `WS ${label}`, slug: `ws-${s}`, companyId: company.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({ data: { workspaceId: ws.id, userId: user.id, role: "OWNER", isActive: true } });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: `__space_${s}`, createdById: user.id, updatedAt: new Date() },
  });
  const field = await prisma.baseField.create({
    data: { tableId: table.id, name: "Name", type: "text", config: {} as Prisma.InputJsonValue, position: 0, isPrimary: true },
  });
  await prisma.baseTable.update({ where: { id: table.id }, data: { primaryFieldId: field.id } });
  const space = await prisma.space.create({
    data: { workspaceId: ws.id, tableId: table.id, name: `Space ${label}`, slug: `sp-${s}`, createdById: user.id },
  });
  const project = await prisma.project.create({
    data: { workspaceId: ws.id, name: `Project ${label}`, slug: `pr-${s}`, updatedAt: new Date() },
  });
  const form = await prisma.form.create({
    data: { workspaceId: ws.id, slug: `form-${s}`, name: `Form ${label}`, tableId: table.id, createdById: user.id, fields: [], fieldMappings: {} },
  });
  return { ws, user, table, space, project, form };
}

async function runAutomation(
  actor: Awaited<ReturnType<typeof seed>>,
  action: { type: string; config: Record<string, unknown> },
  values: Record<string, unknown> = {},
) {
  await prisma.formAutomation.create({
    data: {
      formId: actor.form.id, name: "auto", triggerType: "on_submit", isActive: true,
      createdById: actor.user.id,
      actions: [action] as unknown as Prisma.InputJsonValue,
    },
  });
  return executeFormAutomations(prisma, actor.form.id, "on_submit", {
    values, userId: actor.user.id, workspaceId: actor.ws.id,
  });
}

describe("form automations — actions are confined to the form's workspace", () => {
  it("create_space_entry into ANOTHER workspace's space writes nothing there", async () => {
    const att = await seed("att");
    const vic = await seed("vic");
    const before = await prisma.baseRecord.count({ where: { tableId: vic.table.id } });

    await runAutomation(att, { type: "create_space_entry", config: { spaceId: vic.space.id, title: "planted" } });

    expect(await prisma.baseRecord.count({ where: { tableId: vic.table.id } })).toBe(before);
  });

  it("create_task into ANOTHER workspace's project writes nothing there", async () => {
    const att = await seed("att");
    const vic = await seed("vic");

    vi.mocked(publishTaskChange).mockClear();
    await runAutomation(att, { type: "create_task", config: { projectId: vic.project.id, title: "planted" } });

    expect(await prisma.task.count({ where: { projectId: vic.project.id } })).toBe(0);
    expect(publishTaskChange).not.toHaveBeenCalled();
  });

  it("control: create_space_entry into the form's OWN workspace's space still works", async () => {
    const att = await seed("att");

    const out = await runAutomation(att, { type: "create_space_entry", config: { spaceId: att.space.id, title: "mine" } });

    expect(out.results[0]?.status, JSON.stringify(out.results)).toBe("ok");
    expect(await prisma.baseRecord.count({ where: { tableId: att.table.id } })).toBe(1);
  });

  it("control: create_task into the form's OWN workspace's project still works", async () => {
    const att = await seed("att");

    vi.mocked(publishTaskChange).mockClear();
    const out = await runAutomation(att, { type: "create_task", config: { projectId: att.project.id, title: "mine" } });

    expect(out.results[0]?.status, JSON.stringify(out.results)).toBe("ok");
    expect(await prisma.task.count({ where: { projectId: att.project.id } })).toBe(1);
    // The created task is published once, as a created change in the form's workspace.
    expect(publishTaskChange).toHaveBeenCalledTimes(1);
    const [, change] = vi.mocked(publishTaskChange).mock.calls[0]!;
    expect(change.kind).toBe("created");
    expect(change.task.workspaceId).toBe(att.ws.id);
  });

  it("create_gtd_item: a submitted user id that is not a member here is not recorded as the creator", async () => {
    const att = await seed("att");
    const vic = await seed("vic");
    const gtd = await prisma.baseTable.create({
      data: { workspaceId: att.ws.id, name: "GTD", createdById: att.user.id, isSystemGtd: true, updatedAt: new Date() },
    });
    await prisma.baseField.create({
      data: { tableId: gtd.id, name: "Title", type: "text", config: {} as Prisma.InputJsonValue, position: 0, isPrimary: true },
    });

    // The submitter types another workspace's user id into the mapped field.
    const out = await runAutomation(
      att,
      { type: "create_gtd_item", config: { title: "planted", assigneeField: "who" } },
      { who: vic.user.id },
    );

    expect(out.results[0]?.status, JSON.stringify(out.results)).toBe("ok");
    const rows = await prisma.baseRecord.findMany({ where: { tableId: gtd.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]!.createdById).toBe(att.user.id);
  });

  it("control: create_gtd_item records a submitted member of the workspace as the creator", async () => {
    const att = await seed("att");
    const mate = await prisma.user.create({
      data: { clerkId: `c_${sfx()}`, email: `mate${sfx()}@local`, name: "mate", updatedAt: new Date() },
    });
    await prisma.workspaceMember.create({ data: { workspaceId: att.ws.id, userId: mate.id, role: "MEMBER", isActive: true } });
    const gtd = await prisma.baseTable.create({
      data: { workspaceId: att.ws.id, name: "GTD", createdById: att.user.id, isSystemGtd: true, updatedAt: new Date() },
    });
    await prisma.baseField.create({
      data: { tableId: gtd.id, name: "Title", type: "text", config: {} as Prisma.InputJsonValue, position: 0, isPrimary: true },
    });

    await runAutomation(att, { type: "create_gtd_item", config: { title: "ok", assigneeField: "who" } }, { who: mate.id });

    const rows = await prisma.baseRecord.findMany({ where: { tableId: gtd.id } });
    expect(rows[0]!.createdById).toBe(mate.id);
  });
});
