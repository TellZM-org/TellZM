/**
 * convertEntryToTask checks the actor, the entry and the target project itself, not only the route's
 * preHandler. Called directly: whoever is refused gets the answer of a missing thing, and nothing is
 * written or published.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import { publishTaskChange } from "../../task-events.js";
import { convertEntryToTask } from "../space-entry-task.service.js";

vi.mock("../../task-events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../task-events.js")>();
  return { ...actual, publishTaskChange: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })) };
});

let w: AccessWorld;
let lena: string;
let [open, closed]: string[] = [];
let spaceId: string;
let entryId: string;

async function entryOfNewSpace(name: string): Promise<{ spaceId: string; entryId: string }> {
  const table = await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name, createdById: w.owner } });
  const title = await prisma.baseField.create({ data: { tableId: table.id, name: "Title", type: "text", config: {}, position: 0, isPrimary: true } });
  const space = await prisma.space.create({ data: { workspaceId: w.workspaceId, tableId: table.id, name, slug: name.toLowerCase(), createdById: w.owner } });
  const entry = await prisma.baseRecord.create({ data: { tableId: table.id, values: { [title.id]: "Write the report" }, createdById: w.owner } });
  return { spaceId: space.id, entryId: entry.id };
}

beforeEach(async () => {
  vi.clearAllMocks();
  w = await accessWorld();
  lena = await w.person("Lena", { view: "own", rights: { create_tasks: true } });
  open = await w.project([lena]);
  closed = await w.project([w.owner]);
  ({ spaceId, entryId } = await entryOfNewSpace("Ideas"));
});

const convert = (over: Partial<Parameters<typeof convertEntryToTask>[1]> = {}) =>
  convertEntryToTask(prisma, { spaceId, entryId, projectId: open ?? "", userId: lena, ...over });

async function nothingHappened(): Promise<void> {
  expect(await prisma.task.count({ where: { workspaceId: w.workspaceId } })).toBe(0);
  expect(await prisma.spaceEntryLink.count({ where: { entryId } })).toBe(0);
  expect(publishTaskChange).not.toHaveBeenCalled();
}

describe("a space entry becomes a task", () => {
  it("in a project the person can open, linked to the entry and published once", async () => {
    const out = await convert();

    expect(out).toMatchObject({ data: { title: "Write the report", projectId: open } });
    expect(await prisma.spaceEntryLink.count({ where: { entryId } })).toBe(1);
    expect(publishTaskChange).toHaveBeenCalledTimes(1);
  });

  it("not by somebody who may not add tasks", async () => {
    const reader = await w.person("Rita", { view: "workspace" });
    expect(await convert({ userId: reader })).toMatchObject({ error: "FORBIDDEN" });
    await nothingHappened();
  });

  it("not in a closed project: the same answer as for a missing one", async () => {
    const answer = await convert({ projectId: closed });

    expect(answer).toEqual({ error: "NOT_FOUND", message: "Project not found" });
    expect(answer).toEqual(await convert({ projectId: "no-such-project" }));
    await nothingHappened();
  });

  it("not in a project of another workspace, even one the person can open there", async () => {
    const other = await accessWorld();
    expect(await convert({ userId: w.owner, projectId: await other.project([w.owner]) })).toMatchObject({ error: "NOT_FOUND" });
    await nothingHappened();
  });

  it("not for a guest or a deactivated member: the space is missing to them", async () => {
    const gina = await w.person("Gina", { type: "GUEST", view: "own" });
    const gone = await w.person("Gone", { view: "workspace", isActive: false });
    for (const userId of [gina, gone]) {
      expect(await convert({ userId })).toEqual({ error: "NOT_FOUND", message: "Space not found" });
    }
    await nothingHappened();
  });

  it("not from an entry of another space", async () => {
    const other = await entryOfNewSpace("Questions");
    expect(await convert({ entryId: other.entryId })).toEqual({ error: "NOT_FOUND", message: "Entry not found" });
    await nothingHappened();
  });
});
