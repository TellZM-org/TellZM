/**
 * T133 (spec 078) — log retention (P11).
 *
 * The nightly retention worker prunes OPERATIONAL log tables at 90 days and
 * never touches RECORD tables (billing events, billing and permission audit,
 * archival audit, ownership transfers, and the other accountability records —
 * see the two lists in specs/078-market-launch-readiness/data-model.md
 * §"Log retention").
 *
 * Each operational table gets one row at 91 days (pruned) and one at 89 days
 * (kept); each record table one row at 181 days (must survive any window).
 */
import { beforeEach, describe, expect, it } from "vitest";
import { randomUUID } from "node:crypto";
import type { RunStatus } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const { runRetentionSweepNow, notMatchedKeepDays } = await import("../mcp-retention.worker.js");

type Base = {
  companyId: string;
  userId: string;
  userId2: string;
  workspaceId: string;
  taskId: string;
  baseRecordId: string;
  pageId: string;
  formProcessTemplateId: string;
  processInstanceDraftId: string;
  processTemplateId: string;
};

async function seedBase(): Promise<Base> {
  const n = randomUUID().slice(0, 8);
  await prisma.billingPlan.upsert({
    where: { key: "FREE" },
    update: {},
    create: { key: "FREE", name: "Free", isFree: true, limits: {} },
  });
  const company = await prisma.company.create({ data: { name: `RetCo-${n}`, slug: `ret-co-${n}` } });
  const user = await prisma.user.create({
    data: { clerkId: `clerk_${n}`, email: `ret-${n}@test.local`, name: "Retention Tester" },
  });
  const user2 = await prisma.user.create({
    data: { clerkId: `clerk2_${n}`, email: `ret2-${n}@test.local`, name: "Retention Tester 2" },
  });
  const workspace = await prisma.workspace.create({
    data: { name: "Retention WS", slug: `ret-ws-${n}`, companyId: company.id },
  });
  const project = await prisma.project.create({
    data: { workspaceId: workspace.id, name: "Retention Project", slug: `ret-proj-${n}` },
  });
  const task = await prisma.task.create({
    data: {
      projectId: project.id,
      workspaceId: workspace.id,
      title: "Retention Task",
      status: "TODO",
      creatorId: user.id,
    },
  });
  const baseTable = await prisma.baseTable.create({
    data: { workspaceId: workspace.id, name: "Retention Table", createdById: user.id },
  });
  const baseTable2 = await prisma.baseTable.create({
    data: { workspaceId: workspace.id, name: "Retention Space Table", createdById: user.id },
  });
  const baseRecord = await prisma.baseRecord.create({
    data: { tableId: baseTable.id, values: {}, createdById: user.id },
  });
  const space = await prisma.space.create({
    data: {
      workspaceId: workspace.id,
      tableId: baseTable2.id,
      name: "Retention Space",
      slug: `ret-space-${n}`,
      createdById: user.id,
    },
  });
  await prisma.spaceVisit.create({
    data: { userId: user.id, spaceId: space.id, lastVisitedAt: new Date(Date.now() - 91 * DAY_MS) },
  });
  await prisma.spaceVisit.create({
    data: { userId: user2.id, spaceId: space.id, lastVisitedAt: new Date(Date.now() - 89 * DAY_MS) },
  });
  await prisma.spaceActivity.create({
    data: { spaceId: space.id, actorId: user.id, action: "test", createdAt: new Date(Date.now() - 91 * DAY_MS) },
  });
  await prisma.spaceActivity.create({
    data: { spaceId: space.id, actorId: user.id, action: "test", createdAt: new Date(Date.now() - 89 * DAY_MS) },
  });
  const page = await prisma.page.create({
    data: { workspaceId: workspace.id, ownerId: user.id, title: "Retention Page" },
  });
  const form = await prisma.form.create({
    data: {
      workspaceId: workspace.id,
      slug: `ret-form-${n}`,
      name: "Retention Form",
      tableId: baseTable.id,
      fields: [],
      fieldMappings: {},
      createdById: user.id,
    },
  });
  const formProcessTemplate = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: workspace.id,
      name: "Retention Process",
      triggerFormId: form.id,
      triggerFormRef: "trigger",
      masterTableId: baseTable.id,
      nodes: [],
      edges: [],
      createdById: user.id,
    },
  });
  const draft = await prisma.processInstanceDraft.create({
    data: {
      workspaceId: workspace.id,
      templateId: formProcessTemplate.id,
      createdById: user.id,
      lastEditedById: user.id,
    },
  });
  const team = await prisma.team.create({ data: { workspaceId: workspace.id, name: "Retention Team" } });
  const project2 = await prisma.project.create({
    data: { workspaceId: workspace.id, name: "Process Project", slug: `ret-proj2-${n}` },
  });
  const processTemplate = await prisma.processTemplate.create({
    data: {
      workspaceId: workspace.id,
      projectId: project2.id,
      ownerTeamId: team.id,
      responsibleUserId: user.id,
    },
  });
  return {
    companyId: company.id,
    userId: user.id,
    userId2: user2.id,
    workspaceId: workspace.id,
    taskId: task.id,
    baseRecordId: baseRecord.id,
    pageId: page.id,
    formProcessTemplateId: formProcessTemplate.id,
    processInstanceDraftId: draft.id,
    processTemplateId: processTemplate.id,
  };
}

async function rowExists(model: string, id: string): Promise<boolean> {
  const rows = await prisma.$queryRawUnsafe<Array<{ count: number }>>(
    `SELECT COUNT(*)::int AS count FROM "${model}" WHERE id = $1`,
    id,
  );
  return (rows[0]?.count ?? 0) > 0;
}

let base: Base;

beforeEach(async () => {
  // Tables the shared resetDb list does not cover (CASCADE handles dependents).
  await prisma.$executeRawUnsafe(`
    TRUNCATE TABLE
      "Page","Workflow","WorkflowRun","Integration","IntegrationSyncLog",
      "WebhookEndpoint","WebhookDelivery","OAuthClient","AssistantConnection","MCPToolInvocation",
      "Team","ProcessTemplate","ProcessOwnerHistory","ProcessMetricSnapshot","ProcessChangelog",
      "ProcessInstanceDraft","DraftAdminAudit","BaseRecordActivity","Space","SpaceActivity",
      "SpaceVisit","BillingEvent","BillingAuditLog","AuthPolicyViolation",
      "UserArchivalAudit","PageAutomation","PageView","DataTableApiAccessLog",
      "FormulaExecutionLog","ActivityLog"
    RESTART IDENTITY CASCADE
  `);
  base = await seedBase();
});

/** Every operational log table with one 91-day-old row (pruned) and one
 * 89-day-old row (kept). */
async function seedOperationalRows(): Promise<Array<{ model: string; old: string; recent: string }>> {
  const n = randomUUID().slice(0, 8);
  const b = base;
  const old91 = () => new Date(Date.now() - 91 * DAY_MS);
  const recent89 = () => new Date(Date.now() - 89 * DAY_MS);

  const workflow = await prisma.workflow.create({
    data: { workspaceId: b.workspaceId, name: "Retention Workflow", createdById: b.userId, ownerId: b.userId },
  });
  const runOld = await prisma.workflowRun.create({
    data: { workflowId: workflow.id, startedAt: old91() },
  });
  const runRecent = await prisma.workflowRun.create({
    data: { workflowId: workflow.id, startedAt: recent89() },
  });
  const integration = await prisma.integration.create({
    data: {
      workspaceId: b.workspaceId,
      provider: "GOOGLE_SHEETS",
      name: "Retention Integration",
      config: {},
      credentials: {},
      createdById: b.userId,
    },
  });
  const endpoint = await prisma.webhookEndpoint.create({
    data: { workspaceId: b.workspaceId, name: "Retention Endpoint", secret: "s3cret", events: ["task.created"] },
  });
  const dataTableApi = await prisma.dataTableApi.create({
    data: {
      workspaceId: b.workspaceId,
      tableId: (await prisma.baseTable.findFirstOrThrow({ where: { workspaceId: b.workspaceId, name: "Retention Table" } })).id,
      name: "Retention API",
      token: `tok-${n}`,
      accessMode: "read",
      createdById: b.userId,
    },
  });
  const formula = await prisma.formula.create({
    data: {
      workspaceId: b.workspaceId,
      name: "Retention Formula",
      slug: `ret-formula-${n}`,
      template: "{{ 1 + 1 }}",
      token: `ftok-${n}`,
      ownerId: b.userId,
      createdById: b.userId,
    },
  });
  const automation = await prisma.pageAutomation.create({
    data: {
      pageId: b.pageId,
      name: "Retention Automation",
      triggerType: "on_page_created",
      actions: [],
      createdById: b.userId,
    },
  });
  const oauthClient = await prisma.oAuthClient.create({
    data: { name: "Retention Client", vendor: "n8n", clientId: `client-${n}` },
  });
  const connection = await prisma.assistantConnection.create({
    data: {
      userId: b.userId,
      workspaceId: b.workspaceId,
      oauthClientId: oauthClient.id,
      accessTokenHash: `ath-${n}`,
      refreshTokenHash: `rth-${n}`,
      accessTokenExpiresAt: new Date(Date.now() + 30 * DAY_MS),
    },
  });

  return [
    {
      model: "WorkflowRun",
      old: runOld.id,
      recent: runRecent.id,
    },
    {
      model: "IntegrationSyncLog",
      old: (
        await prisma.integrationSyncLog.create({
          data: { integrationId: integration.id, direction: "INBOUND", startedAt: old91() },
        })
      ).id,
      recent: (
        await prisma.integrationSyncLog.create({
          data: { integrationId: integration.id, direction: "INBOUND", startedAt: recent89() },
        })
      ).id,
    },
    {
      model: "WebhookDelivery",
      old: (
        await prisma.webhookDelivery.create({
          data: { endpointId: endpoint.id, event: "task.created", payload: {}, createdAt: old91() },
        })
      ).id,
      recent: (
        await prisma.webhookDelivery.create({
          data: { endpointId: endpoint.id, event: "task.created", payload: {}, createdAt: recent89() },
        })
      ).id,
    },
    {
      model: "DataTableApiAccessLog",
      old: (
        await prisma.dataTableApiAccessLog.create({
          data: { apiId: dataTableApi.id, outcome: "ok", at: old91() },
        })
      ).id,
      recent: (
        await prisma.dataTableApiAccessLog.create({
          data: { apiId: dataTableApi.id, outcome: "ok", at: recent89() },
        })
      ).id,
    },
    {
      model: "FormulaExecutionLog",
      old: (
        await prisma.formulaExecutionLog.create({
          data: { formulaId: formula.id, version: 1, source: "playground", outcome: "ok", at: old91() },
        })
      ).id,
      recent: (
        await prisma.formulaExecutionLog.create({
          data: { formulaId: formula.id, version: 1, source: "playground", outcome: "ok", at: recent89() },
        })
      ).id,
    },
    {
      model: "PageAutomationLog",
      old: (
        await prisma.pageAutomationLog.create({
          data: {
            automationId: automation.id,
            triggerEvent: {},
            results: [],
            status: "ok",
            durationMs: 1,
            executedAt: old91(),
          },
        })
      ).id,
      recent: (
        await prisma.pageAutomationLog.create({
          data: {
            automationId: automation.id,
            triggerEvent: {},
            results: [],
            status: "ok",
            durationMs: 1,
            executedAt: recent89(),
          },
        })
      ).id,
    },
    {
      model: "ProcessErrorLog",
      old: (
        await prisma.processErrorLog.create({
          data: {
            workspaceId: b.workspaceId,
            taskId: b.taskId,
            reasonCategory: "MISSING_STEP",
            reportedById: b.userId,
            createdAt: old91(),
          },
        })
      ).id,
      recent: (
        await prisma.processErrorLog.create({
          data: {
            workspaceId: b.workspaceId,
            taskId: b.taskId,
            reasonCategory: "MISSING_STEP",
            reportedById: b.userId,
            createdAt: recent89(),
          },
        })
      ).id,
    },
    {
      model: "ActivityLog",
      old: (
        await prisma.activityLog.create({
          data: { taskId: b.taskId, type: "task.created", createdAt: old91() },
        })
      ).id,
      recent: (
        await prisma.activityLog.create({
          data: { taskId: b.taskId, type: "task.created", createdAt: recent89() },
        })
      ).id,
    },
    {
      model: "BaseRecordActivity",
      old: (
        await prisma.baseRecordActivity.create({
          data: { recordId: b.baseRecordId, verb: "record.created", createdAt: old91() },
        })
      ).id,
      recent: (
        await prisma.baseRecordActivity.create({
          data: { recordId: b.baseRecordId, verb: "record.created", createdAt: recent89() },
        })
      ).id,
    },
    {
      model: "MCPToolInvocation",
      old: (
        await prisma.mCPToolInvocation.create({
          data: {
            connectionId: connection.id,
            userId: b.userId,
            workspaceId: b.workspaceId,
            assistantVendor: "claude-code",
            toolName: "get_tasks",
            resultStatus: "ok",
            durationMs: 5,
            createdAt: old91(),
          },
        })
      ).id,
      recent: (
        await prisma.mCPToolInvocation.create({
          data: {
            connectionId: connection.id,
            userId: b.userId,
            workspaceId: b.workspaceId,
            assistantVendor: "claude-code",
            toolName: "get_tasks",
            resultStatus: "ok",
            durationMs: 5,
            createdAt: recent89(),
          },
        })
      ).id,
    },
    {
      model: "PageView",
      old: (
        await prisma.pageView.create({
          data: { pageId: b.pageId, workspaceId: b.workspaceId, createdAt: old91() },
        })
      ).id,
      recent: (
        await prisma.pageView.create({
          data: { pageId: b.pageId, workspaceId: b.workspaceId, createdAt: recent89() },
        })
      ).id,
    },
  ];
}

/** Record tables: accountability rows that must NEVER be pruned, seeded far
 * beyond any plausible window (181 days). */
async function seedRecordRows(): Promise<Array<{ model: string; id: string }>> {
  const n = randomUUID().slice(0, 8);
  const b = base;
  const ancient = new Date(Date.now() - 181 * DAY_MS);
  const records: Array<{ model: string; id: string }> = [];

  records.push({
    model: "BillingEvent",
    id: (
      await prisma.billingEvent.create({
        data: { id: `evt-${n}`, type: "invoice.paid", livemode: false, companyId: b.companyId, receivedAt: ancient },
      })
    ).id,
  });
  records.push({
    model: "BillingAuditLog",
    id: (
      await prisma.billingAuditLog.create({
        data: { companyId: b.companyId, actorType: "SYSTEM", action: "plan.changed", createdAt: ancient },
      })
    ).id,
  });
  records.push({
    model: "PermissionAuditLog",
    id: (
      await prisma.permissionAuditLog.create({
        data: {
          workspaceId: b.workspaceId,
          actorId: b.userId,
          action: "GRANT",
          subjectType: "USER",
          subjectId: b.userId2,
          resourceType: "WORKSPACE",
          createdAt: ancient,
        },
      })
    ).id,
  });
  records.push({
    model: "UserArchivalAudit",
    id: (
      await prisma.userArchivalAudit.create({
        data: {
          action: "ARCHIVE",
          actorUserId: b.userId,
          actorEmail: `ret-${n}@test.local`,
          targetUserId: b.userId2,
          targetEmail: `ret2-${n}@test.local`,
          detail: {},
          createdAt: ancient,
        },
      })
    ).id,
  });
  records.push({
    model: "OwnershipTransfer",
    id: (
      await prisma.ownershipTransfer.create({
        data: {
          workspaceId: b.workspaceId,
          rootType: "workspace",
          rootId: b.workspaceId,
          sourceOwnerId: b.userId,
          recipientId: b.userId2,
          performedById: b.userId,
          movedCount: 0,
          leftBehindCount: 0,
          movedItems: [],
          createdAt: ancient,
        },
      })
    ).id,
  });
  records.push({
    model: "DraftAdminAudit",
    id: (
      await prisma.draftAdminAudit.create({
        data: {
          draftId: b.processInstanceDraftId,
          templateId: b.formProcessTemplateId,
          workspaceId: b.workspaceId,
          actorUserId: b.userId,
          draftStateHash: "hash",
          readAt: ancient,
        },
      })
    ).id,
  });
  records.push({
    model: "AuthPolicyViolation",
    id: (
      await prisma.authPolicyViolation.create({
        data: { companyId: b.companyId, userId: b.userId, control: "sso_required", mode: "enforce", occurredAt: ancient },
      })
    ).id,
  });
  records.push({
    model: "ProcessOwnerHistory",
    id: (
      await prisma.processOwnerHistory.create({
        data: {
          processTemplateId: b.processTemplateId,
          field: "TEAM",
          changedById: b.userId,
          changedAt: ancient,
        },
      })
    ).id,
  });
  records.push({
    model: "ProcessMetricSnapshot",
    id: (
      await prisma.processMetricSnapshot.create({
        data: { processTemplateId: b.processTemplateId, date: ancient },
      })
    ).id,
  });
  return records;
}

// Review change (orchestrator, 2026-12-12): these tables are not logs. They
// are the history a customer reads in the product — who changed a task or a
// record, what happened in a space, what went wrong in a process, how often
// a published page was viewed. The first version of the worker deleted them
// after 90 days; they stay until their parent is deleted.
const CUSTOMER_HISTORY = new Set([
  "ActivityLog",
  "BaseRecordActivity",
  "SpaceActivity",
  "SpaceVisit",
  "PageView",
  "ProcessErrorLog",
]);

describe("log retention (T133, P11)", () => {
  it("never prunes the history customers read in the product, however old", async () => {
    const rows = (await seedOperationalRows()).filter((r) => CUSTOMER_HISTORY.has(r.model));
    expect(rows.map((r) => r.model).sort()).toEqual([
      "ActivityLog",
      "BaseRecordActivity",
      "PageView",
      "ProcessErrorLog",
    ]);
    // Space visits and space activity are seeded by seedBase (one old row and
    // one recent row each).
    const visitsBefore = await prisma.spaceVisit.count();
    const spaceActivityBefore = await prisma.spaceActivity.count();
    expect(visitsBefore).toBeGreaterThan(0);
    expect(spaceActivityBefore).toBeGreaterThan(0);

    const result = await runRetentionSweepNow();

    expect(await prisma.spaceVisit.count()).toBe(visitsBefore);
    expect(await prisma.spaceActivity.count()).toBe(spaceActivityBefore);

    for (const { model, old: oldId, recent } of rows) {
      expect(await rowExists(model, oldId), `${model}: a 91-day-old row is history, not a log`).toBe(true);
      expect(await rowExists(model, recent), `${model}: a recent row stays`).toBe(true);
      expect(result.byModel[model], `${model} must not appear in the sweep's counts`).toBeUndefined();
    }
  });

  it("prunes operational log tables at 90 days and keeps rows inside the window", async () => {
    const rows = (await seedOperationalRows()).filter((r) => !CUSTOMER_HISTORY.has(r.model));
    const result = await runRetentionSweepNow();

    for (const { model, old: oldId, recent } of rows) {
      expect(
        await rowExists(model, oldId),
        `${model}: a 91-day-old operational log row must be pruned`,
      ).toBe(false);
      expect(
        await rowExists(model, recent),
        `${model}: an 89-day-old operational log row must stay`,
      ).toBe(true);
    }
    expect(result.byModel["MCPToolInvocation"]).toBeGreaterThan(0);
    expect(result.failures).toEqual([]);
  });

  it("never prunes record tables (billing events, audits, ownership transfers)", async () => {
    const records = await seedRecordRows();

    await runRetentionSweepNow();

    for (const { model, id } of records) {
      expect(
        await rowExists(model, id),
        `${model}: record rows are kept, never pruned by the retention worker`,
      ).toBe(true);
    }
  });

  // ─── Spec 080 T095: workflow runs, timed fires and notices ──────────────────

  async function seedWorkflow(): Promise<string> {
    const workflow = await prisma.workflow.create({
      data: {
        workspaceId: base.workspaceId,
        name: `Retention Workflow ${randomUUID().slice(0, 8)}`,
        createdById: base.userId,
        ownerId: base.userId,
      },
    });
    return workflow.id;
  }

  /** A run started `ageDays` ago, in `status`. Returns its id. */
  async function seedRun(workflowId: string, status: RunStatus, ageDays: number): Promise<string> {
    const run = await prisma.workflowRun.create({
      data: { workflowId, status, startedAt: new Date(Date.now() - ageDays * DAY_MS) },
    });
    return run.id;
  }

  it("keeps NOT_MATCHED runs for min(7, LOG_RETENTION_DAYS) days (fix round 26a)", () => {
    expect(notMatchedKeepDays(90)).toBe(7);
    expect(notMatchedKeepDays(7)).toBe(7);
    expect(notMatchedKeepDays(3)).toBe(3);
    expect(notMatchedKeepDays(1)).toBe(1);
  });

  it("keeps a NOT_MATCHED run for 7 days, then prunes it", async () => {
    const wf = await seedWorkflow();
    const oldNotMatched = await seedRun(wf, "NOT_MATCHED", 8);
    const recentNotMatched = await seedRun(wf, "NOT_MATCHED", 6);
    const oldSuccess = await seedRun(wf, "SUCCESS", 30);

    const result = await runRetentionSweepNow();

    expect(await rowExists("WorkflowRun", oldNotMatched), "an 8-day-old NOT_MATCHED run is pruned").toBe(false);
    expect(await rowExists("WorkflowRun", recentNotMatched), "a 6-day-old NOT_MATCHED run stays").toBe(true);
    expect(await rowExists("WorkflowRun", oldSuccess), "a 30-day-old SUCCESS run is inside the 90-day window").toBe(true);
    expect(result.byModel["WorkflowRun"]).toBe(1);
  });

  it("keeps other finished runs for LOG_RETENTION_DAYS and never deletes a RUNNING or WAITING run", async () => {
    const wf = await seedWorkflow();
    const oldSuccess = await seedRun(wf, "SUCCESS", 91);
    const oldFailed = await seedRun(wf, "FAILED", 200);
    const oldRunning = await seedRun(wf, "RUNNING", 200);
    const oldWaiting = await seedRun(wf, "WAITING", 200);

    const result = await runRetentionSweepNow();

    expect(await rowExists("WorkflowRun", oldSuccess)).toBe(false);
    expect(await rowExists("WorkflowRun", oldFailed)).toBe(false);
    expect(await rowExists("WorkflowRun", oldRunning), "a RUNNING run is never deleted").toBe(true);
    expect(await rowExists("WorkflowRun", oldWaiting), "a WAITING run is never deleted").toBe(true);
    expect(result.byModel["WorkflowRun"]).toBe(2);
  });

  it("deletes runs in batches: 7 rows at batch size 3 (3, 3, then a short 1)", async () => {
    const wf = await seedWorkflow();
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push(await seedRun(wf, "SUCCESS", 91 + i));

    const result = await runRetentionSweepNow({ batchSize: 3 });

    expect(result.byModel["WorkflowRun"]).toBe(7);
    expect(result.failures).toEqual([]);
    for (const id of ids) expect(await rowExists("WorkflowRun", id)).toBe(false);
  });

  it("ends the batch loop on an empty batch when the rows divide evenly (6 rows at batch size 3)", async () => {
    const wf = await seedWorkflow();
    const ids: string[] = [];
    for (let i = 0; i < 6; i++) ids.push(await seedRun(wf, "SUCCESS", 91 + i));

    const result = await runRetentionSweepNow({ batchSize: 3 });

    expect(result.byModel["WorkflowRun"]).toBe(6);
    for (const id of ids) expect(await rowExists("WorkflowRun", id)).toBe(false);
  });

  it("deletes a pruned run's step effects with it", async () => {
    const wf = await seedWorkflow();
    const runId = await seedRun(wf, "SUCCESS", 91);
    await prisma.workflowStepEffect.create({
      data: { runId, stepId: "step-1", itemKind: "task", itemId: base.taskId },
    });

    await runRetentionSweepNow();

    expect(await prisma.workflowStepEffect.count({ where: { runId } })).toBe(0);
  });

  it("prunes workflow timed fires after 90 days and notices after 30", async () => {
    const wf = await seedWorkflow();
    const rule = await prisma.workflowRule.create({
      data: {
        workflowId: wf,
        trigger: { type: "task.created", config: {} },
        triggerType: "task.created",
        conditions: { match: "all", items: [] },
      },
    });
    const ago = (days: number) => new Date(Date.now() - days * DAY_MS);
    const oldFire = await prisma.workflowTimedFire.create({
      data: { ruleId: rule.id, taskId: base.taskId, dueDate: ago(91), kind: "overdue", firedAt: ago(91) },
    });
    const recentFire = await prisma.workflowTimedFire.create({
      data: { ruleId: rule.id, taskId: base.taskId, dueDate: ago(89), kind: "overdue", firedAt: ago(89) },
    });
    const oldNotice = await prisma.workflowNotice.create({
      data: { ruleId: rule.id, kind: "run_failed", bucket: "2026-01-01", createdAt: ago(31) },
    });
    const recentNotice = await prisma.workflowNotice.create({
      data: { ruleId: rule.id, kind: "run_failed", bucket: "2026-01-02", createdAt: ago(29) },
    });

    const result = await runRetentionSweepNow();

    expect(await rowExists("WorkflowTimedFire", oldFire.id), "a 91-day-old timed fire is pruned").toBe(false);
    expect(await rowExists("WorkflowTimedFire", recentFire.id), "an 89-day-old timed fire stays").toBe(true);
    expect(await rowExists("WorkflowNotice", oldNotice.id), "a 31-day-old notice is pruned").toBe(false);
    expect(await rowExists("WorkflowNotice", recentNotice.id), "a 29-day-old notice stays").toBe(true);
    expect(result.byModel["WorkflowTimedFire"]).toBe(1);
    expect(result.byModel["WorkflowNotice"]).toBe(1);
  });

  it("refuses a batch size that is not a positive integer", async () => {
    await expect(runRetentionSweepNow({ batchSize: 0 })).rejects.toThrow(RangeError);
  });
});
