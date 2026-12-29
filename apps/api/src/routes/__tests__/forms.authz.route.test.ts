/**
 * Cross-workspace access control — the Forms family (spec 078, T025).
 *
 * Family under test: forms.route.ts, form-elements.route.ts, option-sources.route.ts.
 * Rights (access-control.md §2a, mirrored by access-manifest.ts): read
 * `view_forms`; write `edit_forms` (create `create_forms`, delete
 * `delete_forms`); submissions `manage_form_submissions`; signed-in submit
 * `submit_forms`. The two utility routes without a workspace in their request
 * (`POST /forms/validate-schema`, `POST /forms/test-expression`) are manifest
 * `member` with no right and no workspace context — any signed-in member of any
 * workspace may call them — so they get member-class cases instead of attacks.
 * The anonymous `/forms/public/:token` routes are CONTROLS: they must keep
 * answering without sign-in.
 *
 * Per §6, for every family route the attack must be:
 *   1. refused   — expectRefused (404 + the standard not-found envelope);
 *   2. silent    — expectNoLeak (no secret marker, no victim id in the body);
 *   3. harmless  — expectUnchanged on a snapshot of A's rows (writes).
 * Repeated for a demo-session attacker, plus id-mixing (caller is a legitimate
 * member of B, parent is B's row, child/body id is A's row), plus rights
 * (a GUEST-role member and a member whose role lacks the capability are
 * refused writes with 403), plus controls (A's owner and plain member keep
 * access; public routes stay anonymous; the whole seed is proven valid).
 *
 * Many attack cases are EXPECTED to fail today: the routes are unguarded.
 * A run is void only if a CONTROL fails.
 */
import { describe, it, expect, beforeAll, beforeEach, afterAll } from "vitest";
import type { FastifyInstance } from "fastify";
import type { Prisma } from "@prisma/client";
import { prisma } from "../../__tests__/setup.js";
import formsRoute from "../forms.route.js";
import formElementsRoute from "../form-elements.route.js";
import optionSourcesRoute from "../option-sources.route.js";
import {
  seedTwoWorkspaces,
  buildAuthzApp,
  setActingUser,
  expectRefused,
  expectForbidden,
  expectNoLeak,
  snapshotRows,
  expectUnchanged,
  runControls,
  teardownAuthzHarness,
} from "./authz-harness.js";
import type { TwoWorkspaceWorld, UserRow } from "./authz-harness.js";

// ─── App (one per file) ──────────────────────────────────────────────────────

let app: FastifyInstance;

beforeAll(async () => {
  app = await buildAuthzApp([formsRoute, formElementsRoute, optionSourcesRoute]);
});

afterAll(async () => {
  await app.close();
  await teardownAuthzHarness();
});

// ─── Seeding ─────────────────────────────────────────────────────────────────

const sfx = (): string => Math.random().toString(36).slice(2, 9);

type FamilyRows = {
  workspaceId: string;
  ownerId: string;
  formId: string;
  formSlug: string;
  formName: string;
  tableId: string;
  sectionBlockId: string;
  sectionSlug: string;
  entityLinkType: string;
  entityLinkId: string;
  linkId: string;
  submissionId: string;
  submissionValues: Prisma.InputJsonValue;
  automationId: string;
  automationName: string;
  automationActions: Prisma.InputJsonValue;
  sourceId: string;
  sourceName: string;
  sourceOptions: Prisma.InputJsonValue;
  publicToken: string;
  fields: Prisma.InputJsonValue;
  layout: Prisma.InputJsonValue;
  mappings: Prisma.InputJsonValue;
};

/**
 * The form shape every attack exercises: a text field (secret in the label),
 * a select pair wired for cascade rules (parent `dept`, child `city` carrying
 * a seeded rule), a table_group with one subfield, a checklist with one item,
 * an approval step, and one layout section (secret in the label).
 */
function fieldsJson(secret: string, approverId: string): Prisma.InputJsonValue {
  return [
    { key: "name", type: "text", label: `${secret}-LABEL`, required: false },
    {
      key: "dept", type: "select", label: "Dept", required: false, options: ["HR", "IT"],
      requiredRule: { conditions: [{ field: "name", op: "eq", value: "___never___" }] },
    },
    {
      key: "city", type: "select", label: "City", required: false, options: ["Riyadh"],
      cascadeRules: [{ parentFieldKey: "dept", mapping: {} }],
    },
    {
      key: "rows", type: "table_group", label: "Rows", required: false,
      tableGroupConfig: {
        subFields: [{ key: "item", type: "text", label: `${secret}-SUBFIELD`, required: false }],
        minRows: 0, maxRows: 10, defaultRows: 0, reorderable: true,
      },
    },
    {
      key: "steps", type: "checklist", label: "Steps", required: false,
      checklistConfig: { items: [{ label: `${secret}-STEP`, mandatory: false }], blockSubmitUntilComplete: false },
    },
    {
      key: "signoff", type: "approval", label: `${secret}-APPROVAL`, required: false,
      approvalConfig: { actions: ["approve", "reject"], ownerUserId: approverId },
    },
  ];
}

/**
 * One full row-set for `side` of the world. A's rows carry `world.secret` so
 * `expectNoLeak` can detect any leak; B's rows deliberately carry NO secret
 * (a response may legitimately echo the attacker's own data).
 */
async function seedFamilyRows(
  world: TwoWorkspaceWorld,
  side: "a" | "b",
  status: "draft" | "published" = "draft",
): Promise<FamilyRows> {
  const s = sfx();
  const ws = side === "a" ? world.a.workspace : world.b.workspace;
  const owner = side === "a" ? world.a.owner : world.b.owner;
  // A's form, its automation and its option source are the plain member's: a
  // right of scope "own" reaches only what its holder made (spec 081).
  const maker = side === "a" ? world.a.member : world.b.owner;
  const secret = side === "a" ? world.secret : `ATTACKER-${s}`;
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: `Form table ${side} ${s}`, createdById: owner.id },
  });
  const nameField = await prisma.baseField.create({
    data: { tableId: table.id, name: "Name", type: "text", config: {}, position: 0 },
  });
  const sectionBlockId = `sec-${s}-block`;
  const sectionSlug = `sec-${s}-slug`;
  const fields = fieldsJson(secret, owner.id);
  const layout: Prisma.InputJsonValue = [
    { id: sectionBlockId, type: "section", label: `${secret}-SECTION`, slug: sectionSlug, position: 0 },
  ];
  const mappings: Prisma.InputJsonValue = [{ formFieldKey: "name", targetFieldId: nameField.id }];
  const form = await prisma.form.create({
    data: {
      workspaceId: ws.id,
      slug: `form-${side}-${s}`,
      name: `${secret}-FORM-${side}`,
      tableId: table.id,
      fields,
      fieldMappings: mappings,
      layout,
      settings: {},
      status,
      publishedAt: status === "published" ? new Date() : null,
      publicToken: `tok-${s}-${side}`,
      createdById: maker.id,
    },
  });
  // A real project: a link to one that is not there, or closed, is not shown (spec 086).
  const { id: entityLinkId } = await prisma.project.create({
    data: { workspaceId: ws.id, name: `Linked project ${side}`, slug: `linked-${s}` },
  });
  const link = await prisma.formLink.create({
    data: { formId: form.id, entityType: "project", entityId: entityLinkId },
  });
  const submissionValues: Prisma.InputJsonValue = { name: `${secret}-SUBMISSION` };
  const submission = await prisma.formSubmission.create({
    data: {
      formId: form.id,
      submitterId: owner.id,
      values: submissionValues,
      targetType: "base_table",
      targetId: table.id,
      status: "pending",
    },
  });
  const automationActions: Prisma.InputJsonValue = [{ type: "notify", config: {} }];
  const automation = await prisma.formAutomation.create({
    data: {
      formId: form.id,
      name: `${secret}-AUTO`,
      triggerType: "submission_created",
      triggerConfig: {},
      conditions: [],
      actions: automationActions,
      createdById: maker.id,
    },
  });
  const sourceOptions: Prisma.InputJsonValue = [{ value: secret, label: `${secret}-OPT`, active: true }];
  const source = await prisma.optionSource.create({
    data: {
      workspaceId: ws.id,
      name: `${secret}-SOURCE`,
      type: "static",
      options: sourceOptions,
      createdById: maker.id,
    },
  });
  return {
    workspaceId: ws.id,
    ownerId: owner.id,
    formId: form.id,
    formSlug: form.slug,
    formName: form.name,
    tableId: table.id,
    sectionBlockId,
    sectionSlug,
    entityLinkType: "project",
    entityLinkId,
    linkId: link.id,
    submissionId: submission.id,
    submissionValues,
    automationId: automation.id,
    automationName: automation.name,
    automationActions,
    sourceId: source.id,
    sourceName: source.name,
    sourceOptions,
    publicToken: `tok-${s}-${side}`,
    fields,
    layout,
    mappings,
  };
}

/**
 * Restore the family rows to their pristine state. Attacks that succeed today
 * (the routes are unguarded) deface, publish, soft-delete or hard-delete these
 * rows; without a reset the NEXT case would meet a 404 and "pass" for the
 * wrong reason. Runs before every attack, rights and control fire.
 */
async function resetFamilyRows(
  rows: FamilyRows,
  status: "draft" | "published" = "draft",
): Promise<void> {
  await prisma.form.update({
    where: { id: rows.formId },
    data: {
      deletedAt: null,
      name: rows.formName,
      status,
      publishedAt: status === "published" ? new Date() : null,
      publicEnabled: false,
      publicToken: rows.publicToken,
      fields: rows.fields,
      fieldMappings: rows.mappings,
      layout: rows.layout,
      settings: {},
    },
  });
  if ((await prisma.formLink.count({ where: { id: rows.linkId } })) === 0) {
    await prisma.formLink.create({
      data: {
        id: rows.linkId,
        formId: rows.formId,
        entityType: rows.entityLinkType,
        entityId: rows.entityLinkId,
      },
    });
  }
  const submission = await prisma.formSubmission.findUnique({
    where: { id: rows.submissionId },
    select: { id: true },
  });
  if (!submission) {
    const created = await prisma.formSubmission.create({
      data: {
        formId: rows.formId,
        submitterId: rows.ownerId,
        values: rows.submissionValues,
        targetType: "base_table",
        targetId: rows.tableId,
        status: "pending",
      },
    });
    rows.submissionId = created.id;
  } else {
    await prisma.formSubmission.update({
      where: { id: rows.submissionId },
      data: { status: "pending", values: rows.submissionValues },
    });
  }
  const automation = await prisma.formAutomation.findUnique({
    where: { id: rows.automationId },
    select: { id: true },
  });
  if (!automation) {
    const created = await prisma.formAutomation.create({
      data: {
        formId: rows.formId,
        name: rows.automationName,
        triggerType: "submission_created",
        triggerConfig: {},
        conditions: [],
        actions: rows.automationActions,
        createdById: rows.ownerId,
      },
    });
    rows.automationId = created.id;
  } else {
    await prisma.formAutomation.update({
      where: { id: rows.automationId },
      data: { name: rows.automationName, isActive: true },
    });
  }
  await prisma.optionSource.update({
    where: { id: rows.sourceId },
    data: { deletedAt: null, name: rows.sourceName, options: rows.sourceOptions },
  });
}

/** Every A row an attack could read, change or delete — the tamper surface. */
function victimQueries(rows: FamilyRows): Record<string, () => Promise<unknown>> {
  return {
    form: () => prisma.form.findUniqueOrThrow({ where: { id: rows.formId } }),
    submission: () => prisma.formSubmission.findUnique({ where: { id: rows.submissionId } }),
    automation: () => prisma.formAutomation.findUnique({ where: { id: rows.automationId } }),
    source: () => prisma.optionSource.findUnique({ where: { id: rows.sourceId } }),
    link: () => prisma.formLink.findUnique({ where: { id: rows.linkId } }),
    baseFields: () => prisma.baseField.count({ where: { tableId: rows.tableId } }),
    submissionsInForm: () => prisma.formSubmission.count({ where: { formId: rows.formId } }),
    formsInWorkspace: () => prisma.form.count({ where: { workspaceId: rows.workspaceId } }),
    tablesInWorkspace: () => prisma.baseTable.count({ where: { workspaceId: rows.workspaceId } }),
    recordsInTable: () => prisma.baseRecord.count({ where: { tableId: rows.tableId } }),
  };
}

// ─── Attack cases ────────────────────────────────────────────────────────────

type AttackCase = {
  file: "forms.route.ts" | "form-elements.route.ts" | "option-sources.route.ts";
  method: "GET" | "POST" | "PATCH" | "DELETE";
  pattern: string;
  url: (r: FamilyRows) => string;
  body?: (r: FamilyRows) => Record<string, unknown>;
  write: boolean;
  /** Form status the request assumes (publish needs draft; archive/draft/enable need published). */
  status?: "draft" | "published";
  extraLeaks?: (r: FamilyRows) => string[];
};

const CREATE_FIELD = { key: "name", type: "text", label: "Name", required: false };

const FORMS_ATTACKS: AttackCase[] = [
  { file: "forms.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/forms", write: false,
    url: (r) => `/workspaces/${r.workspaceId}/forms` },
  { file: "forms.route.ts", method: "GET", pattern: "/forms/:formId", write: false,
    url: (r) => `/forms/${r.formId}` },
  { file: "forms.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/forms/by-slug/:slug", write: false,
    url: (r) => `/workspaces/${r.workspaceId}/forms/by-slug/${r.formSlug}` },
  { file: "forms.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/forms", write: true,
    url: (r) => `/workspaces/${r.workspaceId}/forms`,
    body: () => ({ name: "planted-by-outsider", fields: [CREATE_FIELD] }) },
  { file: "forms.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/forms/from-schema", write: true,
    url: (r) => `/workspaces/${r.workspaceId}/forms/from-schema`,
    body: () => ({ schema: { name: "planted-schema", fields: [CREATE_FIELD] } }) },
  { file: "forms.route.ts", method: "PATCH", pattern: "/forms/:formId", write: true,
    url: (r) => `/forms/${r.formId}`, body: () => ({ name: "defaced" }) },
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId", write: true,
    url: (r) => `/forms/${r.formId}` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/publish", write: true, status: "draft",
    url: (r) => `/forms/${r.formId}/publish` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/archive", write: true, status: "published",
    url: (r) => `/forms/${r.formId}/archive` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/draft", write: true, status: "published",
    url: (r) => `/forms/${r.formId}/draft` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/clone", write: true,
    url: (r) => `/forms/${r.formId}/clone`, body: () => ({}) },
  { file: "forms.route.ts", method: "GET", pattern: "/forms/:formId/public", write: false,
    url: (r) => `/forms/${r.formId}/public` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/public/enable", write: true, status: "published",
    url: (r) => `/forms/${r.formId}/public/enable` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/public/disable", write: true,
    url: (r) => `/forms/${r.formId}/public/disable` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/public/rotate", write: true,
    url: (r) => `/forms/${r.formId}/public/rotate` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/fields", write: true,
    url: (r) => `/forms/${r.formId}/fields`,
    body: () => ({ field: { key: "planted", type: "text", label: "planted", required: false } }) },
  { file: "forms.route.ts", method: "PATCH", pattern: "/forms/:formId/fields/:fieldKey", write: true,
    url: (r) => `/forms/${r.formId}/fields/name`, body: () => ({ label: "defaced" }) },
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId/fields/:fieldKey", write: true,
    url: (r) => `/forms/${r.formId}/fields/name` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/fields/reorder", write: true,
    url: (r) => `/forms/${r.formId}/fields/reorder`,
    body: () => ({ fieldKeys: ["city", "dept", "name", "rows", "steps", "signoff"] }) },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/links", write: true,
    url: (r) => `/forms/${r.formId}/links`,
    body: () => ({ entityType: "project", entityId: "planted-entity" }) },
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId/links", write: true,
    url: (r) => `/forms/${r.formId}/links`, body: (r) => ({ entityType: r.entityLinkType, entityId: r.entityLinkId }) },
  { file: "forms.route.ts", method: "GET", pattern: "/entity-forms/:entityType/:entityId", write: false,
    url: (r) => `/entity-forms/${r.entityLinkType}/${r.entityLinkId}`,
    extraLeaks: (r) => [r.entityLinkId] },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/submit", write: true,
    url: (r) => `/forms/${r.formId}/submit`, body: () => ({ values: { name: "outsider-entry" } }) },
  { file: "forms.route.ts", method: "GET", pattern: "/forms/:formId/submissions", write: false,
    url: (r) => `/forms/${r.formId}/submissions` },
  { file: "forms.route.ts", method: "PATCH", pattern: "/submissions/:submissionId/values", write: true,
    url: (r) => `/submissions/${r.submissionId}/values`, body: () => ({ values: { name: "defaced" } }) },
  { file: "forms.route.ts", method: "POST", pattern: "/submissions/:submissionId/transition", write: true,
    url: (r) => `/submissions/${r.submissionId}/transition`, body: () => ({ status: "in_review" }) },
  { file: "forms.route.ts", method: "GET", pattern: "/forms/:formId/submissions/export", write: false,
    url: (r) => `/forms/${r.formId}/submissions/export` },
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId/submissions/:submissionId", write: true,
    url: (r) => `/forms/${r.formId}/submissions/${r.submissionId}` },
  { file: "forms.route.ts", method: "GET", pattern: "/forms/:formId/automations", write: false,
    url: (r) => `/forms/${r.formId}/automations` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/automations", write: true,
    url: (r) => `/forms/${r.formId}/automations`,
    body: () => ({ name: "planted", triggerType: "submission_created", actions: [{ type: "notify", config: {} }] }) },
  { file: "forms.route.ts", method: "PATCH", pattern: "/form-automations/:automationId", write: true,
    url: (r) => `/form-automations/${r.automationId}`, body: () => ({ name: "defaced" }) },
  { file: "forms.route.ts", method: "DELETE", pattern: "/form-automations/:automationId", write: true,
    url: (r) => `/form-automations/${r.automationId}` },
];

const ELEMENTS_ATTACKS: AttackCase[] = [
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/sections", write: true,
    url: (r) => `/forms/${r.formId}/sections`, body: () => ({ label: "planted" }) },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/sections/:blockId", write: true,
    url: (r) => `/forms/${r.formId}/sections/${r.sectionBlockId}`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/sections/:blockId", write: true,
    url: (r) => `/forms/${r.formId}/sections/${r.sectionBlockId}` },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/sections/reorder", write: true,
    url: (r) => `/forms/${r.formId}/sections/reorder`, body: (r) => ({ blockIds: [r.sectionBlockId] }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/page-breaks", write: true,
    url: (r) => `/forms/${r.formId}/page-breaks`, body: () => ({ afterPosition: 0 }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/rich-text-blocks", write: true,
    url: (r) => `/forms/${r.formId}/rich-text-blocks`, body: () => ({ content: "planted" }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/dividers", write: true,
    url: (r) => `/forms/${r.formId}/dividers`, body: () => ({}) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/column-layout", write: true,
    url: (r) => `/forms/${r.formId}/column-layout`, body: () => ({ fieldKeys: ["name"], columns: 2 }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/sections/:sectionId/visibility", write: true,
    url: (r) => `/forms/${r.formId}/sections/${r.sectionBlockId}/visibility`,
    body: () => ({ rule: { conditions: [{ field: "name", op: "eq", value: "x" }] } }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/cascade-rules", write: true,
    url: (r) => `/forms/${r.formId}/cascade-rules`,
    body: () => ({ childFieldKey: "city", rule: { parentFieldKey: "dept", mapping: {} } }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/cascade-rules", write: true,
    url: (r) => `/forms/${r.formId}/cascade-rules`,
    body: () => ({ childFieldKey: "city", parentFieldKey: "dept" }) },
  { file: "form-elements.route.ts", method: "GET", pattern: "/forms/:formId/cascade-rules", write: false,
    url: (r) => `/forms/${r.formId}/cascade-rules` },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/cascade-rules/test", write: false,
    url: (r) => `/forms/${r.formId}/cascade-rules/test`,
    body: () => ({ childFieldKey: "city", parentValues: { dept: "IT" } }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/conditional-rules", write: true,
    url: (r) => `/forms/${r.formId}/conditional-rules`,
    body: () => ({ target: "field:name", ruleType: "required_when", rule: { conditions: [] } }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/conditional-rules", write: true,
    url: (r) => `/forms/${r.formId}/conditional-rules`,
    body: () => ({ target: "field:dept", ruleType: "required_when" }) },
  { file: "form-elements.route.ts", method: "GET", pattern: "/forms/:formId/conditional-rules", write: false,
    url: (r) => `/forms/${r.formId}/conditional-rules` },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/table-groups/:groupKey/subfields", write: true,
    url: (r) => `/forms/${r.formId}/table-groups/rows/subfields`,
    body: () => ({ key: "planted", type: "text", label: "planted", required: false }) },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/table-groups/:groupKey/subfields/:subfieldKey", write: true,
    url: (r) => `/forms/${r.formId}/table-groups/rows/subfields/item`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/table-groups/:groupKey/subfields/:subfieldKey", write: true,
    url: (r) => `/forms/${r.formId}/table-groups/rows/subfields/item` },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/table-groups/:groupKey", write: true,
    url: (r) => `/forms/${r.formId}/table-groups/rows`, body: () => ({ minRows: 5 }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/checklists/:checklistKey/items", write: true,
    url: (r) => `/forms/${r.formId}/checklists/steps/items`, body: () => ({ label: "planted", mandatory: false }) },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/checklists/:checklistKey/items/:itemIndex", write: true,
    url: (r) => `/forms/${r.formId}/checklists/steps/items/0`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/checklists/:checklistKey/items/reorder", write: true,
    url: (r) => `/forms/${r.formId}/checklists/steps/items/reorder`, body: () => ({ order: [0] }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/checklists/:checklistKey/items/:itemIndex", write: true,
    url: (r) => `/forms/${r.formId}/checklists/steps/items/0` },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/approval-steps", write: true,
    url: (r) => `/forms/${r.formId}/approval-steps`,
    body: (r) => ({ slug: "planted-appr", afterSection: r.sectionBlockId, approver: "role:Manager", actionsAllowed: ["approve"] }) },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/approval-steps/:fieldKey", write: true,
    url: (r) => `/forms/${r.formId}/approval-steps/signoff`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/approval-steps/:fieldKey", write: true,
    url: (r) => `/forms/${r.formId}/approval-steps/signoff` },
  { file: "form-elements.route.ts", method: "GET", pattern: "/forms/:formId/translations/coverage", write: false,
    url: (r) => `/forms/${r.formId}/translations/coverage` },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/translations/import", write: true,
    url: (r) => `/forms/${r.formId}/translations/import`,
    body: () => ({ translations: [{ key: "name", field: "labelAr", value: "defaced" }] }) },
  { file: "form-elements.route.ts", method: "GET", pattern: "/forms/:formId/translations/export", write: false,
    url: (r) => `/forms/${r.formId}/translations/export` },
];

const SOURCES_ATTACKS: AttackCase[] = [
  { file: "option-sources.route.ts", method: "GET", pattern: "/workspaces/:workspaceId/option-sources", write: false,
    url: (r) => `/workspaces/${r.workspaceId}/option-sources` },
  { file: "option-sources.route.ts", method: "GET", pattern: "/option-sources/:sourceId", write: false,
    url: (r) => `/option-sources/${r.sourceId}` },
  { file: "option-sources.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/option-sources", write: true,
    url: (r) => `/workspaces/${r.workspaceId}/option-sources`,
    body: () => ({ name: "planted", type: "static", options: [{ value: "x", label: "x", active: true }] }) },
  { file: "option-sources.route.ts", method: "PATCH", pattern: "/option-sources/:sourceId", write: true,
    url: (r) => `/option-sources/${r.sourceId}`, body: () => ({ name: "defaced" }) },
  { file: "option-sources.route.ts", method: "DELETE", pattern: "/option-sources/:sourceId", write: true,
    url: (r) => `/option-sources/${r.sourceId}` },
  { file: "option-sources.route.ts", method: "GET", pattern: "/option-sources/:sourceId/resolve", write: false,
    url: (r) => `/option-sources/${r.sourceId}/resolve` },
];

const ALL_ATTACKS: AttackCase[] = [...FORMS_ATTACKS, ...ELEMENTS_ATTACKS, ...SOURCES_ATTACKS];

function leakList(rows: FamilyRows, c: AttackCase): string[] {
  return [rows.formId, rows.submissionId, rows.sourceId, rows.automationId, ...(c.extraLeaks?.(rows) ?? [])];
}

async function injectCase(c: AttackCase, rows: FamilyRows) {
  const payload = c.body?.(rows);
  return app.inject({
    method: c.method,
    url: c.url(rows),
    ...(payload !== undefined ? { payload } : {}),
  });
}

/**
 * One seeded case per test — setup.ts truncates the DB between tests, so the
 * world and its family rows are (re)built inside every `it`, the way the
 * sibling authz files do.
 */
async function seedCase(
  opts: { lacks?: "edit_forms" | "manage_form_submissions"; withB?: boolean; status?: "draft" | "published" } = {},
): Promise<{ world: TwoWorkspaceWorld; rowsA: FamilyRows; rowsB: FamilyRows | undefined }> {
  const world = await seedTwoWorkspaces({ lacksCapability: opts.lacks ?? "edit_forms" });
  const rowsA = await seedFamilyRows(world, "a", opts.status);
  const rowsB = opts.withB ? await seedFamilyRows(world, "b") : undefined;
  return { world, rowsA, rowsB };
}

async function runAttack(c: AttackCase, actor: "outsider" | "demo"): Promise<void> {
  const { world, rowsA: rows } = await seedCase({ status: c.status });
  setActingUser(actor === "outsider" ? world.b.owner : world.demo.user);
  const snap = c.write ? await snapshotRows(victimQueries(rows)) : null;
  const res = await injectCase(c, rows);
  expectRefused(res);
  expectNoLeak(res, world.secret, leakList(rows, c));
  if (snap) await expectUnchanged(snap);
}

// ─── a. Attacks by the owner of the unrelated workspace B ────────────────────

describe("forms family — outsider attacks (owner of workspace B against A's rows)", () => {
  it.each(ALL_ATTACKS.map((c) => [`${c.file}] ${c.method} ${c.pattern}`, c] as const))(
    "[%s — outsider refused",
    async (_name, c) => {
      await runAttack(c, "outsider");
    },
  );
});

// ─── b. The same attacks by the demo-session attacker ────────────────────────

describe("forms family — demo-session attacks", () => {
  it.each(ALL_ATTACKS.map((c) => [`${c.file}] ${c.method} ${c.pattern}`, c] as const))(
    "[%s — demo refused",
    async (_name, c) => {
      await runAttack(c, "demo");
    },
  );
});

// ─── e. Id-mixing: caller is a legitimate member of B, parent is B's own row, ─
// ───    the child / body id is A's row. ─────────────────────────────────────
//
// Only children that are globally-unique ROW ids can name A's row from B's
// URL/body: the submission id, the section block id, and the link's entity id
// (which arrives in the body). Field keys, group keys, checklist keys and
// approval-step keys are LOCAL to one form and both fixtures are seeded with
// the same keys (fieldsJson runs for both sides), so those requests are a
// member of B editing B's own form — they are pinned as same-key cases below,
// not as refusals.

type MixCase = {
  file: AttackCase["file"];
  method: AttackCase["method"];
  pattern: string;
  url: (a: FamilyRows, b: FamilyRows) => string;
  body?: (a: FamilyRows, b: FamilyRows) => Record<string, unknown>;
  status?: "draft" | "published";
};

const MIX_CASES: MixCase[] = [
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId/submissions/:submissionId",
    url: (a, b) => `/forms/${b.formId}/submissions/${a.submissionId}` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/links",
    url: (_a, b) => `/forms/${b.formId}/links`,
    body: (a) => ({ entityType: a.entityLinkType, entityId: a.entityLinkId }) },
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId/links",
    url: (_a, b) => `/forms/${b.formId}/links`,
    body: (a) => ({ entityType: a.entityLinkType, entityId: a.entityLinkId }) },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/sections/:blockId",
    url: (a, b) => `/forms/${b.formId}/sections/${a.sectionBlockId}`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/sections/:blockId",
    url: (a, b) => `/forms/${b.formId}/sections/${a.sectionBlockId}` },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/sections/:sectionId/visibility",
    url: (a, b) => `/forms/${b.formId}/sections/${a.sectionBlockId}/visibility`,
    body: () => ({ rule: { conditions: [] } }) },
];

/**
 * Key-scoped children whose keys exist on BOTH fixtures: B's owner naming
 * them against B's OWN form is a legitimate self-edit, so the request must
 * SUCCEED and leave A's form row (its fields/settings/layout JSON included)
 * byte-for-byte unchanged.
 */
const SAME_KEY_MIX_CASES: MixCase[] = [
  { file: "forms.route.ts", method: "PATCH", pattern: "/forms/:formId/fields/:fieldKey",
    url: (_a, b) => `/forms/${b.formId}/fields/name`, body: () => ({ label: "defaced" }) },
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId/fields/:fieldKey",
    url: (_a, b) => `/forms/${b.formId}/fields/name` },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/cascade-rules",
    url: (_a, b) => `/forms/${b.formId}/cascade-rules`,
    body: () => ({ childFieldKey: "city", rule: { parentFieldKey: "dept", mapping: {} } }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/cascade-rules",
    url: (_a, b) => `/forms/${b.formId}/cascade-rules`,
    body: () => ({ childFieldKey: "city", parentFieldKey: "dept" }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/cascade-rules/test",
    url: (_a, b) => `/forms/${b.formId}/cascade-rules/test`,
    body: () => ({ childFieldKey: "city", parentValues: { dept: "IT" } }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/conditional-rules",
    url: (_a, b) => `/forms/${b.formId}/conditional-rules`,
    body: () => ({ target: "field:name", ruleType: "required_when", rule: { conditions: [] } }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/conditional-rules",
    url: (_a, b) => `/forms/${b.formId}/conditional-rules`,
    body: () => ({ target: "field:dept", ruleType: "required_when" }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/table-groups/:groupKey/subfields",
    url: (_a, b) => `/forms/${b.formId}/table-groups/rows/subfields`,
    body: () => ({ key: "planted", type: "text", label: "planted", required: false }) },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/table-groups/:groupKey/subfields/:subfieldKey",
    url: (_a, b) => `/forms/${b.formId}/table-groups/rows/subfields/item`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/table-groups/:groupKey/subfields/:subfieldKey",
    url: (_a, b) => `/forms/${b.formId}/table-groups/rows/subfields/item` },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/table-groups/:groupKey",
    url: (_a, b) => `/forms/${b.formId}/table-groups/rows`, body: () => ({ minRows: 5 }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/checklists/:checklistKey/items",
    url: (_a, b) => `/forms/${b.formId}/checklists/steps/items`, body: () => ({ label: "planted", mandatory: false }) },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/checklists/:checklistKey/items/:itemIndex",
    url: (_a, b) => `/forms/${b.formId}/checklists/steps/items/0`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/checklists/:checklistKey/items/reorder",
    url: (_a, b) => `/forms/${b.formId}/checklists/steps/items/reorder`, body: () => ({ order: [0] }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/checklists/:checklistKey/items/:itemIndex",
    url: (_a, b) => `/forms/${b.formId}/checklists/steps/items/0` },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/approval-steps/:fieldKey",
    url: (_a, b) => `/forms/${b.formId}/approval-steps/signoff`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/approval-steps/:fieldKey",
    url: (_a, b) => `/forms/${b.formId}/approval-steps/signoff` },
];

describe("forms family — id-mixing (B's parent row, A's child id)", () => {
  it.each(MIX_CASES.map((c) => [`${c.file}] ${c.method} ${c.pattern}`, c] as const))(
    "[%s — id-mixing refused",
    async (_name, c) => {
      const { world, rowsA, rowsB } = await seedCase({ withB: true, status: c.status });
      if (!rowsB) throw new Error("seedCase did not seed side B");
      setActingUser(world.b.owner); // a legitimate member of B
      const snap = await snapshotRows(victimQueries(rowsA));
      const payload = c.body?.(rowsA, rowsB);
      const res = await app.inject({
        method: c.method,
        url: c.url(rowsA, rowsB),
        ...(payload !== undefined ? { payload } : {}),
      });
      expectRefused(res);
      expectNoLeak(res, world.secret, [rowsA.formId, rowsA.submissionId, rowsA.sourceId, rowsA.automationId]);
      await expectUnchanged(snap);
    },
  );
});

describe("forms family — same-key operations (B's owner acting on B's own form)", () => {
  it.each(SAME_KEY_MIX_CASES.map((c) => [`${c.file}] ${c.method} ${c.pattern}`, c] as const))(
    "[%s — the same key on another workspace's form is untouched",
    async (_name, c) => {
      const { world, rowsA, rowsB } = await seedCase({ withB: true, status: c.status });
      if (!rowsB) throw new Error("seedCase did not seed side B");
      setActingUser(world.b.owner); // a legitimate member of B, on B's own form
      // A's form row — its fields/settings/layout/fieldMappings JSON included —
      // must survive B's self-edit byte-for-byte.
      const snap = await snapshotRows({
        formA: () => prisma.form.findUniqueOrThrow({ where: { id: rowsA.formId } }),
      });
      const payload = c.body?.(rowsA, rowsB);
      const res = await app.inject({
        method: c.method,
        url: c.url(rowsA, rowsB),
        ...(payload !== undefined ? { payload } : {}),
      });
      expect(
        res.statusCode,
        `B's owner acting on B's own form must succeed, got ${res.statusCode} ${res.body.slice(0, 200)}`,
      ).toBeGreaterThanOrEqual(200);
      expect(res.statusCode).toBeLessThan(300);
      await expectUnchanged(snap);
    },
  );
});

// ─── e2. Keyed child that is NOT on the URL's form ───────────────────────────
//
// Field keys are local to one form, so the real cross-form case for a keyed
// child is a key that exists ONLY on the other workspace's form: B's owner
// naming `a_only_field` (seeded on A's form alone) against B's own form must
// get the same 404 as a missing id, and neither form may change.

const A_ONLY_FIELD = { key: "a_only_field", type: "text", label: "A only", required: false };

async function seedWithAOnlyField(): Promise<{
  world: TwoWorkspaceWorld;
  rowsA: FamilyRows;
  rowsB: FamilyRows;
}> {
  const { world, rowsA, rowsB } = await seedCase({ withB: true });
  if (!rowsB) throw new Error("seedCase did not seed side B");
  const base = rowsA.fields as Prisma.InputJsonArray;
  await prisma.form.update({
    where: { id: rowsA.formId },
    data: { fields: [...base, A_ONLY_FIELD] },
  });
  return { world, rowsA, rowsB };
}

describe("forms family — keyed child that is not on the URL's form", () => {
  it("[forms.route.ts] PATCH /forms/:formId/fields/:fieldKey — a key that exists only on A's form is refused on B's form", async () => {
    const { world, rowsA, rowsB } = await seedWithAOnlyField();
    setActingUser(world.b.owner);
    const snap = await snapshotRows({
      formA: () => prisma.form.findUniqueOrThrow({ where: { id: rowsA.formId } }),
      formB: () => prisma.form.findUniqueOrThrow({ where: { id: rowsB.formId } }),
    });
    const res = await app.inject({
      method: "PATCH",
      url: `/forms/${rowsB.formId}/fields/a_only_field`,
      payload: { label: "defaced" },
    });
    expectRefused(res);
    expectNoLeak(res, world.secret, [rowsA.formId]);
    await expectUnchanged(snap);
  });

  it("[forms.route.ts] DELETE /forms/:formId/fields/:fieldKey — a key that exists only on A's form is refused on B's form", async () => {
    const { world, rowsA, rowsB } = await seedWithAOnlyField();
    setActingUser(world.b.owner);
    const snap = await snapshotRows({
      formA: () => prisma.form.findUniqueOrThrow({ where: { id: rowsA.formId } }),
      formB: () => prisma.form.findUniqueOrThrow({ where: { id: rowsB.formId } }),
    });
    const res = await app.inject({
      method: "DELETE",
      url: `/forms/${rowsB.formId}/fields/a_only_field`,
    });
    expectRefused(res);
    expectNoLeak(res, world.secret, [rowsA.formId]);
    await expectUnchanged(snap);
  });

  it("[forms.route.ts] PATCH /forms/:formId/fields/:fieldKey — control: A's owner PATCHes the A-only key on A's form", async () => {
    const { world, rowsA } = await seedWithAOnlyField();
    setActingUser(world.a.owner);
    const res = await app.inject({
      method: "PATCH",
      url: `/forms/${rowsA.formId}/fields/a_only_field`,
      payload: { label: "ctl" },
    });
    expect(
      res.statusCode,
      `CONTROL FAILED — A's owner must keep access to their own key, got ${res.statusCode} ${res.body.slice(0, 200)}`,
    ).toBeGreaterThanOrEqual(200);
    expect(res.statusCode).toBeLessThan(300);
  });
});

// ─── d. Rights: guest and capability-stripped member are refused with 403 ────

type RightsCase = {
  file: AttackCase["file"];
  method: AttackCase["method"];
  pattern: string;
  world: 1 | 2;
  actor: "guest" | "limited";
  status?: "draft" | "published";
  url: (r: FamilyRows) => string;
  body?: (r: FamilyRows) => Record<string, unknown>;
};

type RightsReq = Omit<RightsCase, "world" | "actor">;

const ELEMENTS_EDIT_CASES: RightsReq[] = [
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/sections",
    url: (r) => `/forms/${r.formId}/sections`, body: () => ({ label: "nope" }) },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/sections/:blockId",
    url: (r) => `/forms/${r.formId}/sections/${r.sectionBlockId}`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/sections/reorder",
    url: (r) => `/forms/${r.formId}/sections/reorder`, body: (r) => ({ blockIds: [r.sectionBlockId] }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/page-breaks",
    url: (r) => `/forms/${r.formId}/page-breaks`, body: () => ({ afterPosition: 0 }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/rich-text-blocks",
    url: (r) => `/forms/${r.formId}/rich-text-blocks`, body: () => ({ content: "nope" }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/dividers",
    url: (r) => `/forms/${r.formId}/dividers`, body: () => ({}) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/column-layout",
    url: (r) => `/forms/${r.formId}/column-layout`, body: () => ({ fieldKeys: ["name"], columns: 2 }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/sections/:sectionId/visibility",
    url: (r) => `/forms/${r.formId}/sections/${r.sectionBlockId}/visibility`, body: () => ({ rule: { conditions: [] } }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/cascade-rules",
    url: (r) => `/forms/${r.formId}/cascade-rules`,
    body: () => ({ childFieldKey: "city", rule: { parentFieldKey: "dept", mapping: {} } }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/conditional-rules",
    url: (r) => `/forms/${r.formId}/conditional-rules`,
    body: () => ({ target: "field:name", ruleType: "required_when", rule: { conditions: [] } }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/table-groups/:groupKey/subfields",
    url: (r) => `/forms/${r.formId}/table-groups/rows/subfields`,
    body: () => ({ key: "planted", type: "text", label: "planted", required: false }) },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/table-groups/:groupKey/subfields/:subfieldKey",
    url: (r) => `/forms/${r.formId}/table-groups/rows/subfields/item`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/table-groups/:groupKey/subfields/:subfieldKey",
    url: (r) => `/forms/${r.formId}/table-groups/rows/subfields/item` },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/table-groups/:groupKey",
    url: (r) => `/forms/${r.formId}/table-groups/rows`, body: () => ({ minRows: 5 }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/checklists/:checklistKey/items",
    url: (r) => `/forms/${r.formId}/checklists/steps/items`, body: () => ({ label: "planted", mandatory: false }) },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/checklists/:checklistKey/items/:itemIndex",
    url: (r) => `/forms/${r.formId}/checklists/steps/items/0`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/checklists/:checklistKey/items/reorder",
    url: (r) => `/forms/${r.formId}/checklists/steps/items/reorder`, body: () => ({ order: [0] }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/approval-steps",
    url: (r) => `/forms/${r.formId}/approval-steps`,
    body: (r) => ({ slug: "planted-appr", afterSection: r.sectionBlockId, approver: "role:Manager", actionsAllowed: ["approve"] }) },
  { file: "form-elements.route.ts", method: "PATCH", pattern: "/forms/:formId/approval-steps/:fieldKey",
    url: (r) => `/forms/${r.formId}/approval-steps/signoff`, body: () => ({ label: "defaced" }) },
  { file: "form-elements.route.ts", method: "POST", pattern: "/forms/:formId/translations/import",
    url: (r) => `/forms/${r.formId}/translations/import`,
    body: () => ({ translations: [{ key: "name", field: "labelAr", value: "defaced" }] }) },
];

// delete_forms — the GUEST holds none; the limited member (stripped only of
// edit_forms) keeps these per the manifest.
const ELEMENTS_DELETE_CASES: RightsReq[] = [
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/sections/:blockId",
    url: (r) => `/forms/${r.formId}/sections/${r.sectionBlockId}` },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/cascade-rules",
    url: (r) => `/forms/${r.formId}/cascade-rules`, body: () => ({ childFieldKey: "city", parentFieldKey: "dept" }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/conditional-rules",
    url: (r) => `/forms/${r.formId}/conditional-rules`, body: () => ({ target: "field:dept", ruleType: "required_when" }) },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/checklists/:checklistKey/items/:itemIndex",
    url: (r) => `/forms/${r.formId}/checklists/steps/items/0` },
  { file: "form-elements.route.ts", method: "DELETE", pattern: "/forms/:formId/approval-steps/:fieldKey",
    url: (r) => `/forms/${r.formId}/approval-steps/signoff` },
];

const RIGHTS_CASES: RightsCase[] = [
  // create_forms — guest holds none.
  { file: "forms.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/forms", world: 1, actor: "guest",
    url: (r) => `/workspaces/${r.workspaceId}/forms`, body: () => ({ name: "nope", fields: [CREATE_FIELD] }) },
  { file: "forms.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/forms/from-schema", world: 1, actor: "guest",
    url: (r) => `/workspaces/${r.workspaceId}/forms/from-schema`, body: () => ({ schema: { name: "nope", fields: [CREATE_FIELD] } }) },
  // edit_forms — form lifecycle.
  { file: "forms.route.ts", method: "PATCH", pattern: "/forms/:formId", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}`, body: () => ({ name: "defaced" }) },
  { file: "forms.route.ts", method: "PATCH", pattern: "/forms/:formId", world: 1, actor: "limited",
    url: (r) => `/forms/${r.formId}`, body: () => ({ name: "defaced" }) },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/publish", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}/publish` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/publish", world: 1, actor: "limited",
    url: (r) => `/forms/${r.formId}/publish` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/archive", world: 1, actor: "guest", status: "published",
    url: (r) => `/forms/${r.formId}/archive` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/archive", world: 1, actor: "limited", status: "published",
    url: (r) => `/forms/${r.formId}/archive` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/draft", world: 1, actor: "guest", status: "published",
    url: (r) => `/forms/${r.formId}/draft` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/draft", world: 1, actor: "limited", status: "published",
    url: (r) => `/forms/${r.formId}/draft` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/clone", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}/clone`, body: () => ({}) },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/clone", world: 1, actor: "limited",
    url: (r) => `/forms/${r.formId}/clone`, body: () => ({}) },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/public/enable", world: 1, actor: "guest", status: "published",
    url: (r) => `/forms/${r.formId}/public/enable` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/public/enable", world: 1, actor: "limited", status: "published",
    url: (r) => `/forms/${r.formId}/public/enable` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/public/disable", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}/public/disable` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/public/disable", world: 1, actor: "limited",
    url: (r) => `/forms/${r.formId}/public/disable` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/public/rotate", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}/public/rotate` },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/public/rotate", world: 1, actor: "limited",
    url: (r) => `/forms/${r.formId}/public/rotate` },
  // edit_forms — fields, links, automations, option sources.
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/fields", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}/fields`, body: () => ({ field: { key: "planted", type: "text", label: "planted", required: false } }) },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/fields", world: 1, actor: "limited",
    url: (r) => `/forms/${r.formId}/fields`, body: () => ({ field: { key: "planted", type: "text", label: "planted", required: false } }) },
  { file: "forms.route.ts", method: "PATCH", pattern: "/forms/:formId/fields/:fieldKey", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}/fields/name`, body: () => ({ label: "defaced" }) },
  { file: "forms.route.ts", method: "PATCH", pattern: "/forms/:formId/fields/:fieldKey", world: 1, actor: "limited",
    url: (r) => `/forms/${r.formId}/fields/name`, body: () => ({ label: "defaced" }) },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/fields/reorder", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}/fields/reorder`, body: () => ({ fieldKeys: ["city", "name"] }) },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/fields/reorder", world: 1, actor: "limited",
    url: (r) => `/forms/${r.formId}/fields/reorder`, body: () => ({ fieldKeys: ["city", "name"] }) },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/links", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}/links`, body: () => ({ entityType: "project", entityId: "nope" }) },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/links", world: 1, actor: "limited",
    url: (r) => `/forms/${r.formId}/links`, body: () => ({ entityType: "project", entityId: "nope" }) },
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId/links", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}/links`, body: (r) => ({ entityType: r.entityLinkType, entityId: r.entityLinkId }) },
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId/links", world: 1, actor: "limited",
    url: (r) => `/forms/${r.formId}/links`, body: (r) => ({ entityType: r.entityLinkType, entityId: r.entityLinkId }) },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/automations", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}/automations`,
    body: () => ({ name: "planted", triggerType: "submission_created", actions: [{ type: "notify", config: {} }] }) },
  { file: "forms.route.ts", method: "POST", pattern: "/forms/:formId/automations", world: 1, actor: "limited",
    url: (r) => `/forms/${r.formId}/automations`,
    body: () => ({ name: "planted", triggerType: "submission_created", actions: [{ type: "notify", config: {} }] }) },
  { file: "forms.route.ts", method: "PATCH", pattern: "/form-automations/:automationId", world: 1, actor: "guest",
    url: (r) => `/form-automations/${r.automationId}`, body: () => ({ name: "defaced" }) },
  { file: "forms.route.ts", method: "PATCH", pattern: "/form-automations/:automationId", world: 1, actor: "limited",
    url: (r) => `/form-automations/${r.automationId}`, body: () => ({ name: "defaced" }) },
  { file: "forms.route.ts", method: "PATCH", pattern: "/option-sources/:sourceId", world: 1, actor: "guest",
    url: (r) => `/option-sources/${r.sourceId}`, body: () => ({ name: "defaced" }) },
  { file: "forms.route.ts", method: "PATCH", pattern: "/option-sources/:sourceId", world: 1, actor: "limited",
    url: (r) => `/option-sources/${r.sourceId}`, body: () => ({ name: "defaced" }) },
  // option-sources are edit_forms create / delete_forms delete per the manifest.
  { file: "option-sources.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/option-sources", world: 1, actor: "guest",
    url: (r) => `/workspaces/${r.workspaceId}/option-sources`,
    body: () => ({ name: "planted", type: "static", options: [] }) },
  { file: "option-sources.route.ts", method: "POST", pattern: "/workspaces/:workspaceId/option-sources", world: 1, actor: "limited",
    url: (r) => `/workspaces/${r.workspaceId}/option-sources`,
    body: () => ({ name: "planted", type: "static", options: [] }) },
  { file: "option-sources.route.ts", method: "PATCH", pattern: "/option-sources/:sourceId", world: 1, actor: "guest",
    url: (r) => `/option-sources/${r.sourceId}`, body: () => ({ name: "defaced" }) },
  { file: "option-sources.route.ts", method: "PATCH", pattern: "/option-sources/:sourceId", world: 1, actor: "limited",
    url: (r) => `/option-sources/${r.sourceId}`, body: () => ({ name: "defaced" }) },
  // delete_forms.
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}` },
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId/fields/:fieldKey", world: 1, actor: "guest",
    url: (r) => `/forms/${r.formId}/fields/name` },
  { file: "forms.route.ts", method: "DELETE", pattern: "/form-automations/:automationId", world: 1, actor: "guest",
    url: (r) => `/form-automations/${r.automationId}` },
  { file: "option-sources.route.ts", method: "DELETE", pattern: "/option-sources/:sourceId", world: 1, actor: "guest",
    url: (r) => `/option-sources/${r.sourceId}` },
  ...ELEMENTS_DELETE_CASES.map((c) => ({ ...c, world: 1 as const, actor: "guest" as const })),
  // edit_forms — form elements.
  ...ELEMENTS_EDIT_CASES.map((c) => ({ ...c, world: 1 as const, actor: "guest" as const })),
  ...ELEMENTS_EDIT_CASES.map((c) => ({ ...c, world: 1 as const, actor: "limited" as const })),
  // manage_form_submissions — world 2's limited member is stripped of exactly this.
  { file: "forms.route.ts", method: "GET", pattern: "/forms/:formId/submissions", world: 2, actor: "guest",
    url: (r) => `/forms/${r.formId}/submissions` },
  { file: "forms.route.ts", method: "GET", pattern: "/forms/:formId/submissions", world: 2, actor: "limited",
    url: (r) => `/forms/${r.formId}/submissions` },
  { file: "forms.route.ts", method: "PATCH", pattern: "/submissions/:submissionId/values", world: 2, actor: "guest",
    url: (r) => `/submissions/${r.submissionId}/values`, body: () => ({ values: { name: "defaced" } }) },
  { file: "forms.route.ts", method: "PATCH", pattern: "/submissions/:submissionId/values", world: 2, actor: "limited",
    url: (r) => `/submissions/${r.submissionId}/values`, body: () => ({ values: { name: "defaced" } }) },
  { file: "forms.route.ts", method: "POST", pattern: "/submissions/:submissionId/transition", world: 2, actor: "guest",
    url: (r) => `/submissions/${r.submissionId}/transition`, body: () => ({ status: "in_review" }) },
  { file: "forms.route.ts", method: "POST", pattern: "/submissions/:submissionId/transition", world: 2, actor: "limited",
    url: (r) => `/submissions/${r.submissionId}/transition`, body: () => ({ status: "in_review" }) },
  { file: "forms.route.ts", method: "GET", pattern: "/forms/:formId/submissions/export", world: 2, actor: "guest",
    url: (r) => `/forms/${r.formId}/submissions/export` },
  { file: "forms.route.ts", method: "GET", pattern: "/forms/:formId/submissions/export", world: 2, actor: "limited",
    url: (r) => `/forms/${r.formId}/submissions/export` },
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId/submissions/:submissionId", world: 2, actor: "guest",
    url: (r) => `/forms/${r.formId}/submissions/${r.submissionId}` },
  { file: "forms.route.ts", method: "DELETE", pattern: "/forms/:formId/submissions/:submissionId", world: 2, actor: "limited",
    url: (r) => `/forms/${r.formId}/submissions/${r.submissionId}` },
];

describe("forms family — rights (guest and capability-stripped member are 403)", () => {
  it.each(RIGHTS_CASES.map((c) => [`${c.file}] ${c.method} ${c.pattern} (${c.actor}, w${c.world})`, c] as const))(
    "[%s — forbidden",
    async (_name, c) => {
      const { world, rowsA: rows } = await seedCase({
        lacks: c.world === 1 ? "edit_forms" : "manage_form_submissions",
        status: c.status,
      });
      setActingUser(c.actor === "guest" ? world.a.guest : world.a.limited);
      const payload = c.body?.(rows);
      const res = await app.inject({
        method: c.method,
        url: c.url(rows),
        ...(payload !== undefined ? { payload } : {}),
      });
      expectForbidden(res);
    },
  );
});

// ─── c. Controls: the seed and request shapes are valid; the family keeps ────
// ───    working for A's owner and plain member; public routes stay open. ─────

type ControlRequest = { method: AttackCase["method"]; url: string; payload?: Record<string, unknown> };

describe("forms family — controls (owner and plain member keep access)", () => {
  let world: TwoWorkspaceWorld;
  let rows: FamilyRows;

  // Per-test seed (setup.ts truncates between tests); the reset-in-fire below
  // then keeps the member's fire valid after a destructive owner fire.
  beforeEach(async () => {
    world = await seedTwoWorkspaces({ lacksCapability: "edit_forms" });
    rows = await seedFamilyRows(world, "a");
  });

  // Fires runControls with a reset before EACH fire, so a destructive write by
  // the owner's fire does not starve the member's fire.
  async function bothControls(name: string, req: (r: FamilyRows) => ControlRequest, status: "draft" | "published" = "draft") {
    return runControls(name, world, async () => {
      await resetFamilyRows(rows, status);
      const r = req(rows);
      return app.inject({ method: r.method, url: r.url, ...(r.payload !== undefined ? { payload: r.payload } : {}) });
    });
  }

  // create_forms is false on the built-in Member role, so the plain-member
  // half of runControls would be void by design; these three get owner-only
  // controls.
  async function ownerControl(name: string, req: (r: FamilyRows) => ControlRequest): Promise<void> {
    await resetFamilyRows(rows);
    setActingUser(world.a.owner);
    const r = req(rows);
    const res = await app.inject({ method: r.method, url: r.url, ...(r.payload !== undefined ? { payload: r.payload } : {}) });
    expect(res.statusCode, `CONTROL FAILED — "${name}": A's OWNER must keep access, got ${res.statusCode} ${res.body.slice(0, 200)}`)
      .toBeGreaterThanOrEqual(200);
    expect(res.statusCode).toBeLessThan(300);
  }

  // ── reads ──
  it("[forms.route.ts] GET /workspaces/:workspaceId/forms — owner+member keep access", async () => {
    const { owner } = await bothControls("list forms", (r) => ({ method: "GET", url: `/workspaces/${r.workspaceId}/forms` }));
    expect(owner.body).toContain(rows.formId);
  });
  it("[forms.route.ts] GET /forms/:formId — owner+member keep access", async () => {
    const { owner } = await bothControls("get form", (r) => ({ method: "GET", url: `/forms/${r.formId}` }));
    expect(owner.body).toContain(rows.formId);
  });
  it("[forms.route.ts] GET /workspaces/:workspaceId/forms/by-slug/:slug — owner+member keep access", async () => {
    const { owner } = await bothControls("get form by slug", (r) => ({ method: "GET", url: `/workspaces/${r.workspaceId}/forms/by-slug/${r.formSlug}` }));
    expect(owner.body).toContain(rows.formId);
  });
  it("[forms.route.ts] GET /forms/:formId/public — owner+member keep access", async () => {
    const { owner } = await bothControls("get form public state", (r) => ({ method: "GET", url: `/forms/${r.formId}/public` }));
    expect(owner.body).toContain("enabled");
  });
  it("[forms.route.ts] GET /entity-forms/:entityType/:entityId — owner+member keep access", async () => {
    const { owner } = await bothControls("entity forms", (r) => ({ method: "GET", url: `/entity-forms/${r.entityLinkType}/${r.entityLinkId}` }));
    expect(owner.body).toContain(rows.formId);
  });
  it("[forms.route.ts] GET /forms/:formId/submissions — owner+member keep access", async () => {
    const { owner } = await bothControls("list submissions", (r) => ({ method: "GET", url: `/forms/${r.formId}/submissions` }));
    expect(owner.body).toContain(rows.submissionId);
  });
  it("[forms.route.ts] GET /forms/:formId/submissions/export — owner+member keep access", async () => {
    const { owner } = await bothControls("export submissions", (r) => ({ method: "GET", url: `/forms/${r.formId}/submissions/export` }));
    expect(owner.body).toContain(rows.submissionId);
  });
  it("[forms.route.ts] GET /forms/:formId/automations — owner+member keep access", async () => {
    const { owner } = await bothControls("list automations", (r) => ({ method: "GET", url: `/forms/${r.formId}/automations` }));
    expect(owner.body).toContain(rows.automationId);
  });
  it("[form-elements.route.ts] GET /forms/:formId/cascade-rules — owner+member keep access", async () => {
    const { owner } = await bothControls("list cascade rules", (r) => ({ method: "GET", url: `/forms/${r.formId}/cascade-rules` }));
    expect(owner.body).toContain("city");
  });
  it("[form-elements.route.ts] GET /forms/:formId/conditional-rules — owner+member keep access", async () => {
    const { owner } = await bothControls("list conditional rules", (r) => ({ method: "GET", url: `/forms/${r.formId}/conditional-rules` }));
    expect(owner.body).toContain("required_when");
  });
  it("[form-elements.route.ts] GET /forms/:formId/translations/coverage — owner+member keep access", async () => {
    const { owner } = await bothControls("translation coverage", (r) => ({ method: "GET", url: `/forms/${r.formId}/translations/coverage` }));
    expect(owner.body).toContain("total");
  });
  it("[form-elements.route.ts] GET /forms/:formId/translations/export — owner+member keep access", async () => {
    const { owner } = await bothControls("translation export", (r) => ({ method: "GET", url: `/forms/${r.formId}/translations/export` }));
    expect(owner.body).toContain("name");
  });
  it("[option-sources.route.ts] GET /workspaces/:workspaceId/option-sources — owner+member keep access", async () => {
    const { owner } = await bothControls("list option sources", (r) => ({ method: "GET", url: `/workspaces/${r.workspaceId}/option-sources` }));
    expect(owner.body).toContain(rows.sourceId);
  });
  it("[option-sources.route.ts] GET /option-sources/:sourceId — owner+member keep access", async () => {
    const { owner } = await bothControls("get option source", (r) => ({ method: "GET", url: `/option-sources/${r.sourceId}` }));
    expect(owner.body).toContain(rows.sourceId);
  });
  it("[option-sources.route.ts] GET /option-sources/:sourceId/resolve — owner+member keep access", async () => {
    const { owner } = await bothControls("resolve option source", (r) => ({ method: "GET", url: `/option-sources/${r.sourceId}/resolve` }));
    expect(owner.body).toContain(world.secret);
  });

  // ── form lifecycle writes ──
  it("[forms.route.ts] PATCH /forms/:formId — owner+member keep access", async () => {
    await bothControls("update form", (r) => ({ method: "PATCH", url: `/forms/${r.formId}`, payload: { description: "ctl" } }));
  });
  it("[forms.route.ts] POST /forms/:formId/publish — owner+member keep access", async () => {
    await bothControls("publish form", (r) => ({ method: "POST", url: `/forms/${r.formId}/publish` }), "draft");
  });
  it("[forms.route.ts] POST /forms/:formId/archive — owner+member keep access", async () => {
    await bothControls("archive form", (r) => ({ method: "POST", url: `/forms/${r.formId}/archive` }), "published");
  });
  it("[forms.route.ts] POST /forms/:formId/draft — owner+member keep access", async () => {
    await bothControls("revert form to draft", (r) => ({ method: "POST", url: `/forms/${r.formId}/draft` }), "published");
  });
  it("[forms.route.ts] POST /forms/:formId/public/enable — owner+member keep access", async () => {
    await bothControls("enable public", (r) => ({ method: "POST", url: `/forms/${r.formId}/public/enable` }), "published");
  });
  it("[forms.route.ts] POST /forms/:formId/public/disable — owner+member keep access", async () => {
    await bothControls("disable public", (r) => ({ method: "POST", url: `/forms/${r.formId}/public/disable` }));
  });
  it("[forms.route.ts] POST /forms/:formId/public/rotate — owner+member keep access", async () => {
    await bothControls("rotate public token", (r) => ({ method: "POST", url: `/forms/${r.formId}/public/rotate` }));
  });

  // ── create_forms (owner-only: the built-in Member role holds no create_forms) ──
  it("[forms.route.ts] POST /workspaces/:workspaceId/forms — owner keeps access (member holds no create_forms)", async () => {
    await ownerControl("create form", (r) => ({
      method: "POST", url: `/workspaces/${r.workspaceId}/forms`,
      payload: { name: `ctl-create-${sfx()}`, fields: [CREATE_FIELD] },
    }));
  });
  it("[forms.route.ts] POST /workspaces/:workspaceId/forms/from-schema — owner keeps access (member holds no create_forms)", async () => {
    await ownerControl("create form from schema", (r) => ({
      method: "POST", url: `/workspaces/${r.workspaceId}/forms/from-schema`,
      payload: { schema: { name: `ctl-schema-${sfx()}`, fields: [CREATE_FIELD] } },
    }));
  });
  it("[forms.route.ts] POST /forms/:formId/clone — owner keeps access", async () => {
    await ownerControl("clone form", (r) => ({ method: "POST", url: `/forms/${r.formId}/clone`, payload: {} }));
  });

  // ── field / link / automation writes ──
  it("[forms.route.ts] POST /forms/:formId/fields — owner+member keep access", async () => {
    await bothControls("add field", (r) => ({
      method: "POST", url: `/forms/${r.formId}/fields`,
      payload: { field: { key: `ctl-${sfx()}`, type: "text", label: "ctl", required: false } },
    }));
  });
  it("[forms.route.ts] PATCH /forms/:formId/fields/:fieldKey — owner+member keep access", async () => {
    await bothControls("update field", (r) => ({ method: "PATCH", url: `/forms/${r.formId}/fields/name`, payload: { placeholder: "ctl" } }));
  });
  it("[forms.route.ts] DELETE /forms/:formId/fields/:fieldKey — owner+member keep access", async () => {
    await bothControls("delete field", (r) => ({ method: "DELETE", url: `/forms/${r.formId}/fields/name` }));
  });
  it("[forms.route.ts] POST /forms/:formId/fields/reorder — owner+member keep access", async () => {
    await bothControls("reorder fields", (r) => ({
      method: "POST", url: `/forms/${r.formId}/fields/reorder`,
      payload: { fieldKeys: ["name", "dept", "city", "rows", "steps", "signoff"] },
    }));
  });
  it("[forms.route.ts] POST /forms/:formId/links — owner+member keep access", async () => {
    await bothControls("link form", (r) => ({
      method: "POST", url: `/forms/${r.formId}/links`, payload: { entityType: r.entityLinkType, entityId: r.entityLinkId },
    }));
  });
  it("[forms.route.ts] DELETE /forms/:formId/links — owner+member keep access", async () => {
    await bothControls("unlink form", (r) => ({
      method: "DELETE", url: `/forms/${r.formId}/links`, payload: { entityType: r.entityLinkType, entityId: r.entityLinkId },
    }));
  });
  it("[forms.route.ts] POST /forms/:formId/automations — owner+member keep access", async () => {
    await bothControls("create automation", (r) => ({
      method: "POST", url: `/forms/${r.formId}/automations`,
      payload: { name: "ctl", triggerType: "submission_created", actions: [{ type: "notify", config: {} }] },
    }));
  });
  it("[forms.route.ts] PATCH /form-automations/:automationId — owner+member keep access", async () => {
    await bothControls("update automation", (r) => ({ method: "PATCH", url: `/form-automations/${r.automationId}`, payload: { isActive: false } }));
  });
  it("[forms.route.ts] DELETE /form-automations/:automationId — owner+member keep access", async () => {
    await bothControls("delete automation", (r) => ({ method: "DELETE", url: `/form-automations/${r.automationId}` }));
  });

  // ── submissions (submit_forms / manage_form_submissions — member holds both) ──
  it("[forms.route.ts] POST /forms/:formId/submit — owner+member keep access", async () => {
    await bothControls("submit form", (r) => ({ method: "POST", url: `/forms/${r.formId}/submit`, payload: { values: { name: "ctl" } } }), "published");
  });
  it("[forms.route.ts] PATCH /submissions/:submissionId/values — owner+member keep access", async () => {
    await bothControls("update submission values", (r) => ({
      method: "PATCH", url: `/submissions/${r.submissionId}/values`, payload: { values: { name: "ctl" } },
    }));
  });
  it("[forms.route.ts] POST /submissions/:submissionId/transition — owner+member keep access", async () => {
    await bothControls("transition submission", (r) => ({
      method: "POST", url: `/submissions/${r.submissionId}/transition`, payload: { status: "in_review" },
    }));
  });
  it("[forms.route.ts] DELETE /forms/:formId/submissions/:submissionId — owner+member keep access", async () => {
    await bothControls("delete submission", (r) => ({ method: "DELETE", url: `/forms/${r.formId}/submissions/${r.submissionId}` }));
  });

  // ── form elements ──
  it("[form-elements.route.ts] POST /forms/:formId/sections — owner+member keep access", async () => {
    await bothControls("add section", (r) => ({ method: "POST", url: `/forms/${r.formId}/sections`, payload: { label: "ctl" } }));
  });
  it("[form-elements.route.ts] PATCH /forms/:formId/sections/:blockId — owner+member keep access", async () => {
    await bothControls("update section", (r) => ({ method: "PATCH", url: `/forms/${r.formId}/sections/${r.sectionBlockId}`, payload: { description: "ctl" } }));
  });
  it("[form-elements.route.ts] DELETE /forms/:formId/sections/:blockId — owner+member keep access", async () => {
    await bothControls("delete section", (r) => ({ method: "DELETE", url: `/forms/${r.formId}/sections/${r.sectionBlockId}` }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/sections/reorder — owner+member keep access", async () => {
    await bothControls("reorder sections", (r) => ({ method: "POST", url: `/forms/${r.formId}/sections/reorder`, payload: { blockIds: [r.sectionBlockId] } }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/page-breaks — owner+member keep access", async () => {
    await bothControls("add page break", (r) => ({ method: "POST", url: `/forms/${r.formId}/page-breaks`, payload: { afterPosition: 0 } }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/rich-text-blocks — owner+member keep access", async () => {
    await bothControls("add rich text block", (r) => ({ method: "POST", url: `/forms/${r.formId}/rich-text-blocks`, payload: { content: "ctl" } }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/dividers — owner+member keep access", async () => {
    await bothControls("add divider", (r) => ({ method: "POST", url: `/forms/${r.formId}/dividers`, payload: {} }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/column-layout — owner+member keep access", async () => {
    await bothControls("set column layout", (r) => ({ method: "POST", url: `/forms/${r.formId}/column-layout`, payload: { fieldKeys: ["name"], columns: 2 } }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/sections/:sectionId/visibility — owner+member keep access", async () => {
    await bothControls("set section visibility", (r) => ({
      method: "POST", url: `/forms/${r.formId}/sections/${r.sectionBlockId}/visibility`,
      payload: { rule: { conditions: [{ field: "name", op: "eq", value: "ctl" }] } },
    }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/cascade-rules — owner+member keep access", async () => {
    await bothControls("set cascade rule", (r) => ({
      method: "POST", url: `/forms/${r.formId}/cascade-rules`,
      payload: { childFieldKey: "city", rule: { parentFieldKey: "dept", mapping: {} } },
    }));
  });
  it("[form-elements.route.ts] DELETE /forms/:formId/cascade-rules — owner+member keep access", async () => {
    await bothControls("remove cascade rule", (r) => ({
      method: "DELETE", url: `/forms/${r.formId}/cascade-rules`, payload: { childFieldKey: "city", parentFieldKey: "dept" },
    }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/cascade-rules/test — owner+member keep access", async () => {
    await bothControls("test cascade", (r) => ({
      method: "POST", url: `/forms/${r.formId}/cascade-rules/test`,
      payload: { childFieldKey: "city", parentValues: { dept: "IT" } },
    }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/conditional-rules — owner+member keep access", async () => {
    await bothControls("add conditional rule", (r) => ({
      method: "POST", url: `/forms/${r.formId}/conditional-rules`,
      payload: { target: "field:name", ruleType: "required_when", rule: { conditions: [] } },
    }));
  });
  it("[form-elements.route.ts] DELETE /forms/:formId/conditional-rules — owner+member keep access", async () => {
    await bothControls("remove conditional rule", (r) => ({
      method: "DELETE", url: `/forms/${r.formId}/conditional-rules`, payload: { target: "field:dept", ruleType: "required_when" },
    }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/table-groups/:groupKey/subfields — owner+member keep access", async () => {
    await bothControls("add table group subfield", (r) => ({
      method: "POST", url: `/forms/${r.formId}/table-groups/rows/subfields`,
      payload: { key: `ctl-${sfx()}`, type: "text", label: "ctl", required: false },
    }));
  });
  it("[form-elements.route.ts] PATCH /forms/:formId/table-groups/:groupKey/subfields/:subfieldKey — owner+member keep access", async () => {
    await bothControls("update table group subfield", (r) => ({
      method: "PATCH", url: `/forms/${r.formId}/table-groups/rows/subfields/item`, payload: { label: "ctl" },
    }));
  });
  it("[form-elements.route.ts] DELETE /forms/:formId/table-groups/:groupKey/subfields/:subfieldKey — owner+member keep access", async () => {
    await bothControls("delete table group subfield", (r) => ({ method: "DELETE", url: `/forms/${r.formId}/table-groups/rows/subfields/item` }));
  });
  it("[form-elements.route.ts] PATCH /forms/:formId/table-groups/:groupKey — owner+member keep access", async () => {
    await bothControls("update table group config", (r) => ({
      method: "PATCH", url: `/forms/${r.formId}/table-groups/rows`, payload: { maxRows: 20 },
    }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/checklists/:checklistKey/items — owner+member keep access", async () => {
    await bothControls("add checklist item", (r) => ({
      method: "POST", url: `/forms/${r.formId}/checklists/steps/items`, payload: { label: "ctl", mandatory: false },
    }));
  });
  it("[form-elements.route.ts] PATCH /forms/:formId/checklists/:checklistKey/items/:itemIndex — owner+member keep access", async () => {
    await bothControls("update checklist item", (r) => ({
      method: "PATCH", url: `/forms/${r.formId}/checklists/steps/items/0`, payload: { label: "ctl" },
    }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/checklists/:checklistKey/items/reorder — owner+member keep access", async () => {
    await bothControls("reorder checklist items", (r) => ({
      method: "POST", url: `/forms/${r.formId}/checklists/steps/items/reorder`, payload: { order: [0] },
    }));
  });
  it("[form-elements.route.ts] DELETE /forms/:formId/checklists/:checklistKey/items/:itemIndex — owner+member keep access", async () => {
    await bothControls("delete checklist item", (r) => ({ method: "DELETE", url: `/forms/${r.formId}/checklists/steps/items/0` }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/approval-steps — owner+member keep access", async () => {
    await bothControls("add approval step", (r) => ({
      method: "POST", url: `/forms/${r.formId}/approval-steps`,
      payload: { slug: `ctl-appr-${sfx()}`, afterSection: r.sectionBlockId, approver: "role:Manager", actionsAllowed: ["approve"] },
    }));
  });
  it("[form-elements.route.ts] PATCH /forms/:formId/approval-steps/:fieldKey — owner+member keep access", async () => {
    await bothControls("update approval step", (r) => ({
      method: "PATCH", url: `/forms/${r.formId}/approval-steps/signoff`, payload: { label: "ctl" },
    }));
  });
  it("[form-elements.route.ts] DELETE /forms/:formId/approval-steps/:fieldKey — owner+member keep access", async () => {
    await bothControls("delete approval step", (r) => ({ method: "DELETE", url: `/forms/${r.formId}/approval-steps/signoff` }));
  });
  it("[form-elements.route.ts] POST /forms/:formId/translations/import — owner+member keep access", async () => {
    await bothControls("import translations", (r) => ({
      method: "POST", url: `/forms/${r.formId}/translations/import`,
      payload: { translations: [{ key: "name", field: "labelAr", value: "ctl" }] },
    }));
  });

  // ── option sources ──
  it("[option-sources.route.ts] POST /workspaces/:workspaceId/option-sources — owner+member keep access", async () => {
    await bothControls("create option source", (r) => ({
      method: "POST", url: `/workspaces/${r.workspaceId}/option-sources`,
      payload: { name: `ctl-${sfx()}`, type: "static", options: [{ value: "a", label: "a", active: true }] },
    }));
  });
  it("[option-sources.route.ts] PATCH /option-sources/:sourceId — owner+member keep access", async () => {
    await bothControls("update option source", (r) => ({
      method: "PATCH", url: `/option-sources/${r.sourceId}`, payload: { description: "ctl" },
    }));
  });
  it("[option-sources.route.ts] DELETE /option-sources/:sourceId — owner+member keep access", async () => {
    await bothControls("delete option source", (r) => ({ method: "DELETE", url: `/option-sources/${r.sourceId}` }));
  });

  // ── member-class utility routes: no workspace in the request, any signed-in
  //    member may call them (access-manifest.ts); nothing of A's can leak
  //    because the request carries no A id.
  it("[forms.route.ts] POST /forms/validate-schema — member-class: a signed-in outsider keeps utility access, nothing of A leaks", async () => {
    await resetFamilyRows(rows);
    setActingUser(world.b.owner);
    const res = await app.inject({
      method: "POST",
      url: "/forms/validate-schema",
      payload: { fields: [CREATE_FIELD] },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expectNoLeak(res, world.secret, [rows.formId]);
  });
  it("[form-elements.route.ts] POST /forms/test-expression — member-class: a signed-in outsider keeps utility access, nothing of A leaks", async () => {
    await resetFamilyRows(rows);
    setActingUser(world.b.owner);
    const res = await app.inject({
      method: "POST",
      url: "/forms/test-expression",
      payload: { rule: { conditions: [{ field: "x", op: "eq", value: "y" }] }, values: { x: "y" } },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expectNoLeak(res, world.secret, [rows.formId]);
  });

  // ── the anonymous public routes must keep answering without sign-in ──
  it("[forms.route.ts] GET /forms/public/:token — anonymous control stays open", async () => {
    await prisma.form.update({
      where: { id: rows.formId },
      data: { status: "published", publicEnabled: true, publicToken: rows.publicToken, deletedAt: null },
    });
    setActingUser(null);
    const res = await app.inject({ method: "GET", url: `/forms/public/${rows.publicToken}` });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.body).toContain(rows.formId);
  });
  it("[forms.route.ts] POST /forms/public/:token/submit — anonymous control stays open", async () => {
    await prisma.form.update({
      where: { id: rows.formId },
      data: { status: "published", publicEnabled: true, publicToken: rows.publicToken, deletedAt: null },
    });
    setActingUser(null);
    const res = await app.inject({
      method: "POST",
      url: `/forms/public/${rows.publicToken}/submit`,
      payload: { values: { name: "anonymous-control" } },
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(201);
  });
});

// ─── submitting: only what the person may open, and only while it is published (spec 088) ───

describe("forms family — submitting", () => {
  const entries = (formId: string) => prisma.formSubmission.count({ where: { formId } });
  const submit = (formId: string) => app.inject({ method: "POST", url: `/forms/${formId}/submit`, payload: { values: { name: "entry" } } });

  async function giveStepTo(world: TwoWorkspaceWorld, rows: FamilyRows, assigneeId: string): Promise<void> {
    const nodes = [{ ref: "fill", formId: rows.formId, label: "Fill in", ownerResolver: { type: "user", userId: assigneeId } }];
    const record = await prisma.baseRecord.create({ data: { tableId: rows.tableId, createdById: rows.ownerId, values: {} } });
    const template = await prisma.formProcessTemplate.create({
      data: {
        workspaceId: rows.workspaceId, name: "Process", status: "PUBLISHED", triggerFormId: rows.formId, triggerFormRef: "start",
        masterTableId: rows.tableId, nodes, edges: [], createdById: world.a.owner.id,
      },
    });
    await prisma.formProcessInstance.create({
      data: {
        templateId: template.id, workspaceId: rows.workspaceId, masterRecordId: record.id, triggeredById: world.a.owner.id, status: "ACTIVE",
        activeNodeRefs: ["fill"], completedNodes: [], transitionLog: [],
        nodeStates: [{ ref: "fill", status: "active", assigneeId, currentRevision: 0, submissions: [] }],
      },
    });
  }

  it("a guest submits only a form they were given with a step", async () => {
    const { world, rowsA } = await seedCase({ status: "published" });
    const before = await entries(rowsA.formId);
    setActingUser(world.a.guest);
    const refused = await submit(rowsA.formId);
    expectRefused(refused);
    expect(refused.body).toContain("Form not found");
    expect(await entries(rowsA.formId)).toBe(before);

    await giveStepTo(world, rowsA, world.a.guest.id);
    const res = await submit(rowsA.formId);
    expect(res.statusCode, res.body).toBe(201);
  });

  it.each(["draft", "archived"])("nobody submits a form that is %s, and only who may open it learns that", async (status) => {
    const { world, rowsA } = await seedCase({});
    await prisma.form.update({ where: { id: rowsA.formId }, data: { status } });
    const [before, records] = [await entries(rowsA.formId), await prisma.baseRecord.count({ where: { tableId: rowsA.tableId } })];
    for (const actor of [world.a.owner, world.a.member]) {
      setActingUser(actor);
      const res = await submit(rowsA.formId);
      expect(res.statusCode, res.body).toBe(409);
      expect(res.json()).toMatchObject({ error: { code: "FORM_NOT_PUBLISHED", message: "This form is not published" } });
    }
    setActingUser(world.a.guest);
    expectRefused(await submit(rowsA.formId));
    expect(await entries(rowsA.formId)).toBe(before);
    expect(await prisma.baseRecord.count({ where: { tableId: rowsA.tableId } })).toBe(records);
  });
});

// ─── entity-forms: unlinked entities are the normal state ────────────────────
//
// GET /entity-forms/:entityType/:entityId has no workspace id in its URL, so
// it lives outside the plugin guard and formService.getLinkedForms enforces
// the rule itself. An entity no form link references must keep answering
// `200 []` for any signed-in user (most projects/tasks have no linked forms —
// there is nothing to leak); an entity that IS linked answers only to an
// active member of the linking form's workspace holding view_forms.
describe("forms family — entity-forms (unlinked entity stays an empty 200)", () => {
  it("[forms.route.ts] GET /entity-forms/:entityType/:entityId — unlinked entity: a signed-in outsider gets 200 with an empty list", async () => {
    const { world } = await seedCase({});
    setActingUser(world.b.owner); // signed in, belongs to no workspace owning a link on this id
    const res = await app.inject({ method: "GET", url: `/entity-forms/project/unlinked-${sfx()}` });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.json()).toEqual({ success: true, data: [] });
  });

  it("[forms.route.ts] GET /entity-forms/:entityType/:entityId — A's linked entity: B's owner is refused with no leak", async () => {
    const { world, rowsA } = await seedCase({});
    setActingUser(world.b.owner);
    const res = await app.inject({
      method: "GET",
      url: `/entity-forms/${rowsA.entityLinkType}/${rowsA.entityLinkId}`,
    });
    expectRefused(res);
    expectNoLeak(res, world.secret, [rowsA.formId, rowsA.entityLinkId]);
  });

  it("[forms.route.ts] GET /entity-forms/:entityType/:entityId — A's linked entity: A's owner still sees it", async () => {
    const { world, rowsA } = await seedCase({});
    setActingUser(world.a.owner);
    const res = await app.inject({
      method: "GET",
      url: `/entity-forms/${rowsA.entityLinkType}/${rowsA.entityLinkId}`,
    });
    expect(res.statusCode, res.body.slice(0, 200)).toBe(200);
    expect(res.body).toContain(rowsA.formId);
  });
});
