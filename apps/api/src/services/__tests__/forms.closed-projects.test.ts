import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../routes/__tests__/closed-project-world.js";
import { createAutomation, executeFormAutomations, listAutomations, updateAutomation } from "../form-automation.service.js";
import {
  exportSubmissionsCsv, getForm, getLinkedForms, linkForm, listSubmissions, loadPublicFormByToken, submitForm, unlinkForm,
} from "../form.service.js";
import { resolveOptions } from "../option-source.service.js";
import { listRecords } from "../base/base-record.service.js";

// Forms of a workspace where some projects are closed to Lena.
let w: ClosedProjectWorld;
let formId: string;

function ok<T>(result: { data: T } | { error: string; message: string }): T {
  if ("error" in result) throw new Error(`${result.error}: ${result.message}`);
  return result.data;
}

async function form(over: Partial<Prisma.FormUncheckedCreateInput> = {}): Promise<string> {
  const row = await prisma.form.create({
    data: {
      workspaceId: w.workspaceId, slug: `f-${Math.random().toString(36).slice(2)}`, name: "Request", tableId: w.tableId, status: "published",
      createdById: w.olaf.id, fields: [], fieldMappings: [], ...over,
    },
  });
  return row.id;
}

beforeEach(async () => {
  w = await closedProjectWorld();
  formId = await form();
});

describe("option lists", () => {
  it("offer the projects and sections the person can open, and none in a public form", async () => {
    const source = async (entityType: string) =>
      (await prisma.optionSource.create({ data: { workspaceId: w.workspaceId, name: entityType, type: "entity_list", entityType, createdById: w.olaf.id } })).id;
    const [projects, sections] = [await source("projects"), await source("sections")];
    const labels = async (id: string, viewerId: string | null) =>
      ok(await resolveOptions(prisma, id, w.workspaceId, viewerId)).map((option) => option.label);
    expect(await labels(projects, w.lena.id)).toEqual(["ZZOPEN"]);
    expect(await labels(sections, w.lena.id)).toEqual(["ZZOPEN section"]);
    expect(await labels(projects, w.olaf.id)).toHaveLength(3);
    expect(await labels(projects, null)).toEqual([]);
    expect(await labels(sections, null)).toEqual([]);

    const field = { key: "project", type: "select", label: "Project", required: false, optionSourceId: projects };
    await form({ publicEnabled: true, publicToken: "zz-public", fields: [field] });
    expect(ok(await loadPublicFormByToken(prisma, "zz-public")).fields).toMatchObject([{ key: "project", options: [] }]);
  });
});

describe("a form that creates tasks", () => {
  const action = (projectId: string) => ({ type: "create_task", config: { projectId, title: "From a form" } });
  const input = (projectId: string) => ({ name: "Task", triggerType: "submission_created", actions: [action(projectId)] });
  const run = (userId: string, values: Record<string, unknown> = {}) =>
    executeFormAutomations(prisma, formId, "submission_created", { values, userId, workspaceId: w.workspaceId });
  const tasksIn = (projectId: string) => prisma.task.count({ where: { projectId, title: "From a form" } });

  it("is saved only for a project that is open to the person who saves it", async () => {
    const missing = { error: "NOT_FOUND", message: "Project not found" };
    expect(await createAutomation(prisma, formId, w.lena.id, input(w.b.projectId))).toEqual(missing);
    expect(await createAutomation(prisma, formId, w.lena.id, input("no-such-project"))).toEqual(missing);
    const { id } = ok(await createAutomation(prisma, formId, w.lena.id, input(w.a.projectId)));
    expect(await updateAutomation(prisma, id, w.lena.id, { actions: [action(w.b.projectId)] })).toEqual(missing);

    // Nils can open no project; the task is made all the same, because Lena saved the action.
    expect((await run(w.nils.id)).results).toMatchObject([{ status: "ok" }]);
    expect(await tasksIn(w.a.projectId)).toBe(1);
  });

  it("asks for the person who saved the action when an answer names the project", async () => {
    const { id } = ok(await createAutomation(prisma, formId, w.lena.id, input("{{project}}")));
    expect((await run(w.olaf.id, { project: w.b.projectId })).results).toMatchObject([{ status: "error" }]);
    expect((await run(w.olaf.id, { project: w.a.projectId })).results).toMatchObject([{ status: "ok" }]);
    expect([await tasksIn(w.b.projectId), await tasksIn(w.a.projectId)]).toEqual([0, 1]);

    // Tarek sees every project. Once he saves the action, his access counts.
    ok(await updateAutomation(prisma, id, w.tarek.id, { actions: [action("{{project}}")] }));
    expect((await run(w.lena.id, { project: w.b.projectId })).results).toMatchObject([{ status: "ok" }]);
  });

  it("makes the task for nobody when the role of the person named shows no projects", async () => {
    const actions = [{ type: "create_task", config: { projectId: w.a.projectId, title: "From a form", assigneeField: "who" } }];
    ok(await createAutomation(prisma, formId, w.lena.id, { ...input(w.a.projectId), actions }));
    for (const who of [w.nils.id, w.tarek.id]) await run(w.lena.id, { who });
    const made = await prisma.task.findMany({ where: { title: "From a form" }, orderBy: { createdAt: "asc" }, select: { assigneeId: true } });
    expect(made).toEqual([{ assigneeId: null }, { assigneeId: w.tarek.id }]);
  });

  it("does not show a closed project in the list of actions", async () => {
    ok(await createAutomation(prisma, formId, w.olaf.id, input(w.b.projectId)));
    ok(await createAutomation(prisma, formId, w.olaf.id, input(w.a.projectId)));
    const configs = async (viewerId: string) => ok(await listAutomations(prisma, formId, viewerId)).map(({ actions }) => actions[0]?.config);
    expect(await configs(w.lena.id)).toEqual([
      { projectId: null, closed: true, title: "From a form" },
      { projectId: w.a.projectId, title: "From a form" },
    ]);
    expect(await configs(w.olaf.id)).toMatchObject([{ projectId: w.b.projectId }, { projectId: w.a.projectId }]);
  });

  it("keeps a closed project when somebody saves the actions as they were shown", async () => {
    const { id } = ok(await createAutomation(prisma, formId, w.olaf.id, { ...input(w.b.projectId), actions: [action(w.b.projectId), action(w.a.projectId)] }));
    const stored = async () => (await prisma.formAutomation.findUniqueOrThrow({ where: { id } })).actions as { config: { projectId?: string; title: string } }[];
    const [shown] = ok(await listAutomations(prisma, formId, w.lena.id));
    const [closed, open] = shown!.actions;
    const missing = { error: "NOT_FOUND", message: "Project not found" };

    // The other action changed, one was added, and the order as well.
    const renamed = { ...open!, config: { ...open!.config, title: "Renamed" } };
    ok(await updateAutomation(prisma, id, w.lena.id, { name: "New name", actions: [renamed, closed, action(w.a.projectId)] }));
    expect(await stored()).toEqual([{ ...action(w.a.projectId), config: { projectId: w.a.projectId, title: "Renamed" } }, action(w.b.projectId), action(w.a.projectId)]);
    expect((await run(w.nils.id)).results).toMatchObject([{ status: "ok" }]);
    expect(await tasksIn(w.b.projectId)).toBe(1);

    // Changed, doubled or invented, it would be a new use of that project.
    const changed = { ...closed!, config: { ...closed!.config, title: "Other" } };
    for (const actions of [[changed], [closed, closed], [{ ...closed!, config: { projectId: null, closed: true } }]]) {
      expect(await updateAutomation(prisma, id, w.lena.id, { actions })).toEqual(missing);
    }
    expect(await createAutomation(prisma, formId, w.lena.id, { ...input("x"), actions: [closed] })).toEqual(missing);
    expect(await stored()).toHaveLength(3);
  });
});

describe("links of a form", () => {
  it("name open projects and pages only, and are made and removed for open ones only", async () => {
    for (const [type, id] of [["project", w.a.projectId], ["project", w.b.projectId], ["page", w.b.pageId], ["space", w.spaceId]] as const) {
      ok(await linkForm(prisma, formId, w.olaf.id, type, id));
    }
    const { links } = ok(await getForm(prisma, formId, w.lena.id)) as { links: { entityId: string | null; closed?: true }[] };
    expect(links.map((link) => link.entityId ?? "closed").sort()).toEqual([w.a.projectId, w.spaceId, "closed", "closed"].sort());

    expect(ok(await getLinkedForms(prisma, "project", w.a.projectId, w.lena.id))).toHaveLength(1);
    expect(ok(await getLinkedForms(prisma, "project", w.b.projectId, w.lena.id))).toEqual([]);
    expect(await linkForm(prisma, formId, w.lena.id, "project", w.c.projectId)).toEqual({ error: "NOT_FOUND", message: "Entity not found" });
    expect(await unlinkForm(prisma, formId, w.lena.id, "project", w.b.projectId)).toEqual({ error: "NOT_FOUND", message: "Link not found" });
    expect(await prisma.formLink.count({ where: { formId } })).toBe(4);
    expect(await unlinkForm(prisma, formId, w.lena.id, "project", w.a.projectId)).toHaveProperty("data");
  });
});

describe("where a form was opened from", () => {
  it("is hidden in lists, the CSV file and records when it is a closed project", async () => {
    const from = (entityId: string, entityName: string) => ({ type: "project", entityId, entityName });
    ok(await submitForm(prisma, formId, w.olaf.id, {}, from(w.a.projectId, "ZZOPEN")));
    const secret = ok(await submitForm(prisma, formId, w.olaf.id, {}, from(w.c.projectId, "ZZCLOSED team")));

    const names = async (viewerId: string) =>
      (ok(await listSubmissions(prisma, formId, viewerId)).items as { sourceEntityName: string | null }[]).map((item) => item.sourceEntityName);
    expect((await names(w.lena.id)).sort()).toEqual(["ZZOPEN", null].sort());
    expect((await names(w.olaf.id)).sort()).toEqual(["ZZCLOSED team", "ZZOPEN"]);
    // The action "set submission status" writes over the kind of the source.
    await prisma.formSubmission.update({ where: { id: secret.submissionId }, data: { sourceType: "approved" } });
    expect(await names(w.lena.id)).toContain(null);
    expect(await names(w.olaf.id)).toContain("ZZCLOSED team");

    const csv = ok(await exportSubmissionsCsv(prisma, formId, w.lena.id));
    expect(csv).toMatchObject({ count: 2, csv: expect.stringContaining("ZZOPEN") });
    expect(csv.csv).not.toContain("ZZCLOSED");
    expect(JSON.stringify(await listRecords(prisma, { kind: "custom", id: w.tableId }, { limit: 50 }))).not.toContain("ZZCLOSED");
  });

  it("is not named in the notice about the answer, which people without the project get too", async () => {
    await prisma.form.update({ where: { id: formId }, data: { createdById: w.lena.id, settings: { notifyOwner: true } } });
    ok(await submitForm(prisma, formId, w.olaf.id, {}, { type: "project", entityId: w.c.projectId, entityName: "ZZCLOSED team" }));
    const notice = await vi.waitFor(() =>
      prisma.notification.findFirstOrThrow({ where: { userId: w.lena.id, type: "form_submission" } }),
    );
    expect(JSON.stringify(notice)).not.toContain("ZZCLOSED");
  });

  it("is not noted when the person cannot open it", async () => {
    const { submissionId } = ok(await submitForm(prisma, formId, w.lena.id, {}, { type: "project", entityId: w.b.projectId, entityName: "Guess" }));
    expect(await prisma.formSubmission.findUnique({ where: { id: submissionId } })).toMatchObject({ sourceType: "direct", sourceEntityId: null, sourceEntityName: null });
  });
});
