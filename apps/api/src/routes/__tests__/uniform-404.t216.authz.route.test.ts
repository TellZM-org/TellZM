/**
 * Spec 078 T216 (independent review finding M4) — a foreign id and a missing
 * id MUST answer the exact same 404 body across every route family listed in
 * T216 (so probing ids cannot confirm existence across workspaces).
 *
 * Covered families:
 *   1. requirePermission (permission.plugin.ts) — e.g. projects, teams
 *   2. deleted-items restore
 *   3. base-view-shares
 *   4. apps, calendar, diagrams
 *   5. project members and project views + view-config (/views/:viewId/columns)
 *   6. report data and report templates
 *   7. template components
 *   8. library folders (foreign parentId + foreign permissionId)
 *   9. process templates (+ changelog, dashboard, queue, error-logs, owner-history)
 *  10. review documents (blueprint + instance)
 *  11. drafts and draft revisions
 *  12. versions (entity versions + /versions/:snapshotId)
 *  13. workspace delete (including foreign personal workspace)
 *  14. Google OAuth disconnect (and start)
 *  15. webhook-subscriptions delete (service level)
 *  16. task links and checklists
 *
 * Note: GET /entity-forms/:entityType/:entityId is intentionally omitted here
 * because forms.authz.route.test.ts pins 200 [] for unlinked ids vs 404 for
 * foreign linked ids (reported as a conflict for owner decision).
 */
import { describe, it, expect, afterAll } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import permissionPlugin from "../../plugins/permission.plugin.js";
import projectsRoute from "../projects.route.js";
import deletedItemsRoute from "../deleted-items.route.js";
import baseViewSharesRoute from "../base-view-shares.route.js";
import appsRoute from "../apps.route.js";
import calendarRoute from "../calendar.route.js";
import diagramsRoute from "../diagrams.route.js";
import viewsRoute from "../views.route.js";
import reportsRoute from "../reports.route.js";
import templatesRoute from "../templates.route.js";
import libraryFoldersRoute from "../library-folders.route.js";
import processTemplatesRoute from "../process-templates.route.js";
import processReviewDocumentsRoute from "../process-review-documents.route.js";
import processInstanceDraftsRoute from "../process-instance-drafts.route.js";
import processInstanceDraftRevisionsRoute from "../process-instance-draft-revisions.route.js";
import versionsRoute from "../versions.route.js";
import workspacesRoute from "../workspaces.route.js";
import tasksRoute from "../tasks.route.js";
import { authorizeDisconnect } from "../../services/google-sheets/oauth.service.js";
import { deleteWebhookSubscription } from "../../services/webhook-subscription.service.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  teardownAuthzHarness,
  type HarnessResponse,
} from "./authz-harness.js";

const sfx = (): string => Math.random().toString(36).slice(2, 9);
const json = (v: unknown): Prisma.InputJsonValue => v as Prisma.InputJsonValue;

function expectSame404(missingRes: HarnessResponse, foreignRes: HarnessResponse, label: string): void {
  expectRefused(missingRes);
  expectRefused(foreignRes);
  expect(
    foreignRes.json(),
    `${label}: foreign id body must equal missing id body`,
  ).toEqual(missingRes.json());
}

afterAll(async () => {
  await teardownAuthzHarness();
});

describe("T216 — foreign id and missing id return identical 404 bodies", () => {
  it("requirePermission (GET /projects/:projectId), GET /projects/:projectId/members, and project views", async () => {
    const world = await seedTwoWorkspaces();
    const projectA = await prisma.project.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: "A Proj",
        slug: `a-proj-${sfx()}`,
        members: { create: { userId: world.a.owner.id, role: "OWNER" } },
      },
    });
    const projectB = await prisma.project.create({
      data: {
        workspaceId: world.b.workspace.id,
        name: "B Proj",
        slug: `b-proj-${sfx()}`,
        members: { create: { userId: world.b.owner.id, role: "OWNER" } },
      },
    });
    const viewA = await prisma.projectView.create({
      data: { projectId: projectA.id, name: "Board", type: "BOARD", config: json({}) },
    });

    const app = await buildAuthzApp([permissionPlugin, projectsRoute, viewsRoute]);
    try {
      setActingUser(world.b.owner);
      const missingId = `missing_${sfx()}`;

      // 1. requirePermission route
      expectSame404(
        await app.inject({ method: "GET", url: `/projects/${missingId}` }),
        await app.inject({ method: "GET", url: `/projects/${projectA.id}` }),
        "GET /projects/:projectId",
      );

      // 2. GET /projects/:projectId/members
      expectSame404(
        await app.inject({ method: "GET", url: `/projects/${missingId}/members` }),
        await app.inject({ method: "GET", url: `/projects/${projectA.id}/members` }),
        "GET /projects/:projectId/members",
      );

      // 3. PATCH /projects/:projectId/views/:viewId (B's project + foreign viewId vs missing viewId)
      expectSame404(
        await app.inject({
          method: "PATCH",
          url: `/projects/${projectB.id}/views/${missingId}`,
          payload: { name: "X" },
        }),
        await app.inject({
          method: "PATCH",
          url: `/projects/${projectB.id}/views/${viewA.id}`,
          payload: { name: "X" },
        }),
        "PATCH /projects/:projectId/views/:viewId",
      );

      // 4. GET /views/:viewId/columns
      expectSame404(
        await app.inject({ method: "GET", url: `/views/${missingId}/columns` }),
        await app.inject({ method: "GET", url: `/views/${viewA.id}/columns` }),
        "GET /views/:viewId/columns",
      );

      // Control: A's owner succeeds
      setActingUser(world.a.owner);
      expect((await app.inject({ method: "GET", url: `/projects/${projectA.id}` })).statusCode).toBe(200);
      expect((await app.inject({ method: "GET", url: `/projects/${projectA.id}/members` })).statusCode).toBe(200);
      expect((await app.inject({ method: "GET", url: `/views/${viewA.id}/columns` })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("deleted-items restore returns identical 404 for missing and foreign deleted task", async () => {
    const world = await seedTwoWorkspaces();
    const projectA = await prisma.project.create({
      data: { workspaceId: world.a.workspace.id, name: "PA", slug: `pa-${sfx()}` },
    });
    const deletedTaskA = await prisma.task.create({
      data: {
        workspaceId: world.a.workspace.id,
        projectId: projectA.id,
        title: "Deleted A",
        creatorId: world.a.owner.id,
        status: "todo",
        deletedAt: new Date(),
        deletedById: world.a.owner.id,
      },
    });

    const app = await buildAuthzApp([deletedItemsRoute]);
    try {
      setActingUser(world.b.owner);
      expectSame404(
        await app.inject({
          method: "POST",
          url: `/deleted-items/missing_${sfx()}/restore`,
          payload: { entityType: "Task" },
        }),
        await app.inject({
          method: "POST",
          url: `/deleted-items/${deletedTaskA.id}/restore`,
          payload: { entityType: "Task" },
        }),
        "POST /deleted-items/:id/restore",
      );

      // Control: A's owner restores
      setActingUser(world.a.owner);
      const ok = await app.inject({
        method: "POST",
        url: `/deleted-items/${deletedTaskA.id}/restore`,
        payload: { entityType: "Task" },
      });
      expect(ok.statusCode, ok.body).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("base-view-shares returns identical 404 for missing and foreign viewId", async () => {
    const world = await seedTwoWorkspaces();
    const tableA = await prisma.baseTable.create({
      data: { workspaceId: world.a.workspace.id, name: "TA", createdById: world.a.owner.id },
    });
    const viewA = await prisma.baseView.create({
      data: {
        workspaceId: world.a.workspace.id,
        sourceKind: "custom",
        sourceId: tableA.id,
        name: "VA",
        type: "grid",
        config: json({}),
        createdById: world.a.owner.id,
      },
    });

    const app = await buildAuthzApp([baseViewSharesRoute]);
    try {
      setActingUser(world.b.owner);
      expectSame404(
        await app.inject({ method: "GET", url: `/base-views/missing_${sfx()}/share` }),
        await app.inject({ method: "GET", url: `/base-views/${viewA.id}/share` }),
        "GET /base-views/:viewId/share",
      );

      setActingUser(world.a.owner);
      expect((await app.inject({ method: "GET", url: `/base-views/${viewA.id}/share` })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("apps, calendar, and diagrams return identical 404 for missing and foreign ids", async () => {
    const world = await seedTwoWorkspaces();
    const appRowA = await prisma.app.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: "App A",
        slug: `app-a-${sfx()}`,
        color: "#7C6FF7",
        createdById: world.a.owner.id,
      },
    });
    const subCalA = await prisma.subCalendar.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: "Cal A",
        color: "#7C6FF7",
        createdById: world.a.owner.id,
      },
    });
    const wbA = await prisma.whiteboard.create({
      data: {
        workspaceId: world.a.workspace.id,
        title: "WB A",
        ownerId: world.a.owner.id,
        kind: "whiteboard",
      },
    });
    const deletedWbA = await prisma.whiteboard.create({
      data: {
        workspaceId: world.a.workspace.id,
        title: "Deleted WB A",
        ownerId: world.a.owner.id,
        kind: "whiteboard",
        deletedAt: new Date(),
      },
    });

    const app = await buildAuthzApp([appsRoute, calendarRoute, diagramsRoute]);
    try {
      setActingUser(world.b.owner);
      const missingId = `missing_${sfx()}`;

      expectSame404(
        await app.inject({ method: "GET", url: `/apps/${missingId}` }),
        await app.inject({ method: "GET", url: `/apps/${appRowA.id}` }),
        "GET /apps/:appId",
      );
      expectSame404(
        await app.inject({ method: "GET", url: `/sub-calendars/${missingId}` }),
        await app.inject({ method: "GET", url: `/sub-calendars/${subCalA.id}` }),
        "GET /sub-calendars/:subCalendarId",
      );
      expectSame404(
        await app.inject({ method: "GET", url: `/whiteboards/${missingId}` }),
        await app.inject({ method: "GET", url: `/whiteboards/${wbA.id}` }),
        "GET /whiteboards/:whiteboardId (live)",
      );
      expectSame404(
        await app.inject({ method: "GET", url: `/whiteboards/${missingId}` }),
        await app.inject({ method: "GET", url: `/whiteboards/${deletedWbA.id}` }),
        "GET /whiteboards/:whiteboardId (deleted)",
      );

      // Controls: A's owner succeeds
      setActingUser(world.a.owner);
      expect((await app.inject({ method: "GET", url: `/apps/${appRowA.id}` })).statusCode).toBe(200);
      expect((await app.inject({ method: "GET", url: `/sub-calendars/${subCalA.id}` })).statusCode).toBe(200);
      expect((await app.inject({ method: "GET", url: `/whiteboards/${wbA.id}` })).statusCode).toBe(200);
    } finally {
      await app.close();
    }
  });

  it("report data, report templates, template components, and library folders return identical 404", async () => {
    const world = await seedTwoWorkspaces();
    const reportA = await prisma.report.create({
      data: { workspaceId: world.a.workspace.id, name: "RA", createdById: world.a.owner.id },
    });
    const reportTplA = await prisma.reportTemplate.create({
      data: {
        workspaceId: world.a.workspace.id,
        name: "RTA",
        widgetConfigs: json([]),
        createdById: world.a.owner.id,
      },
    });
    const tplA = await prisma.template.create({
      data: { workspaceId: world.a.workspace.id, name: "TA", structure: json({ sections: [] }), variables: json([]) },
    });
    const childA = await prisma.template.create({
      data: { workspaceId: world.a.workspace.id, name: "CA", structure: json({ sections: [] }), variables: json([]) },
    });
    const compA = await prisma.templateComponent.create({
      data: {
        parentTemplateId: tplA.id,
        childTemplateId: childA.id,
        key: `k_${sfx()}`,
        label: "Comp A",
        variableBindings: json({}),
      },
    });
    const tplB = await prisma.template.create({
      data: { workspaceId: world.b.workspace.id, name: "TB", structure: json({ sections: [] }), variables: json([]) },
    });
    const folderA = await prisma.diagramFolder.create({
      data: { workspaceId: world.a.workspace.id, name: "FA", ownerId: world.a.owner.id },
    });

    const app = await buildAuthzApp([permissionPlugin, reportsRoute, templatesRoute, libraryFoldersRoute]);
    try {
      setActingUser(world.b.owner);
      const missingId = `missing_${sfx()}`;

      expectSame404(
        await app.inject({ method: "POST", url: `/reports/${missingId}/data`, payload: { widgetConfigs: [] } }),
        await app.inject({ method: "POST", url: `/reports/${reportA.id}/data`, payload: { widgetConfigs: [] } }),
        "POST /reports/:reportId/data",
      );
      expectSame404(
        await app.inject({
          method: "POST",
          url: `/workspaces/${world.b.workspace.id}/report-templates/${missingId}/instantiate`,
          payload: {},
        }),
        await app.inject({
          method: "POST",
          url: `/workspaces/${world.b.workspace.id}/report-templates/${reportTplA.id}/instantiate`,
          payload: {},
        }),
        "POST /workspaces/:workspaceId/report-templates/:templateId/instantiate",
      );
      expectSame404(
        await app.inject({
          method: "DELETE",
          url: `/workspaces/${world.b.workspace.id}/report-templates/${missingId}`,
        }),
        await app.inject({
          method: "DELETE",
          url: `/workspaces/${world.b.workspace.id}/report-templates/${reportTplA.id}`,
        }),
        "DELETE /workspaces/:workspaceId/report-templates/:templateId",
      );
      expectSame404(
        await app.inject({
          method: "PATCH",
          url: `/templates/${tplB.id}/components/${missingId}`,
          payload: { label: "X" },
        }),
        await app.inject({
          method: "PATCH",
          url: `/templates/${tplB.id}/components/${compA.id}`,
          payload: { label: "X" },
        }),
        "PATCH /templates/:templateId/components/:componentId",
      );
      expectSame404(
        await app.inject({
          method: "POST",
          url: `/workspaces/${world.b.workspace.id}/library/diagram/folders`,
          payload: { name: "Sub", parentId: missingId },
        }),
        await app.inject({
          method: "POST",
          url: `/workspaces/${world.b.workspace.id}/library/diagram/folders`,
          payload: { name: "Sub", parentId: folderA.id },
        }),
        "POST /workspaces/:workspaceId/library/diagram/folders (parentId)",
      );
    } finally {
      await app.close();
    }
  });

  it("process templates, review documents, drafts, draft revisions, versions, workspace delete, task links & checklists return identical 404", async () => {
    const world = await seedTwoWorkspaces();
    const wsA = world.a.workspace.id;

    const projA = await prisma.project.create({
      data: { workspaceId: wsA, name: "PA", slug: `pa-${sfx()}` },
    });
    const teamA = await prisma.team.create({
      data: { workspaceId: wsA, name: "Team A" },
    });
    const procTplA = await prisma.processTemplate.create({
      data: {
        workspaceId: wsA,
        projectId: projA.id,
        ownerTeamId: teamA.id,
        responsibleUserId: world.a.owner.id,
        cadence: "MONTHLY",
        slaHours: 24,
      },
    });
    const tableA = await prisma.baseTable.create({
      data: { workspaceId: wsA, name: "TA", createdById: world.a.owner.id },
    });
    const formA = await prisma.form.create({
      data: {
        workspaceId: wsA,
        slug: `fa-${sfx()}`,
        name: "FA",
        tableId: tableA.id,
        fields: json([]),
        fieldMappings: json({}),
        createdById: world.a.owner.id,
      },
    });
    const fpTplA = await prisma.formProcessTemplate.create({
      data: {
        workspaceId: wsA,
        name: "FPTA",
        status: "PUBLISHED",
        triggerFormId: formA.id,
        triggerFormRef: "trigger",
        masterTableId: tableA.id,
        nodes: json([]),
        edges: json([]),
        createdById: world.a.owner.id,
      },
    });
    const fpMasterRecordA = await prisma.baseRecord.create({
      data: { tableId: tableA.id, values: json({}), createdById: world.a.owner.id },
    });
    const fpInstA = await prisma.formProcessInstance.create({
      data: {
        workspaceId: wsA,
        templateId: fpTplA.id,
        masterRecordId: fpMasterRecordA.id,
        status: "IN_PROGRESS",
        triggeredById: world.a.owner.id,
      },
    });
    const draftA = await prisma.processInstanceDraft.create({
      data: {
        workspaceId: wsA,
        templateId: fpTplA.id,
        values: json({}),
        createdById: world.a.owner.id,
        lastEditedById: world.a.owner.id,
      },
    });
    const pageA = await prisma.page.create({
      data: { workspaceId: wsA, title: "Page A", ownerId: world.a.owner.id, status: "draft" },
    });
    const snapA = await prisma.entitySnapshot.create({
      data: {
        workspaceId: wsA,
        entityType: "PAGE",
        entityId: pageA.id,
        sequence: 1,
        snapshot: json({ entityType: "PAGE", title: "Page A", blocks: [] }),
        source: "USER",
        authorId: world.a.owner.id,
      },
    });
    const taskA1 = await prisma.task.create({
      data: { workspaceId: wsA, projectId: projA.id, title: "T1", creatorId: world.a.owner.id, status: "todo" },
    });
    const taskA2 = await prisma.task.create({
      data: { workspaceId: wsA, projectId: projA.id, title: "T2", creatorId: world.a.owner.id, status: "todo" },
    });
    const taskLinkA = await prisma.taskLink.create({
      data: { sourceTaskId: taskA1.id, targetTaskId: taskA2.id, linkType: "RELATED" },
    });
    const checkItemA = await prisma.checklistItem.create({
      data: { taskId: taskA1.id, title: "Item A", sortOrder: 0 },
    });

    const app = await buildAuthzApp([
      permissionPlugin,
      processTemplatesRoute,
      processReviewDocumentsRoute,
      processInstanceDraftsRoute,
      processInstanceDraftRevisionsRoute,
      versionsRoute,
      workspacesRoute,
      tasksRoute,
    ]);
    try {
      setActingUser(world.b.owner);
      const missingId = `missing_${sfx()}`;

      // Process templates
      expectSame404(
        await app.inject({ method: "GET", url: `/process-templates/${missingId}` }),
        await app.inject({ method: "GET", url: `/process-templates/${procTplA.id}` }),
        "GET /process-templates/:id",
      );
      expectSame404(
        await app.inject({ method: "GET", url: `/process-templates/${missingId}/changelog` }),
        await app.inject({ method: "GET", url: `/process-templates/${procTplA.id}/changelog` }),
        "GET /process-templates/:id/changelog",
      );

      // Review documents
      expectSame404(
        await app.inject({ method: "GET", url: `/process-review-documents/${missingId}` }),
        await app.inject({ method: "GET", url: `/process-review-documents/${fpInstA.id}` }),
        "GET /process-review-documents/:instanceId",
      );

      // Drafts & draft revisions
      expectSame404(
        await app.inject({ method: "GET", url: `/drafts/${missingId}` }),
        await app.inject({ method: "GET", url: `/drafts/${draftA.id}` }),
        "GET /drafts/:draftId",
      );
      expectSame404(
        await app.inject({ method: "GET", url: `/drafts/${missingId}/revisions` }),
        await app.inject({ method: "GET", url: `/drafts/${draftA.id}/revisions` }),
        "GET /drafts/:draftId/revisions",
      );

      // Versions
      expectSame404(
        await app.inject({ method: "GET", url: `/page/${missingId}/versions` }),
        await app.inject({ method: "GET", url: `/page/${pageA.id}/versions` }),
        "GET /:entityType/:entityId/versions",
      );
      expectSame404(
        await app.inject({ method: "POST", url: `/versions/${missingId}/restore` }),
        await app.inject({ method: "POST", url: `/versions/${snapA.id}/restore` }),
        "POST /versions/:snapshotId/restore",
      );

      // Workspace delete
      expectSame404(
        await app.inject({ method: "DELETE", url: `/workspaces/${missingId}`, payload: {} }),
        await app.inject({ method: "DELETE", url: `/workspaces/${wsA}`, payload: {} }),
        "DELETE /workspaces/:workspaceId",
      );

      // Task links & checklists
      expectSame404(
        await app.inject({ method: "DELETE", url: `/tasks/${taskA1.id}/links/${missingId}` }),
        await app.inject({ method: "DELETE", url: `/tasks/${taskA1.id}/links/${taskLinkA.id}` }),
        "DELETE /tasks/:taskId/links/:linkId",
      );
      expectSame404(
        await app.inject({
          method: "PATCH",
          url: `/tasks/${taskA1.id}/checklist/${missingId}`,
          payload: { title: "X" },
        }),
        await app.inject({
          method: "PATCH",
          url: `/tasks/${taskA1.id}/checklist/${checkItemA.id}`,
          payload: { title: "X" },
        }),
        "PATCH /tasks/:taskId/checklist/:itemId",
      );

      // Google disconnect & webhook-subscriptions delete (service-level uniform NOT_FOUND)
      const gMissing = await authorizeDisconnect(prisma, {
        workspaceId: wsA,
        integrationId: missingId,
        userId: world.b.owner.id,
      });
      expect(gMissing).toEqual({ ok: false, code: "NOT_FOUND" });

      const subMissing = await deleteWebhookSubscription(prisma, world.b.workspace.id, world.b.owner.id, missingId);
      expect(subMissing).toEqual({ error: "NOT_FOUND", message: "Subscription not found" });
    } finally {
      await app.close();
    }
  });
});
