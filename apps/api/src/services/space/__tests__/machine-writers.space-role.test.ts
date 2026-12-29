// What writes into a table of a space by itself does so with the present role of the person who made it (spec 088):
// processes, synchronisations, Google Sheets and workflow steps. Data APIs and forms have their own tests.
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FormProcessTemplateSpec, PullMappingConfig } from "@axon/shared-types";
import type { ExternalRecord } from "../../../integrations/base/adapter.js";

const outside = vi.hoisted(() => {
  process.env["ENCRYPTION_KEY"] ??= "0".repeat(64);
  return {
    records: [] as { id: string; entity: string; fields: Record<string, unknown> }[],
    sync: null as ((job: { data: unknown }) => Promise<unknown>) | null,
    sheet: { headers: ["Title", "New"], rows: [["From the sheet", "x"]] },
  };
});
vi.mock("../../../lib/worker-factory.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/worker-factory.js")>()),
  createWorker: (name: string, run: (job: { data: unknown }) => Promise<unknown>) => {
    if (name === "integration-sync") outside.sync = run;
    return { on: () => undefined };
  },
}));
vi.mock("../../../integrations/base/adapter.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../integrations/base/adapter.js")>()),
  getAdapter: () => ({ fetchRecords: async (): Promise<ExternalRecord[]> => outside.records as ExternalRecord[] }),
}));
vi.mock("../../../lib/crypto.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../lib/crypto.js")>()),
  decryptCredentials: () => ({}),
}));
vi.mock("../../google-sheets/client.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../google-sheets/client.js")>()),
  getOAuth2Client: async () => ({}),
}));
vi.mock("../../google-sheets/google-sheets.service.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../google-sheets/google-sheets.service.js")>()),
  readTab: async () => outside.sheet,
}));
vi.mock("../../google-sheets/queue.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../google-sheets/queue.js")>()),
  enqueueImmediateSync: async () => undefined,
}));

import { prisma } from "../../../__tests__/setup.js";
import { accessWorld, type AccessWorld } from "../../project-access/__tests__/world.js";
import { createFromSpec, updateFromSpec } from "../../form-process/template.service.js";
import { triggerInstance } from "../../form-process/engine.service.js";
import { createMapping, updateMapping } from "../../integration.service.js";
import { createPullMapping } from "../../google-sheets/mapping.service.js";
import { runPull } from "../../google-sheets/pull.service.js";
import { recordUpdate } from "../../../lib/workflow/actions/record-update.js";
import { spaceEntrySetField } from "../../../lib/workflow/actions/space-entry-set-field.js";
import { contextIn, eventFor, seedRunIn } from "../../../lib/workflow/actions/__tests__/create-actions-fixtures.js";
import { spaceIn, type SpaceWorld } from "./space-world.js";
import "../../../workers/integration-sync.worker.js";

let w: AccessWorld;
let s: SpaceWorld;
let reader: string;
let maria: string;

const refused = { error: "FORBIDDEN", message: "You need the contributor role in this space to do this" };
const plainTable = async () =>
  (await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: "Plain", createdById: w.owner } })).id;
const titles = async () => (await s.entries()).map((entry) => entry.title);

/** Gives their role the right to manage integrations. */
async function integrates(userId: string): Promise<string> {
  const { roleId } = await prisma.workspaceMember.findFirstOrThrow({ where: { userId } });
  await prisma.workspaceRole.update({ where: { id: roleId! }, data: { capabilities: { view_projects: "workspace", manage_integrations: true } } });
  return userId;
}

beforeEach(async () => {
  w = await accessWorld();
  s = await spaceIn(w);
  reader = await integrates(await w.person("Rita", { view: "workspace" }));
  maria = await integrates(await w.person("Maria", { view: "workspace" }));
  await s.give(maria, "contributor");
});

describe("a process that keeps its record in a space", () => {
  const spec = async (masterTableId: string): Promise<FormProcessTemplateSpec> => {
    const answers = await plainTable();
    const form = await prisma.form.create({
      data: { workspaceId: w.workspaceId, slug: `f-${answers}`, name: "Order", tableId: answers, status: "published", createdById: w.owner, fields: [], fieldMappings: [] },
    });
    const node = (ref: string) => ({ ref, formId: form.id, label: ref, ownerResolver: { type: "user" as const, userId: w.owner } });
    return {
      name: "Order",
      triggerFormRef: "start",
      masterTableId,
      nodes: [node("start"), { ...node("check"), isTerminal: true }],
      edges: [{ fromRef: "start", toRef: "check", kind: "forward", trigger: "on_submit" }],
    };
  };
  const make = async (userId: string, tableId: string) => createFromSpec(prisma, w.workspaceId, userId, await spec(tableId));
  const madeBy = async (userId: string, tableId: string) => {
    const made = await make(userId, tableId);
    if (!("data" in made) || !("templateId" in made.data)) throw new Error(JSON.stringify(made));
    return made.data.templateId;
  };

  it("is saved only by somebody who may write there", async () => {
    expect(await make(reader, s.tableId)).toMatchObject(refused);
    const id = await madeBy(reader, await plainTable());
    expect(await updateFromSpec(prisma, id, reader, { masterTableId: s.tableId })).toMatchObject(refused);
    // The table it has already is not asked again.
    const ofMaria = await madeBy(maria, s.tableId);
    expect(await updateFromSpec(prisma, ofMaria, reader, { name: "Other", masterTableId: s.tableId })).toHaveProperty("data");
  });

  it("starts for everybody, and for nobody when its maker lost the role", async () => {
    const id = await madeBy(maria, s.tableId);
    await prisma.formProcessTemplate.update({ where: { id }, data: { status: "PUBLISHED" } });
    expect(await triggerInstance(prisma, id, reader, {})).toHaveProperty("data");
    await s.take(maria);
    expect(await triggerInstance(prisma, id, reader, {})).toEqual({
      error: "FORBIDDEN",
      message: "This process cannot save its record: Stopped: Maria no longer has the contributor role in the space Ideas.",
    });
    expect(await titles()).toHaveLength(1);
    expect(await prisma.formProcessInstance.count({ where: { templateId: id } })).toBe(1);
  });
});

const stoppedNotices = async () =>
  (await prisma.notification.findMany({ where: { type: "integration.stopped" }, select: { userId: true } })).map(({ userId }) => userId).sort();

describe("a synchronisation into a space", () => {
  const integrationOf = async (createdById: string) =>
    (await prisma.integration.create({ data: { workspaceId: w.workspaceId, provider: "GENERIC_REST", name: "Shop", credentials: "x", config: {}, createdById } })).id;
  const mapping = (tableId: string) => ({
    direction: "INBOUND", sourceEntity: "order", targetEntity: "base_table", fieldMap: { name: s.titleId },
    config: { baseTableId: tableId, action: "upsert", keyFieldId: s.titleId },
  });
  const sync = async (integrationId: string, triggeredBy: string, ...names: string[]) => {
    outside.records = names.map((name) => ({ id: name, entity: "order", fields: { name } }));
    await outside.sync!({ data: { integrationId, triggeredBy } });
    return prisma.integrationSyncLog.findFirstOrThrow({ where: { integrationId }, orderBy: { startedAt: "desc" } });
  };

  it("is saved only by somebody who may write there", async () => {
    const id = await integrationOf(maria);
    expect(await createMapping(prisma, id, reader, mapping(s.tableId))).toMatchObject(refused);
    const plain = await createMapping(prisma, id, reader, mapping(await plainTable()));
    if (!("data" in plain)) throw new Error(plain.message);
    expect(await updateMapping(prisma, id, plain.data.id, reader, { config: mapping(s.tableId).config })).toMatchObject(refused);
  });

  it("writes with the role of its maker, whoever starts it, and says in the log why not", async () => {
    const id = await integrationOf(maria);
    expect(await createMapping(prisma, id, maria, mapping(s.tableId))).toHaveProperty("data");
    await sync(id, reader, "One");
    expect(await s.entries()).toMatchObject([{ title: "One", createdById: maria }]);

    // Entries of others stay as they are; a contributor changes only their own.
    const foreign = await s.entry(w.owner, "Two");
    const before = await prisma.baseRecord.findUniqueOrThrow({ where: { id: foreign } });
    expect(JSON.stringify((await sync(id, w.owner, "Two")).errors)).toContain("Maria");
    expect(await prisma.baseRecord.findUniqueOrThrow({ where: { id: foreign } })).toEqual(before);

    await s.take(maria);
    // One line for the mapping, however many records come, and one notice, however often it runs.
    const { errors } = await sync(id, w.owner, "Three", "Four");
    expect(errors).toHaveLength(1);
    expect(JSON.stringify(errors)).toContain("no longer has the contributor role");
    await sync(id, w.owner, "Five");
    expect(await stoppedNotices()).toEqual([maria, w.owner].sort());
    expect(await titles()).toEqual(["One", "Two"]);
  });
});

describe("Google Sheets into a space", () => {
  const config = (tableId: string): PullMappingConfig => ({
    kind: "pull", spreadsheetId: "sheet", sheetId: 0, sheetTitleSnapshot: "Tab", targetBaseTableId: tableId, keyColumnIndex: 0,
    columnMap: [{ columnIndex: 0, baseFieldId: s.titleId, lastHeader: "Title" }], intervalMinutes: 5, maxRows: 100, onMissing: "keep",
    lastHeadersSnapshot: ["Title"],
  } as PullMappingConfig);
  const connect = (createdById: string) =>
    prisma.integration.create({ data: { workspaceId: w.workspaceId, provider: "GOOGLE_SHEETS", name: "Sheets", credentials: "x", config: {}, createdById } });

  it("adds columns, so it needs a manager of the space, at the save and at every run", async () => {
    await connect(maria);
    const input = { workspaceId: w.workspaceId, userId: maria, config: config(s.tableId) };
    expect(await createPullMapping(prisma, input)).toMatchObject({ error: "FORBIDDEN" });

    await s.take(maria);
    await s.give(maria, "manager");
    const made = await createPullMapping(prisma, input);
    if ("error" in made) throw new Error(made.message);
    expect(await runPull(prisma, made.data.id)).toMatchObject({ rowsUpserted: 1 });
    expect(await titles()).toEqual(["From the sheet"]);

    await s.take(maria);
    await s.give(maria, "contributor");
    outside.sheet = { headers: ["Title", "New", "Newer"], rows: [["Again", "x", "y"]] };
    const fields = () => prisma.baseField.count({ where: { tableId: s.tableId } });
    const before = await fields();
    expect(await runPull(prisma, made.data.id)).toMatchObject({ status: "error", errorMessage: "Stopped: Maria no longer manages the space Ideas." });
    expect(await fields()).toBe(before);
    expect(await titles()).toEqual(["From the sheet"]);
    await runPull(prisma, made.data.id);
    expect(await stoppedNotices()).toEqual([maria, w.owner].sort());
  });
});

describe("a workflow that changes an entry", () => {
  const approvedAuthority = { kind: "approved-workflow" as const, approvalId: "a" };

  it("changes the entries its owner may change, and others only when an admin approved it", async () => {
    const [own, foreign] = [await s.entry(maria, "own"), await s.entry(w.owner, "foreign")];
    const run = await seedRunIn(w.workspaceId, maria);
    const update = (entryId: string, approved = false) =>
      recordUpdate.run(
        contextIn(run, w.workspaceId, maria, { tableId: s.tableId, recordId: entryId, values: { [s.titleId]: "changed" } }, {
          event: eventFor(w.workspaceId, maria, { kind: "none", id: null }),
          ...(approved ? { approvedAuthority } : {}),
        }),
      );
    const setField = (entryId: string, approved = false) =>
      spaceEntrySetField.run(
        contextIn(run, w.workspaceId, maria, { fieldId: s.titleId, value: "set" }, {
          event: eventFor(w.workspaceId, maria, { kind: "entry", id: entryId }, "space_entry.updated"),
          ...(approved ? { approvedAuthority } : {}),
        }),
      );

    for (const change of [update, setField]) {
      expect(await change(own)).toMatchObject({ status: "succeeded" });
      expect(await change(foreign)).toMatchObject({ status: "failed", plainReason: "The workflow's owner may change only their own and assigned entries of this space" });
    }
    expect(await titles()).toEqual(["set", "foreign"]);
    expect(await update(foreign, true)).toMatchObject({ status: "succeeded" });
    expect(await setField(foreign, true)).toMatchObject({ status: "succeeded" });
  });
});
