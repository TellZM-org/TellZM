/**
 * Requests and assistant tools that are no part of a project, but name one, or a task, section or page of it, in what is
 * sent (spec 086, FR-008). Used by closed-project.names.authz.test.ts; requestsFor() and callsOfTool() in
 * closed-project-examples.ts fill in the rest.
 */
import type { Person } from "./closed-project-app.js";
import type { Example } from "./closed-project-examples.js";
import { SHAPE, type ExampleWorld, type Things } from "./closed-project-example-world.js";

type Naming<T> = Record<string, (t: Things, w: ExampleWorld & { me: Person }) => T | T[]>;

const bucketOf = (w: ExampleWorld & { me: Person }): string => (w.me.id === w.lena.id ? w.bucketOfLenaId : w.bucketId);
const RULE = { trigger: { type: "task.created", config: {} }, conditions: { match: "all", items: [] }, steps: [], layout: {}, isActive: false, runOnWorkflowChanges: false };
const PAIR = ["one", "two"];
const LINE = { fromShapeId: "two", toShapeId: "three", arrowType: "simple", style: SHAPE.style };
const SCENE = { shapes: [], connections: [], groups: [], viewport: { x: 0, y: 0, zoom: 1 }, schemaVersion: 1 };
const EVERY_DAY = { cronExpression: "0 8 * * *", timezone: "UTC", variableExpressions: {} };
const each = <T>(values: readonly T[], make: (value: T) => Example): Example[] => values.map(make);

export const NAMING_REQUESTS: Naming<Example> = {
  "POST /tasks": (t, w) => [
    { body: { title: "New", projectId: t.projectId } },
    { body: { title: "New", projectId: t.projectId, sectionId: t.sectionId, parentTaskId: t.taskId } },
    { mixed: true, body: { title: "New", projectId: w.a.projectId, sectionId: t.sectionId } },
    { mixed: true, body: { title: "New", projectId: w.a.projectId, parentTaskId: t.taskId } },
  ],
  "POST /tasks/bulk": (t, w) => [
    ...each(["set_status", "assign", "delete", "duplicate"], (action) => ({
      body: { action, taskIds: [t.taskId], payload: { status: "done", assigneeId: w.olaf.id } },
    })),
    { body: { action: "move", taskIds: [w.a.taskId], payload: { sectionId: t.sectionId } } },
    { body: { action: "move", taskIds: [w.a.taskId], payload: { projectId: t.projectId } } },
  ],
  "POST /buckets/assign": (t, w) =>
    each([["TASK", t.taskId], ["PROJECT", t.projectId], ["SECTION", t.sectionId]], ([entityType, entityId]) => ({
      body: { bucketId: bucketOf(w), items: [{ entityType, entityId }] },
    })),
  "DELETE /buckets/assign": (t) => ({ body: { items: [{ entityType: "TASK", entityId: t.taskId }] } }),
  "DELETE /teams/:teamId/pins/:taskId": () => ({}),
  "POST /teams/:teamId/pins": (t) => ({ body: { taskId: t.secondId } }),
  "PUT /calendar/memberships/:entityType/:entityId": (t, w) =>
    ({ path: { entityType: "PROJECT", entityId: t.projectId }, body: { subCalendarIds: [w.calendarId] } }),

  // Relations of entries, forms and spaces
  "POST /cross-entity-links": (t, w) =>
    each([["task", t.secondId], ["section", t.sectionId]], ([entityType, entityId]) => ({
      body: { recordId: w.recordId, fieldId: w.relationFieldId, entityType, entityId },
    })),
  "POST /forms/:formId/links": (t) =>
    each([["task", t.secondId], ["project", t.projectId], ["page", t.pageId]], ([entityType, entityId]) => ({ body: { entityType, entityId } })),
  "DELETE /forms/:formId/links": (t) => ({ body: { entityType: "project", entityId: t.projectId } }),
  "POST /forms/:formId/automations": (t) => ({
    body: { name: "New", triggerType: "submission_created", actions: [{ type: "create_task", config: { projectId: t.projectId, title: "New" } }] },
  }),
  "PATCH /form-automations/:automationId": (t, w) => ({
    path: { automationId: w.a.formAutomationId }, body: { actions: [{ type: "create_task", config: { projectId: t.projectId, title: "New" } }] },
  }),
  "POST /spaces/:spaceId/projects": (t) => ({ body: { projectId: t.projectId } }),
  "DELETE /spaces/:spaceId/projects/:projectId": () => ({}),
  "POST /spaces/:spaceId/entries/:entryId/convert-to-task": (t, w) => [
    { body: { projectId: t.projectId } },
    { mixed: true, body: { projectId: w.a.projectId, sectionId: t.sectionId } },
  ],
  "POST /spaces/:spaceId/entries/:entryId/links": (t) =>
    each([["task", t.secondId], ["project", t.projectId], ["page", t.pageId]], ([targetType, targetId]) => ({ body: { targetType, targetId } })),

  // Apps, workflows, processes, reports, rights
  "POST /apps/:appId/components": (t) =>
    each([["PAGE", t.pageId], ["PAGE", t.subPageId]], ([kind, primitiveId]) => ({ body: { kind, primitiveId, label: "New" } })),
  "POST /apps/:appId/instances/:instanceId/attach": (t, w) =>
    each([["projectId", t.projectId], ["pageId", t.pageId]], ([field, primitiveId]) => ({ path: { instanceId: w.a.instanceId }, body: { field, primitiveId } })),
  "POST /apps/:appId/wires": (t) => ({ body: { sourceEvent: "task.created", targetAction: "task.create", actionConfig: { projectId: t.projectId, title: "New" } } }),
  "PATCH /apps/:appId/wires/:wireId": (t, w) => ({ path: { wireId: w.a.wireId }, body: { actionConfig: { projectId: t.projectId, title: "New" } } }),
  "POST /workspaces/:workspaceId/workflows": (t) => [
    { body: { name: "New", projectId: t.projectId } },
    { body: { name: "New", recipe: { key: "remind_assignee_overdue", inputs: { projectId: t.projectId } } } },
  ],
  "PUT /workflows/:workflowId/definition": (t, w) => ({ path: { workflowId: w.workflowId }, body: { version: 1, name: "New", projectId: t.projectId, rules: [] } }),
  "POST /workflows/:workflowId/test": (t, w) => ({ path: { workflowId: w.a.workflowId }, body: { rule: RULE, item: { kind: "task", id: t.taskId } } }),
  "POST /workspaces/:workspaceId/process-templates": (t, w) => ({
    body: { projectId: t.spareProjectId, ownerTeamId: w.teamId, responsibleUserId: w.olaf.id, slaHours: 8 },
  }),
  "POST /workspaces/:workspaceId/permissions": (t, w) => ({
    body: { subjectType: "USER", subjectId: w.tarek.id, resourceType: "PROJECT", resourceId: t.projectId, level: "VIEW" },
  }),
  "PATCH /process-templates/:id": () => ({ body: { slaHours: 9 } }),
  "POST /process-templates/:id/clone": () => ({ body: { name: "New" } }),
  "DELETE /process-templates/:id": () => ({}),
  "POST /deleted-items/:id/restore": (t) => [
    { path: { id: t.deletedTaskId }, body: { entityType: "Task" } },
    { path: { id: t.removedPageId }, body: { entityType: "Page" } },
  ],

  // Pages, wikis, boards
  "POST /workspaces/:workspaceId/pages": (t) => [{ body: { title: "New", projectId: t.projectId } }, { body: { title: "New", parentPageId: t.pageId } }],
  "POST /workspaces/:workspaceId/pages/:pageId/export": () => ({ body: { format: "markdown" }, refusal: "NOT_AVAILABLE" }),
  "POST /workspaces/:workspaceId/page-templates": (t) => ({ body: { sourcePageId: t.pageId, name: "New", locale: "en", tags: [] } }),
  "POST /page-templates/:templateId/instantiate": (t) => [
    { body: { variableValues: {}, projectId: t.projectId } },
    { body: { variableValues: {}, parentPageId: t.pageId } },
  ],
  "POST /workspaces/:workspaceId/page-schedules": (t, w) => [
    { body: { ...EVERY_DAY, templateId: w.templateId, name: "New", targetProjectId: t.projectId } },
    { body: { ...EVERY_DAY, templateId: w.templateId, name: "New", targetParentPageId: t.pageId } },
  ],
  "PATCH /page-schedules/:scheduleId": () => ({ body: { name: "New" } }),
  "POST /page-schedules/:scheduleId/trigger": () => ({}),
  "POST /workspaces/:workspaceId/publish": (t) => ({ body: { pageId: t.subPageId, slug: "new" } }),
  "PATCH /published-pages/:id": (_t, w) => ({ body: { workspaceId: w.workspaceId, slug: "newer" } }),
  "DELETE /published-pages/:id": () => ({}),
  "POST /workspaces/:workspaceId/wikis": (t) => ({ body: { name: "New", homePageId: t.thirdPageId } }),
  "POST /wikis/:wikiId/pages": (t, w) => ({ path: { wikiId: w.wikiId }, body: { pageId: t.thirdPageId } }),
  "DELETE /wikis/:wikiId/pages/:pageId": () => ({}),
  "POST /wikis/:wikiId/pages/:pageId/verify": (t) => ({ path: { pageId: t.wikiPageId } }),
  "POST /workspaces/:workspaceId/portals": (t) => ({ body: { name: "New", rootPageId: t.pageId } }),
  "POST /portals/:portalId/guests": (t, w) => ({ path: { portalId: w.a.portalId }, body: { email: "new@example.test", pages: [t.pageId] } }),
  "PATCH /synced-blocks/:canonicalBlockId": () => ({ body: { content: { type: "doc", content: [] } } }),
  "POST /:entityType/:entityId/versions": (t) => [
    { path: { entityType: "page", entityId: t.pageId }, body: { label: "New" } },
    { path: { entityType: "whiteboard", entityId: t.boardId }, body: { label: "New" } },
  ],
  "POST /versions/:snapshotId/restore": () => ({}),
  "PATCH /versions/:snapshotId": () => ({ body: { label: "New" } }),
  "DELETE /versions/:snapshotId": () => ({}),
  "POST /whiteboards/:whiteboardId/move-to-page": (t, w) => ({ path: { whiteboardId: w.shelfBoardId }, body: { pageId: t.pageId } }),
  "POST /whiteboards/:whiteboardId/promote": () => ({}),
  "PATCH /whiteboards/:whiteboardId": () => ({ body: { title: "New" } }),
  "DELETE /whiteboards/:whiteboardId": () => ({}),
  "POST /whiteboards/:whiteboardId/restore": (t) => ({ path: { whiteboardId: t.removedBoardId } }),
  "POST /whiteboards/:id/shapes": () => ({ body: { shape: SHAPE } }),
  "POST /whiteboards/:id/shapes/batch": () => ({ body: { shapes: [SHAPE] } }),
  "PATCH /whiteboards/:id/shapes/:shapeId": () => ({ path: { shapeId: "one" }, body: { patch: { content: "New" } } }),
  "POST /whiteboards/:id/connections": () => ({ body: { connection: LINE } }),
  "PATCH /whiteboards/:id/connections/:connectionId": () => ({ path: { connectionId: "line" }, body: { patch: { label: "New" } } }),
  "DELETE /whiteboards/:id/connections/:connectionId": () => ({ path: { connectionId: "line" } }),
  "POST /whiteboards/:id/groups": () => ({ body: { shapeIds: PAIR } }),
  "DELETE /whiteboards/:id/groups/:groupId": () => ({ path: { groupId: "pair" } }),
  "POST /whiteboards/:id/layout": () => ({ body: { algorithm: "grid" } }),
  "POST /whiteboards/:id/layout/align": () => ({ body: { shapeIds: PAIR, alignment: "left" } }),
  "POST /whiteboards/:id/layout/distribute": () => ({ body: { shapeIds: [...PAIR, "three"], axis: "horizontal" } }),
  "POST /whiteboards/:id/layout/z-order": () => ({ body: { shapeIds: PAIR, operation: "to_front" } }),
  "PUT /whiteboards/:id/scene": () => ({ body: { scene: SCENE } }),
  "POST /whiteboards/:id/shapes/delete-batch": () => ({ body: { shapeIds: ["one"] } }),
  "DELETE /whiteboards/:id/shapes/:shapeId": () => ({ path: { shapeId: "one" } }),
  "POST /whiteboards/:id/export": () => ({ body: { format: "svg" } }),
  "PUT /whiteboards/:whiteboardId/thumbnail": () => ({ body: { svg: "<svg xmlns=\"http://www.w3.org/2000/svg\"/>" } }),
  "PUT /whiteboards/:id/drawio": (t) => ({ path: { id: t.diagramId }, body: { xml: "<mxfile/>" } }),
  "DELETE /whiteboards/:id/drawio": (t) => ({ path: { id: t.diagramId } }),
  "POST /whiteboards/:id/drawio/pages": (t) => ({ path: { id: t.diagramId }, body: { name: "New" } }),
};

export const NAMING_TOOLS: Naming<Record<string, unknown>> = {
  create_process_template: (t, w) => ({ projectId: t.spareProjectId, ownerTeamId: w.teamId, responsibleUserId: w.olaf.id, slaHours: 8 }),
  update_process_template: (t) => ({ processTemplateId: t.processId, slaHours: 9 }),
  clone_process_template: (t) => ({ processTemplateId: t.processId, name: "New" }),
  delete_process_template: (t) => ({ processTemplateId: t.processId }),
  assign_to_bucket: (t, w) => [["TASK", t.taskId], ["PROJECT", t.projectId], ["SECTION", t.sectionId]].map(([entityType, entityId]) => ({ bucketId: bucketOf(w), entityType, entityId })),
  set_entity_calendar_memberships: (t, w) => ({ entityType: "PROJECT", entityId: t.projectId, subCalendarIds: [w.calendarId] }),

  // Relations of entries, forms and spaces
  create_cross_entity_link: (t, w) => [["task", t.secondId], ["section", t.sectionId]].map(([entityType, entityId]) => ({ recordId: w.recordId, fieldId: w.relationFieldId, entityType, entityId })),
  link_project_to_space: () => ({}),
  unlink_project_from_space: () => ({}),
  forms_link_to_entity: (t) => [["task", t.secondId], ["project", t.projectId], ["page", t.pageId]].map(([entity_type, entity_id]) => ({ entity_type, entity_id })),
  forms_unlink_from_entity: (t) => ({ entity_type: "project", entity_id: t.projectId }),
  forms_add_action: (t) => ({ name: "New", trigger: "on_submit", actions: [{ type: "create_task", config: { projectId: t.projectId, title: "New" } }] }),
  forms_update_action: (t, w) => ({ automation_id: w.a.formAutomationId, actions: [{ type: "create_task", config: { projectId: t.projectId, title: "New" } }] }),
  submissions_submit: (t) => ({ values: { wish: "New" }, source_entity_type: "project", source_entity_id: t.projectId, source_entity_name: "New" }),

  // Apps
  add_app_component: (t) => ({ kind: "PAGE", primitiveId: t.pageId }),
  create_app_wire: (t) => ({ sourceEvent: "task.created", targetAction: "task.create", actionConfig: { projectId: t.projectId, title: "New" } }),
  update_app_wire: (t, w) => ({ wireId: w.a.wireId, actionConfig: { projectId: t.projectId, title: "New" } }),
  attach_app_instance_pointer: (t, w) => [["projectId", t.projectId], ["pageId", t.pageId]].map(([field, primitiveId]) => ({ instanceId: w.a.instanceId, field, primitiveId })),

  // Pages, wikis, boards
  create_page: (t) => [{ title: "New", projectId: t.projectId }, { title: "New", parentPageId: t.pageId }],
  instantiate_template: (t) => [{ variableValues: {}, projectId: t.projectId }, { variableValues: {}, parentPageId: t.pageId }],
  create_wiki: (t) => ({ homePageId: t.thirdPageId }),
  add_wiki_page: (t, w) => ({ wikiId: w.wikiId, pageId: t.thirdPageId }),
  remove_wiki_page: () => ({}),
  verify_wiki_page: () => ({}),
  unverify_wiki_page: () => ({}),
  create_whiteboard_in_page: () => ({}),
  move_whiteboard_to_page: (t, w) => ({ whiteboardId: w.shelfBoardId, pageId: t.pageId }),
  update_whiteboard_title: () => ({}),
  promote_whiteboard_to_library: () => ({}),
  delete_whiteboard: () => ({}),
  delete_whiteboard_embed_block: (t) => ({ blockId: t.embedId }),
  add_shape: () => ({ shape: SHAPE }),
  add_shapes_batch: () => ({ shapes: [SHAPE] }),
  update_shape: () => ({ shapeId: "one", patch: { content: "New" } }),
  add_connection: () => ({ connection: LINE }),
  update_connection: () => ({ connectionId: "line", patch: { label: "New" } }),
  delete_connection: () => ({ connectionIds: ["line"] }),
  align_shapes: () => ({ shapeIds: PAIR }),
  distribute_shapes: () => ({ shapeIds: [...PAIR, "three"] }),
  set_z_order: () => ({ shapeIds: PAIR }),
  group_shapes: () => ({ shapeIds: PAIR }),
  ungroup_shapes: () => ({ groupId: "pair" }),
  replace_whiteboard_scene: () => ({ scene: SCENE }),
  delete_shape: () => ({ shapeIds: ["one"] }),
  auto_layout: () => ({ algorithm: "grid" }),
  set_drawio_xml: () => ({ xml: "<mxfile/>" }),
  append_drawio_page: () => ({}),
  clear_drawio_xml: () => ({}),
  create_entity_checkpoint: (t) => [{ entityType: "PAGE", entityId: t.pageId }, { entityType: "WHITEBOARD", entityId: t.boardId }],
  restore_entity_version: () => ({}),
};

/** Like the above, for things of the workspace that stay in their list with the closed part left out: only that part is safe. */
export const STAYING_REQUESTS: Naming<Example> = {
  "DELETE /apps/:appId": () => ({ query: { cascadePrimitives: "all" } }),
  "DELETE /apps/:appId/components/:componentId": () => ({}),
  "DELETE /apps/:appId/wires/:wireId": () => ({}),
  "POST /apps/:appId/duplicate": () => ({ body: { name: "New" } }),
  "PATCH /apps/:appId/instances/:instanceId": () => ({ body: { name: "New" } }),
  "DELETE /apps/:appId/instances/:instanceId": () => ({ query: { cascadePrimitives: "all" } }),
  "DELETE /cross-entity-links/:linkId": (t) => ({ path: { linkId: t.relationId } }),
  "DELETE /spaces/:spaceId/entries/:entryId/links/:linkId": (t) => ({ path: { linkId: t.entryLinkId } }),
  "DELETE /form-automations/:automationId": (t) => ({ path: { automationId: t.formAutomationId } }),
  "DELETE /page-schedules/:scheduleId": () => ({}),
  "PATCH /portals/:portalId": () => ({ body: { name: "New" } }),
  "DELETE /portals/:portalId": () => ({}),
  "PATCH /wikis/:wikiId": () => ({ body: { name: "New" } }),
  "DELETE /wikis/:wikiId": () => ({}),
  "DELETE /workspaces/:workspaceId/permissions/:permissionId": (t) => ({ path: { permissionId: t.grantId } }),
  "PATCH /workflows/:workflowId": () => ({ body: { name: "New" } }),
  "POST /workflows/:workflowId/duplicate": () => ({ body: { name: "New" } }),
  "DELETE /workflows/:workflowId": () => ({}),
  "POST /form-process-instances/:instanceId/comments": () => ({ body: { content: "New" } }),
  "POST /form-process-instances/:instanceId/cancel": () => ({}),
  "DELETE /base-records/:recordId": () => ({}),
};
export const STAYING_TOOLS: Naming<Record<string, unknown>> = {
  delete_app: () => ({ cascadePrimitives: "all" }),
  duplicate_app: () => ({}),
  delete_app_component: () => ({}),
  delete_app_wire: () => ({}),
  update_app_instance: () => ({ name: "New" }),
  delete_app_instance: () => ({ cascadePrimitives: "all" }),
  update_wiki: () => ({ name: "New" }),
  delete_wiki: () => ({}),
  forms_delete_action: (t) => ({ automation_id: t.formAutomationId }),
  cancel_form_process_instance: () => ({}),
};
