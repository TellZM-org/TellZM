/**
 * convertEntryToTask (spec 080, T036) checks the actor and the entry itself, not only the route's
 * preHandler. Called directly: a guest, a stranger and an entry of another space are refused, and
 * nothing is written or published. Prisma is a stub that applies the `where` it is given, so each
 * refusal comes from the service's own query.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import { convertEntryToTask } from "../space-entry-task.service.js";
import { publishTaskChange } from "../../task-events.js";

vi.mock("../../task-events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../task-events.js")>();
  return { ...actual, publishTaskChange: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })) };
});

type Row = Record<string, unknown>;

const SPACE = { id: "sp1", workspaceId: "ws1", tableId: "tbl1" };
const ENTRY = {
  id: "e1",
  tableId: "tbl1",
  values: { f1: "Write the report" },
  table: { id: "tbl1", workspaceId: "ws1", fields: [{ id: "f1", isPrimary: true, type: "text" }] },
};

/**
 * A stub client. `role` is the actor's role in ws1 (null: no active membership). The entry is
 * returned only when the service's query names its table, as the database would.
 */
function db(opts: { role: string | null; entry?: Row }) {
  const entry = opts.entry ?? ENTRY;
  return {
    space: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => (where["id"] === SPACE.id ? SPACE : null)),
    },
    workspaceMember: {
      findFirst: vi.fn(async ({ where }: { where: Row }) =>
        opts.role !== null && where["userId"] === "u1" && where["workspaceId"] === "ws1" ? { role: opts.role } : null,
      ),
    },
    baseRecord: {
      findFirst: vi.fn(async ({ where }: { where: Row }) => (where["tableId"] === entry.tableId ? entry : null)),
    },
    project: { findFirst: vi.fn(async () => ({ workspaceId: "ws1" })) },
    section: { findFirst: vi.fn(async () => null) },
    task: { create: vi.fn(async ({ data }: { data: Row }) => ({ id: "t1", ...data })) },
    spaceEntryLink: { create: vi.fn(async () => ({ id: "link1" })) },
  };
}

const input = { spaceId: "sp1", entryId: "e1", projectId: "p1", userId: "u1" };

beforeEach(() => {
  vi.clearAllMocks();
});

describe("convertEntryToTask checks the actor and the entry (T036)", () => {
  it("control: an active member converts an entry of the space's table and publishes the task once", async () => {
    const client = db({ role: "MEMBER" });

    const out = await convertEntryToTask(client as unknown as PrismaClient, input);

    expect(out).toMatchObject({ data: { id: "t1", title: "Write the report" } });
    expect(client.task.create).toHaveBeenCalledTimes(1);
    expect(client.spaceEntryLink.create).toHaveBeenCalledTimes(1);
    expect(publishTaskChange).toHaveBeenCalledTimes(1);
  });

  it("a guest is refused as a missing space: no task, no link, nothing published", async () => {
    const client = db({ role: "GUEST" });

    const out = await convertEntryToTask(client as unknown as PrismaClient, input);

    expect(out).toEqual({ error: "NOT_FOUND", message: "Space not found" });
    expect(client.task.create).not.toHaveBeenCalled();
    expect(client.spaceEntryLink.create).not.toHaveBeenCalled();
    expect(publishTaskChange).not.toHaveBeenCalled();
  });

  it("a caller with no active membership of the workspace is refused: nothing written", async () => {
    const client = db({ role: null });

    const out = await convertEntryToTask(client as unknown as PrismaClient, input);

    expect(out).toMatchObject({ error: "NOT_FOUND" });
    expect(client.task.create).not.toHaveBeenCalled();
    expect(publishTaskChange).not.toHaveBeenCalled();
  });

  it("an entry of another table (another space) is not found: nothing written, nothing published", async () => {
    const foreign = { ...ENTRY, id: "e2", tableId: "tbl-other" };
    const client = db({ role: "OWNER", entry: foreign });

    const out = await convertEntryToTask(client as unknown as PrismaClient, input);

    expect(out).toEqual({ error: "NOT_FOUND", message: "Entry not found" });
    expect(client.task.create).not.toHaveBeenCalled();
    expect(client.spaceEntryLink.create).not.toHaveBeenCalled();
    expect(publishTaskChange).not.toHaveBeenCalled();
  });
});
