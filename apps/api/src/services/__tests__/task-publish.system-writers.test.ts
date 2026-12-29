/**
 * Spec 080, T036: the system paths that write task rows publish each change once, after their
 * transaction commits, and a rolled-back transaction publishes nothing. These paths have no
 * database-backed test of their own, so Prisma is a small stub here. The publisher is a spy
 * (it sends nothing), so each test shows what is published and when.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";
import type { PrismaClient } from "@prisma/client";
import type { InstantiateTemplateInput } from "@axon/shared-types";
import { instantiateTemplate } from "../template-instantiation.service.js";
import { reopenTaskWithReason } from "../process/error-log.service.js";
import { cloneTemplate } from "../process/template.service.js";
import { executeTemplateActions } from "../page/page-template-action.service.js";
import { publishTaskChange, publishTaskChanges, type TaskChange } from "../task-events.js";

const { createRecord } = vi.hoisted(() => ({ createRecord: vi.fn(async () => ({ data: { id: "rec1" } })) }));
vi.mock("../base/base-record.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../base/base-record.service.js")>()),
  createRecord,
}));

vi.mock("../task-events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../task-events.js")>();
  const none = async () => ({ enqueued: 0, chainStopped: [] });
  return { ...actual, publishTaskChange: vi.fn(none), publishTaskChanges: vi.fn(none) };
});

vi.mock("../project-access/index.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../project-access/index.js")>();
  const member = { role: "MEMBER" };
  return {
    ...actual,
    openTask: vi.fn(async () => ({ member })),
    openProject: vi.fn(async (_db: unknown, id: string) =>
      id === "foreign-project"
        ? { error: "NOT_FOUND", message: "Project not found" }
        : { project: { id, workspaceId: "ws1" }, member },
    ),
  };
});

vi.mock("../administrators.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../administrators.js")>()),
  refuseWithoutRight: vi.fn(async () => null),
}));

vi.mock("../permission-resolver.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../permission-resolver.service.js")>()),
  hasCapability: vi.fn(async () => true),
}));

vi.mock("../../edition/entitlements.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../edition/entitlements.js")>();
  return {
    ...actual,
    assertCanCreate: vi.fn(async () => ({ ok: true })),
    assertCapability: vi.fn(async () => ({ ok: true })),
  };
});

vi.mock("../../lib/slug.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../lib/slug.js")>();
  return { ...actual, generateUniqueProjectSlug: vi.fn(async () => "plan-slug") };
});

type Row = Record<string, unknown>;

let seq = 0;
/** A created task row: the fields the publisher and the callers read. */
function taskRow(data: Row): Row {
  seq += 1;
  return {
    id: `task-${seq}`,
    workspaceId: data["workspaceId"],
    projectId: data["projectId"],
    sectionId: data["sectionId"] ?? null,
    parentTaskId: data["parentTaskId"] ?? null,
    title: data["title"],
    status: data["status"],
    priority: data["priority"],
    assigneeId: data["assigneeId"] ?? null,
    creatorId: data["creatorId"],
    dueDate: data["dueDate"] ?? null,
  };
}

/** The changes handed to publishTaskChanges, across all its calls. */
function publishedChanges(): TaskChange[] {
  return vi.mocked(publishTaskChanges).mock.calls.flatMap(([, changes]) => changes);
}

beforeEach(() => {
  vi.clearAllMocks();
});

// ─── instantiateTemplate ────────────────────────────────────

function templateRow() {
  return {
    id: "tpl",
    workspaceId: "ws1",
    name: "Plan",
    components: [],
    structure: {
      sections: [
        {
          key: "s1",
          name: "Sec",
          sortOrder: 0,
          tasks: [
            { key: "t1", title: "Task A", sortOrder: 0 },
            { key: "t2", title: "Task B", sortOrder: 1 },
          ],
        },
      ],
    },
  };
}

/** The transaction client: two tasks in one project section. `failAfter` makes the write after N tasks throw. */
function instantiationTx(opts: { failAfter?: number } = {}): Row {
  let writes = 0;
  return {
    template: { findUnique: vi.fn(async () => templateRow()) },
    project: {
      create: vi.fn(async ({ data }: { data: Row }) => ({
        id: "p1",
        name: data["name"],
        slug: data["slug"],
        workspaceId: data["workspaceId"],
      })),
    },
    section: { create: vi.fn(async () => ({ id: "sec1" })) },
    task: {
      create: vi.fn(async ({ data }: { data: Row }) => {
        writes += 1;
        if (opts.failAfter !== undefined && writes > opts.failAfter) throw new Error("write failed");
        return taskRow(data);
      }),
    },
  };
}

/** The root client: `order` records "commit" when the transaction's callback has finished. */
function instantiationDb(tx: Row, order: string[]): PrismaClient {
  return {
    workspaceMember: { findFirst: vi.fn(async () => ({ id: "m1" })) },
    $transaction: vi.fn(async (fn: (client: Row) => Promise<unknown>) => {
      const result = await fn(tx);
      order.push("commit");
      return result;
    }),
    template: { update: vi.fn(() => Promise.resolve({})) },
  } as unknown as PrismaClient;
}

const instantiateInput = { workspaceId: "ws1", name: "Plan", variables: {} } as InstantiateTemplateInput;

describe("instantiateTemplate publishes its tasks after the transaction commits (T036)", () => {
  it("publishes each created task once, after the commit", async () => {
    const order: string[] = [];
    vi.mocked(publishTaskChanges).mockImplementationOnce(async () => {
      order.push("publish");
      return { enqueued: 0, chainStopped: [] };
    });

    const out = await instantiateTemplate(instantiationDb(instantiationTx(), order), "tpl", "u1", instantiateInput);

    expect(out).toMatchObject({ data: { totalTasksCreated: 2 } });
    expect(order).toEqual(["commit", "publish"]);
    expect(publishTaskChanges).toHaveBeenCalledTimes(1);
    const changes = publishedChanges();
    expect(changes.map((c) => c.kind)).toEqual(["created", "created"]);
    expect(changes.map((c) => c.task.title)).toEqual(["Task A", "Task B"]);
  });

  it("a rolled-back instantiation publishes nothing, though one of its tasks was already written", async () => {
    const out = await instantiateTemplate(
      instantiationDb(instantiationTx({ failAfter: 1 }), []),
      "tpl",
      "u1",
      instantiateInput,
    );

    expect(out).toMatchObject({ error: "INSTANTIATION_FAILED" });
    expect(publishTaskChanges).not.toHaveBeenCalled();
    expect(publishTaskChange).not.toHaveBeenCalled();
  });
});

// ─── reopenTaskWithReason ───────────────────────────────────

const doneTask = {
  id: "t1",
  status: "done",
  workspaceId: "ws1",
  projectId: "p1",
  sectionId: null,
  parentTaskId: null,
  title: "Ship it",
  priority: "MEDIUM",
  assigneeId: null,
  creatorId: "u1",
  dueDate: null,
  project: { id: "p1", processTemplateId: null },
};

function reopenDb(opts: { failProjectUpdate?: boolean }): PrismaClient {
  const tx = {
    task: { update: vi.fn(async ({ data }: { data: Row }) => ({ ...doneTask, ...data })) },
    project: {
      update: vi.fn(async () => {
        if (opts.failProjectUpdate) throw new Error("write failed");
        return {};
      }),
    },
    processErrorLog: { create: vi.fn() },
  };
  return {
    task: { findUnique: vi.fn(async () => doneTask) },
    $transaction: vi.fn(async (fn: (client: Row) => Promise<unknown>) => fn(tx)),
  } as unknown as PrismaClient;
}

describe("reopenTaskWithReason publishes the status reset after its transaction commits (T036)", () => {
  it("publishes one updated change that names the status", async () => {
    const db = reopenDb({});

    const out = await reopenTaskWithReason(db, "t1", "u1", undefined, undefined);

    expect(out).toMatchObject({ data: { taskId: "t1", status: "todo" } });
    expect(publishTaskChange).toHaveBeenCalledTimes(1);
    const [client, change] = vi.mocked(publishTaskChange).mock.calls[0]!;
    expect(client).toBe(db);
    expect(change.kind).toBe("updated");
    if (change.kind === "updated") {
      expect(change.changed).toEqual(["status"]);
      expect(change.changes).toEqual({ status: "todo" });
      expect(change.before.status).toBe("done");
      expect(change.actorId).toBe("u1");
    }
    expect(change.task.status).toBe("todo");
  });

  it("a reopen that fails in its transaction publishes nothing", async () => {
    await expect(reopenTaskWithReason(reopenDb({ failProjectUpdate: true }), "t1", "u1", undefined, undefined)).rejects.toThrow(
      "write failed",
    );
    expect(publishTaskChange).not.toHaveBeenCalled();
  });
});

// ─── executeTemplateActions (create_tasks) ──────────────────

describe("executeTemplateActions publishes the tasks of its create_tasks action (T036)", () => {
  const actions = [
    { type: "create_tasks", order: 0, config: { projectId: "p1", tasks: [{ title: "A" }, { title: "B" }] } },
  ];
  // Project p1, section s1 and table tbl1 belong to workspace ws1; every other id is foreign.
  function taskDb() {
    return {
      project: {
        findFirst: vi.fn(async ({ where }: { where: Row }) =>
          where["id"] === "p1" && where["workspaceId"] === "ws1" ? { id: "p1" } : null,
        ),
      },
      section: {
        findFirst: vi.fn(async ({ where }: { where: Row }) => (where["id"] === "s1" ? { id: "s1" } : null)),
      },
      baseTable: {
        findFirst: vi.fn(async ({ where }: { where: Row }) =>
          where["id"] === "tbl1" && where["workspaceId"] === "ws1" ? { id: "tbl1" } : null,
        ),
        findMany: vi.fn(async () => [{ id: "tbl1" }]),
      },
      space: { findFirst: vi.fn(async () => null) },
      baseRecord: { create: vi.fn(async () => ({ id: "rec1" })) },
      task: { create: vi.fn(async ({ data }: { data: Row }) => taskRow(data)) },
    };
  }

  it("publishes the batch once when the caller gave no list", async () => {
    const out = await executeTemplateActions(taskDb(), actions, {}, "u1", "ws1");

    expect(out[0]).toMatchObject({ status: "ok", output: { taskCount: 2 } });
    expect(publishTaskChanges).toHaveBeenCalledTimes(1);
    expect(publishedChanges().map((c) => c.kind)).toEqual(["created", "created"]);
  });

  it("hands its changes to a caller that publishes after its own commit", async () => {
    const list: TaskChange[] = [];

    await executeTemplateActions(taskDb(), actions, {}, "u1", "ws1", undefined, list);

    expect(list.map((c) => c.kind)).toEqual(["created", "created"]);
    expect(publishTaskChanges).not.toHaveBeenCalled();
  });

  it("a project id from a variable that is not in this workspace is refused: nothing written, nothing published", async () => {
    const db = taskDb();
    const out = await executeTemplateActions(
      db,
      [{ type: "create_tasks", order: 0, config: { projectId: "{{pid}}", tasks: [{ title: "A" }] } }],
      { pid: "foreign-project" },
      "u1",
      "ws1",
    );

    expect(out[0]).toMatchObject({ status: "error" });
    expect(db.task.create).not.toHaveBeenCalled();
    expect(publishTaskChanges).not.toHaveBeenCalled();
  });

  it("a section from a variable that is not in the project is refused: nothing written, nothing published", async () => {
    const db = taskDb();
    const out = await executeTemplateActions(
      db,
      [{ type: "create_tasks", order: 0, config: { projectId: "p1", tasks: [{ title: "A", sectionId: "{{sid}}" }] } }],
      { sid: "foreign-section" },
      "u1",
      "ws1",
    );

    expect(out[0]).toMatchObject({ status: "error" });
    expect(db.task.create).not.toHaveBeenCalled();
    expect(publishTaskChanges).not.toHaveBeenCalled();
  });

  it("a table id from a variable that is not in this workspace is refused: no record written", async () => {
    const db = taskDb();
    const out = await executeTemplateActions(
      db,
      [{ type: "create_records", order: 0, config: { tableId: "{{tid}}", records: [{ values: { a: 1 } }] } }],
      { tid: "foreign-table" },
      "u1",
      "ws1",
    );

    expect(out[0]).toMatchObject({ status: "error" });
    expect(db.baseRecord.create).not.toHaveBeenCalled();
  });

  it("control: a table of this workspace takes its records", async () => {
    const db = taskDb();
    const out = await executeTemplateActions(
      db,
      [{ type: "create_records", order: 0, config: { tableId: "tbl1", records: [{ values: { a: 1 } }] } }],
      {},
      "u1",
      "ws1",
    );

    expect(out[0]).toMatchObject({ status: "ok", output: { recordIds: ["rec1"] } });
    expect(createRecord).toHaveBeenCalledWith(db, { tableId: "tbl1", values: { a: 1 }, createdById: "u1" });
  });
});

// ─── cloneTemplate (process template instantiation) ─────────

function cloneSource() {
  return {
    id: "pt1",
    workspaceId: "ws1",
    project: {
      name: "Onboarding",
      slug: "onboarding",
      description: null,
      color: null,
      icon: null,
      defaultView: "BOARD",
      documentSections: null,
      sections: [{ id: "s1", name: "Sec", color: null, sortOrder: 0, isCollapsed: false }],
      tasks: [
        {
          id: "t1",
          title: "Step",
          parentTaskId: null,
          sectionId: "s1",
          description: null,
          priority: "MEDIUM",
          sortOrder: 0,
          globalSortOrder: 0,
          estimateMinutes: null,
          processGuidance: null,
          checklistItems: [
            {
              title: "Check",
              sortOrder: 0,
              isRecurring: false,
              dueDate: null,
              assigneeId: null,
              mandatory: false,
              conditionalRule: null,
            },
          ],
        },
      ],
    },
  };
}

describe("cloneTemplate publishes the tasks it copies after its transaction commits (T036)", () => {
  it("publishes each copied task once, as a created change in the clone", async () => {
    const tx = {
      project: {
        create: vi.fn(async ({ data }: { data: Row }) => ({
          id: "np",
          name: data["name"],
          slug: data["slug"],
          workspaceId: data["workspaceId"],
        })),
      },
      section: { create: vi.fn(async () => ({ id: "ns1" })) },
      task: { create: vi.fn(async ({ data }: { data: Row }) => taskRow(data)) },
    };
    const db = {
      processTemplate: { findUnique: vi.fn(async () => cloneSource()) },
      $transaction: vi.fn(async (fn: (client: Row) => Promise<unknown>) => fn(tx)),
    } as unknown as PrismaClient;

    const out = await cloneTemplate(db, "pt1", "u1", "Clone");

    expect(out).toMatchObject({ data: { projectId: "np" } });
    expect(publishTaskChanges).toHaveBeenCalledTimes(1);
    const changes = publishedChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0]?.kind).toBe("created");
    expect(changes[0]?.task.projectId).toBe("np");
  });
});
