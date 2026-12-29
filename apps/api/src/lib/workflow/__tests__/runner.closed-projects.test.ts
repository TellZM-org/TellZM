import { beforeEach, describe, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectsWorld, type ClosedProjectsWorld } from "../../../services/workflow/__tests__/closed-projects-world.js";
import "../actions/index.js";
import { runRule } from "../runner.js";

// A run acts with the access of the workflow's owner (spec 086, R16).

const REASON = "The workflow's owner cannot open this project";

let w: ClosedProjectsWorld;
beforeEach(async () => {
  w = await closedProjectsWorld();
});

const setDone = () => w.step("s1", "task.set_status", { status: "done" });
const statusOf = async (id: string) => (await prisma.task.findUniqueOrThrow({ where: { id } })).status;

describe("a run about something closed to the owner", () => {
  it("is skipped with a reason: no step, no use of the plan, no failure, no request for an approval", async () => {
    const task = await w.task(w.closed);
    const { workflowId, ruleId } = await w.workflow(w.lena, [setDone()]);

    const result = await runRule(prisma, w.job(ruleId, { projectId: w.closed, item: { kind: "task", id: task } }));

    expect(result).toMatchObject({ status: "SKIPPED" });
    const run = await prisma.workflowRun.findFirstOrThrow({ where: { ruleId } });
    expect(run).toMatchObject({ status: "SKIPPED", error: REASON, conditionResults: null });
    expect(run.steps ?? []).toEqual([]);
    expect(await prisma.workflowUsage.count({ where: { companyId: w.company.id } })).toBe(0);
    expect(run.completedAt).not.toBeNull();
    expect(await statusOf(task)).toBe("todo");
    expect(await prisma.workflowRule.findUniqueOrThrow({ where: { id: ruleId } })).toMatchObject({ consecutiveFailures: 0, pausedReason: null });
    expect(await prisma.workflow.findUniqueOrThrow({ where: { id: workflowId } })).toMatchObject({ runCount: 0, lastRunAt: null });
    expect(await prisma.workflowApproval.count({ where: { workflowId, status: "PENDING" } })).toBe(0);
  });

  it("runs for an open project, for a task assigned to the owner, and for an owner who sees everything", async () => {
    const open = await w.task(w.open);
    const assigned = await w.task(w.closed, { assigneeId: w.lena });
    const closed = await w.task(w.closed);
    const lenas = await w.workflow(w.lena, [setDone()]);
    const olafs = await w.workflow(w.owner, [setDone()]);

    for (const [ruleId, projectId, id] of [
      [lenas.ruleId, w.open, open],
      [lenas.ruleId, w.closed, assigned],
      [olafs.ruleId, w.closed, closed],
    ] as const) {
      expect(await runRule(prisma, w.job(ruleId, { projectId, item: { kind: "task", id } }))).toMatchObject({ status: "SUCCESS" });
      expect(await statusOf(id)).toBe("done");
    }
  });

  it("is skipped for a deleted task, a project and a page of a closed project too", async () => {
    const gone = await w.task(w.closed, { deletedAt: new Date() });
    const page = await prisma.page.create({ data: { workspaceId: w.workspaceId, projectId: w.closed, ownerId: w.owner, title: "ZZCLOSED page" } });
    const cases = [
      { type: "task.deleted", projectId: w.closed, item: { kind: "task", id: gone }, after: { id: gone, title: "ZZCLOSED task" } },
      { type: "project.created", projectId: w.closed, item: { kind: "project", id: w.closed } },
      { type: "page.published", projectId: null, item: { kind: "page", id: page.id } },
    ] as const;
    for (const event of cases) {
      const { ruleId } = await w.workflow(w.lena, [w.step("s1", "page.create", { title: "Copy" })], {
        trigger: { type: event.type, config: {} },
      });
      expect(await runRule(prisma, w.job(ruleId, event)), event.type).toMatchObject({ status: "SKIPPED" });
    }
    expect(await prisma.page.count({ where: { workspaceId: w.workspaceId, title: "Copy" } })).toBe(0);
  });

  it("is skipped for an answer to a form when the owner may not see the answers (spec 088)", async () => {
    const table = await prisma.baseTable.create({ data: { workspaceId: w.workspaceId, name: "Table", createdById: w.owner } });
    const form = await prisma.form.create({
      data: { workspaceId: w.workspaceId, name: "Form", slug: "answers", tableId: table.id, fields: [], fieldMappings: {}, createdById: w.owner },
    });
    const answer = await prisma.formSubmission.create({ data: { formId: form.id, values: { name: "ZZ" }, targetType: "none", targetId: "" } });
    const event = { type: "form.submitted", item: { kind: "submission", id: answer.id }, data: { formId: form.id, submissionId: answer.id } } as const;
    const statusFor = async (ownerId: string) => {
      const { ruleId } = await w.workflow(ownerId, [w.step("s1", "page.create", { title: "{{form.values.name}}" })], {
        trigger: { type: "form.submitted", config: { formId: form.id } },
      });
      const result = await runRule(prisma, w.job(ruleId, event));
      return "status" in result ? result.status : result;
    };
    expect(await statusFor(w.lena)).toBe("SKIPPED");
    expect(await prisma.page.count({ where: { workspaceId: w.workspaceId } })).toBe(0);
    expect(await statusFor(w.owner)).toBe("SUCCESS");
  });

  it("a run that waited is skipped when the project was closed meanwhile", async () => {
    const task = await w.task(w.open);
    const { ruleId } = await w.workflow(w.lena, [
      { id: "wait", kind: "wait", duration: { amount: 1, unit: "hours" } },
      setDone(),
    ]);
    const job = w.job(ruleId, { projectId: w.open, item: { kind: "task", id: task } });
    expect(await runRule(prisma, job)).toMatchObject({ status: "WAITING" });

    await prisma.projectMember.deleteMany({ where: { projectId: w.open, userId: w.lena } });

    expect(await runRule(prisma, { ...job, resumeStepId: "wait" })).toMatchObject({ status: "SKIPPED" });
    expect(await statusOf(task)).toBe("todo");
  });
});
