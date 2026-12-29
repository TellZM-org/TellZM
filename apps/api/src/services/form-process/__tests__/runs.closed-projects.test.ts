import { beforeEach, describe, expect, it } from "vitest";
import type { FormProcessTemplateSpec } from "@axon/shared-types";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { openProject } from "../../project-access/index.js";
import { queryRange } from "../../calendar/master-calendar.service.js";
import { getDashboardSummary } from "../../dashboard.service.js";
import { getMyDashboard, getMyWork } from "../../my-work.service.js";
import { getProject } from "../../project.service.js";
import { updateTask } from "../../task.service.js";
import { getInstance, listInstances, submitStep, triggerInstance } from "../engine.service.js";
import { flattenInstancesForTable, flattenedToCsv } from "../instance-flatten.service.js";
import { getReviewDocumentByInstance } from "../review-document.service.js";
import { addNode, createFromSpec, updateFromSpec, updateNode } from "../template.service.js";

// Runs of a process with a project stage. Its projects are copies of B and C, which are closed to Lena.
let w: ClosedProjectWorld;
let formId: string;

function ok<T>(result: { data: T } | { error: string; message: string }): T {
  if ("error" in result) throw new Error(`${result.error}: ${result.message}`);
  return result.data;
}

/** Start (Olaf) → build, a project stage that Lena holds → check (Tarek), which makes a last project. */
function spec(processOfStage: string, processAtEnd: string): FormProcessTemplateSpec {
  return {
    name: "Order",
    triggerFormRef: "start",
    masterTableId: w.tableId,
    nameParts: { prependTemplateName: true, parts: [{ source: "project", field: "name" }] },
    nodes: [
      { ref: "start", formId, label: "Start", ownerResolver: { type: "user", userId: w.olaf.id } },
      { ref: "build", formId: "", nodeType: "project_step", processTemplateId: processOfStage, label: "Build", ownerResolver: { type: "user", userId: w.lena.id } },
      {
        ref: "check", formId, label: "Check", ownerResolver: { type: "user", userId: w.tarek.id }, isTerminal: true,
        onCompleteActions: [{ type: "clone_project_process", config: { process_template_id: processAtEnd } }],
      },
    ],
    edges: [
      { fromRef: "start", toRef: "build", kind: "forward", trigger: "on_submit" },
      { fromRef: "build", toRef: "check", kind: "forward", trigger: "on_submit" },
    ],
  };
}

beforeEach(async () => {
  w = await closedProjectWorld();
  await prisma.baseTable.update({ where: { id: w.tableId }, data: { primaryFieldId: w.titleFieldId } });
  const form = await prisma.form.create({
    data: { workspaceId: w.workspaceId, slug: "order", name: "Order", tableId: w.tableId, status: "published", createdById: w.olaf.id, fields: [], fieldMappings: [] },
  });
  formId = form.id;
});

async function start() {
  const created = ok(await createFromSpec(prisma, w.workspaceId, w.olaf.id, spec(w.b.processId, w.c.processId)));
  if (!("templateId" in created)) throw new Error(JSON.stringify(created));
  await prisma.formProcessTemplate.update({ where: { id: created.templateId }, data: { status: "PUBLISHED" } });
  const { instanceId } = ok(await triggerInstance(prisma, created.templateId, w.olaf.id, {}));
  const project = await prisma.project.findFirstOrThrow({ where: { sourceFormProcessInstanceId: instanceId } });
  return { templateId: created.templateId, instanceId, projectId: project.id };
}

/** Lena does the tasks of her stage; Tarek finishes the run. */
async function finish(run: { instanceId: string; projectId: string }) {
  for (const { id } of await prisma.task.findMany({ where: { projectId: run.projectId }, select: { id: true } })) {
    ok(await updateTask(prisma, id, w.lena.id, { status: "done" }));
  }
  ok(await submitStep(prisma, run.instanceId, "check", w.tarek.id, "s1", {}));
}

describe("a project stage", () => {
  it("can be finished by a holder who sees only their own projects", async () => {
    const run = await start();
    expect(await openProject(prisma, run.projectId, w.lena.id, "take_part")).toHaveProperty("project");
    expect(await openProject(prisma, w.b.projectId, w.lena.id, "read")).toHaveProperty("error");
    await finish(run);
    expect(await prisma.formProcessInstance.findUnique({ where: { id: run.instanceId } })).toMatchObject({ status: "COMPLETED" });
  });

  it("the projects of a run belong to whoever started it", async () => {
    const run = await start();
    await finish(run);
    const projects = await prisma.project.findMany({
      where: { sourceFormProcessInstanceId: run.instanceId }, include: { members: true }, orderBy: { createdAt: "asc" },
    });
    const people = projects.map(({ members }) => members.map(({ userId, role }) => [userId, role]));
    expect(people).toEqual([expect.arrayContaining([[w.olaf.id, "OWNER"], [w.lena.id, "MEMBER"]]), [[w.olaf.id, "OWNER"]]]);
  });

  it("the holder of a stage that has not begun is no member yet", async () => {
    const { templateId } = await start();
    await prisma.formProcessTemplate.update({
      where: { id: templateId },
      data: {
        nodes: JSON.parse(JSON.stringify([
          { ref: "start", formId, label: "Start", ownerResolver: { type: "user", userId: w.olaf.id } },
          { ref: "check", formId, label: "Check", ownerResolver: { type: "user", userId: w.tarek.id } },
          { ref: "build", formId: "", nodeType: "project_step", processTemplateId: w.b.processId, label: "Build", ownerResolver: { type: "user", userId: w.lena.id }, isTerminal: true },
        ])),
        edges: [{ fromRef: "start", toRef: "check", kind: "forward", trigger: "on_submit" }, { fromRef: "check", toRef: "build", kind: "forward", trigger: "on_submit" }],
      },
    });
    const { instanceId } = ok(await triggerInstance(prisma, templateId, w.olaf.id, {}));
    const { id } = await prisma.project.findFirstOrThrow({ where: { sourceFormProcessInstanceId: instanceId } });
    expect(await openProject(prisma, id, w.lena.id, "read")).toHaveProperty("error");
    ok(await submitStep(prisma, instanceId, "check", w.tarek.id, "s1", {}));
    expect(await openProject(prisma, id, w.lena.id, "read")).toHaveProperty("project");
  });
});

describe("a run with closed projects", () => {
  it("shows neither their names nor their ids, in the run, the lists, the file and the document", async () => {
    const run = await start();
    await finish(run);
    const made = await prisma.project.findMany({ where: { sourceFormProcessInstanceId: run.instanceId } });
    const everything = async (userId: string) =>
      JSON.stringify([
        ok(await getInstance(prisma, run.instanceId, userId)),
        ok(await listInstances(prisma, w.workspaceId, userId)),
        flattenedToCsv(ok(await flattenInstancesForTable(prisma, w.workspaceId, userId))),
        ok(await getReviewDocumentByInstance(prisma, run.instanceId, userId)),
      ]);
    const [nils, lena, olaf] = [await everything(w.nils.id), await everything(w.lena.id), await everything(w.olaf.id)];
    const hidden = ["ZZBUDGET", "ZZCLOSED", ...made.map(({ id }) => id)];
    expect(hidden.filter((word) => nils.includes(word))).toEqual([]);
    expect(hidden.filter((word) => olaf.includes(word))).toEqual(hidden);
    // Lena is a member of the first project and not of the one made at the end.
    expect(hidden.filter((word) => lena.includes(word))).toEqual(["ZZBUDGET", run.projectId]);
    expect(ok(await getInstance(prisma, run.instanceId, w.nils.id))).toMatchObject({ masterRecordName: "Order", status: "COMPLETED", spawnedProjects: [] });
  });

  it("is named after the process in My Work, on the dashboard, in the calendar and in a project it made", async () => {
    const run = await start();
    await finish(run); // each step writes the name anew
    const soon = new Date(Date.now() + 60 * 60 * 1000);
    await prisma.formProcessInstance.update({
      where: { id: run.instanceId },
      data: { status: "ACTIVE", activeAssigneeIds: [w.nils.id, w.olaf.id], triggeredAt: new Date(Date.now() - 100 * 60 * 60 * 1000), slaDeadline: soon },
    });
    const day = (at: Date) => at.toISOString().slice(0, 10);
    const names = async (userId: string) => {
      const work = ok(await getMyWork(prisma, userId, { type: "formProcessInstances" }));
      const upcoming = ok(await getMyDashboard(prisma, userId)).upcomingInstances;
      const risky = ok(await getDashboardSummary(prisma, userId)).atRiskProcesses;
      const calendar = await queryRange(prisma, {
        workspaceId: w.workspaceId, callerUserId: userId, callerRole: "MEMBER",
        from: day(new Date()), to: day(soon), sources: ["form_instance"],
      });
      const found = [work, upcoming, risky, calendar].map((answer) => JSON.stringify(answer));
      expect(found.every((text) => text.includes(run.instanceId))).toBe(true);
      return found.map((text) => text.includes("ZZBUDGET"));
    };
    expect(await names(w.nils.id)).toEqual([false, false, false, false]);
    expect(await names(w.olaf.id)).toEqual([true, true, true, true]);

    // The second project of a run whose first one is closed to Lena.
    await prisma.projectMember.deleteMany({ where: { projectId: run.projectId, userId: w.lena.id } });
    const second = await prisma.project.update({ where: { id: w.a.projectId }, data: { sourceFormProcessInstanceId: run.instanceId } });
    const shown = JSON.stringify(await getProject(prisma, second.id, w.lena.id));
    expect(shown).toContain(run.instanceId);
    expect(shown).not.toContain("ZZBUDGET");
    expect(JSON.stringify(await getProject(prisma, second.id, w.olaf.id))).toContain("ZZBUDGET");
  });

  it("is found by the name of the process, not by the name of the project", async () => {
    // The name of the project is in the text of the run once the stage is finished.
    await finish(await start());
    const found = async (userId: string, search: string) => ok(await listInstances(prisma, w.workspaceId, userId, { search })).total;
    expect([await found(w.nils.id, "zzbudget"), await found(w.nils.id, "order")]).toEqual([0, 1]);
    expect(await found(w.olaf.id, "zzbudget")).toBe(1);
  });
});

describe("saving the stages", () => {
  const MISSING = { error: "NOT_FOUND", message: "Not found" };

  it("refuses the process of a closed project like a missing one, and keeps what is there", async () => {
    // The records go into the table of a space.
    const space = await prisma.space.findFirstOrThrow({ where: { tableId: w.tableId } });
    await prisma.spaceRole.create({ data: { spaceId: space.id, subjectType: "user", subjectId: w.lena.id, role: "contributor" } });
    for (const id of [w.b.processId, "no-such-process"]) {
      expect(await createFromSpec(prisma, w.workspaceId, w.lena.id, spec(id, w.a.processId))).toEqual(MISSING);
      expect(await createFromSpec(prisma, w.workspaceId, w.lena.id, spec(w.a.processId, id))).toEqual(MISSING);
      expect(ok(await createFromSpec(prisma, w.workspaceId, w.lena.id, spec(id, w.a.processId), true))).toMatchObject({
        valid: false, issues: expect.arrayContaining([expect.objectContaining({ code: "PROCESS_TEMPLATE_NOT_FOUND" })]),
      });
    }
    const created = ok(await createFromSpec(prisma, w.workspaceId, w.lena.id, spec(w.a.processId, w.a.processId)));
    if (!("templateId" in created)) throw new Error(JSON.stringify(created));
    const { templateId } = created;
    expect(await updateNode(prisma, templateId, "build", w.lena.id, { processTemplateId: w.b.processId })).toEqual(MISSING);
    const node = { ref: "more", formId: "", nodeType: "project_step" as const, label: "More", ownerResolver: { type: "user" as const, userId: w.lena.id } };
    expect(await addNode(prisma, templateId, w.lena.id, { ...node, processTemplateId: w.b.processId })).toEqual(MISSING);

    // Olaf puts the closed process in. Lena can still change the rest.
    ok(await updateNode(prisma, templateId, "build", w.olaf.id, { processTemplateId: w.b.processId }));
    expect(ok(await updateFromSpec(prisma, templateId, w.lena.id, { ...spec(w.b.processId, w.a.processId), name: "Orders" }))).toMatchObject({ updated: true });
  });
});
