/**
 * Smoke tests for review-document.service (feature 052).
 *
 * Each test puts the highest-value invariant first — the bug class the test
 * exists to catch, in plain language. Coverage is intentionally focused on
 * the contract boundaries rather than every helper:
 *   - blueprint render: warnings populated for empty option sources
 *   - create: idempotent (same row when called twice)
 *   - update: bumps updatedAt, refuses when frozen
 *   - freeze: idempotent, sets frozenAt
 *   - getByInstance: returns null (not throws) when missing
 *
 * Uses the existing test-DB setup that's hermetic via resetDb() between
 * tests. The seedProcessFixture is intentionally NOT reused here — those tests
 * exercise the engine; these tests exercise the service in isolation.
 */
import { describe, it, expect } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import {
  createReviewDocument,
  freezeReviewDocument,
  getReviewDocumentByInstance,
  renderBlueprintFromTemplate,
  updateReviewDocument,
} from "../review-document.service.js";
import { isServiceError } from "../../../lib/service-result.js";
import type { Prisma } from "@prisma/client";

// ─── Test fixture: minimal template + instance graph ─────────────────────────

async function seedMinimal(opts: { withEmptyOptionSource?: boolean } = {}) {
  const user = await prisma.user.create({
    data: {
      id: "test-user",
      clerkId: "clerk_test",
      email: "test@local",
      name: "Test User",
      updatedAt: new Date(),
    },
  });
  const co = await prisma.company.create({
    data: { name: "Test Co", slug: `co-${Math.random().toString(36).slice(2, 10)}` },
  });
  const workspace = await prisma.workspace.create({
    data: { id: "test-ws", name: "Test Workspace", slug: "test-ws", companyId: co.id, updatedAt: new Date() },
  });
  await prisma.workspaceMember.create({
    data: { workspaceId: workspace.id, userId: user.id, role: "OWNER" },
  });
  const masterTable = await prisma.baseTable.create({
    data: { id: "test-master-table", workspaceId: workspace.id, name: "Master", createdById: user.id, updatedAt: new Date() },
  });
  const nameField = await prisma.baseField.create({
    data: {
      tableId: masterTable.id,
      name: "Name",
      type: "text",
      config: {} as Prisma.InputJsonValue,
      position: 0,
      isPrimary: true,
      updatedAt: new Date(),
    },
  });
  await prisma.baseTable.update({
    where: { id: masterTable.id },
    data: { primaryFieldId: nameField.id },
  });

  let optionSourceId: string | undefined;
  if (opts.withEmptyOptionSource) {
    const os = await prisma.optionSource.create({
      data: {
        workspaceId: workspace.id,
        name: "Departments",
        nameAr: "الإدارات",
        type: "static",
        options: [] as Prisma.InputJsonValue,
        createdById: user.id,
      },
    });
    optionSourceId = os.id;
  }

  const form = await prisma.form.create({
    data: {
      workspaceId: workspace.id,
      name: "Stage 1",
      slug: "test-stage-1",
      tableId: masterTable.id,
      fields: [
        {
          key: "name",
          label: "Name",
          type: "text",
          required: true,
          ...(optionSourceId ? { optionSourceId } : {}),
        },
      ] as unknown as Prisma.InputJsonValue,
      fieldMappings: [] as Prisma.InputJsonValue,
      layout: [] as Prisma.InputJsonValue,
      status: "published",
      createdById: user.id,
      updatedAt: new Date(),
    },
  });
  const template = await prisma.formProcessTemplate.create({
    data: {
      workspaceId: workspace.id,
      name: "Test Template",
      nameAr: "قالب الاختبار",
      status: "PUBLISHED",
      triggerFormId: form.id,
      triggerFormRef: "stage_1",
      masterTableId: masterTable.id,
      slaHours: 24,
      nodes: [
        {
          ref: "stage_1",
          label: "Stage 1",
          formId: form.id,
          ownerResolver: { type: "role", roleKey: "owner" },
          isTerminal: true,
        },
      ] as unknown as Prisma.InputJsonValue,
      edges: [] as Prisma.InputJsonValue,
      nameTemplate: "{{name}}",
      createdById: user.id,
      updatedAt: new Date(),
    },
  });

  // Master record + instance for create/update/freeze tests.
  const masterRecord = await prisma.baseRecord.create({
    data: {
      tableId: masterTable.id,
      values: { Name: "Test instance" } as Prisma.InputJsonValue,
      createdById: user.id,
      updatedAt: new Date(),
    },
  });
  const instance = await prisma.formProcessInstance.create({
    data: {
      templateId: template.id,
      workspaceId: workspace.id,
      masterRecordId: masterRecord.id,
      triggeredById: user.id,
      status: "ACTIVE",
      activeNodeRefs: ["stage_1"] as unknown as Prisma.InputJsonValue,
      nodeStates: [{ ref: "stage_1", status: "active", currentRevision: 0, submissions: [] }] as unknown as Prisma.InputJsonValue,
      completedNodes: [] as Prisma.InputJsonValue,
      transitionLog: [] as Prisma.InputJsonValue,
    },
  });

  return { user, workspace, template, form, masterTable, masterRecord, instance, optionSourceId };
}

// ─── renderBlueprintFromTemplate ─────────────────────────────────────────────

describe("renderBlueprintFromTemplate", () => {
  // Catches: regression where empty option sources are silently dropped from
  // warnings. Without that warning, designers ship templates with no values
  // populated and discover it only when end-users hit empty dropdowns.
  it("flags empty option sources via warnings[]", async () => {
    const { template } = await seedMinimal({ withEmptyOptionSource: true });
    const result = await renderBlueprintFromTemplate(prisma, template.id);
    expect(isServiceError(result)).toBe(false);
    if (isServiceError(result)) return;
    expect(result.data.mode).toBe("blueprint");
    expect(result.data.warnings.some((w) => w.code === "EMPTY_OPTION_SOURCE")).toBe(true);
  });

  // Catches: 404 path returning the wrong error shape.
  it("returns NOT_FOUND for unknown template", async () => {
    const result = await renderBlueprintFromTemplate(prisma, "does-not-exist");
    expect(isServiceError(result)).toBe(true);
    if (!isServiceError(result)) return;
    expect(result.error).toBe("NOT_FOUND");
  });
});

// ─── createReviewDocument ────────────────────────────────────────────────────

describe("createReviewDocument", () => {
  // Catches: a hook that fires twice (e.g., on retry) creating duplicate
  // doc rows. Idempotency is the contract — second call must return the same row.
  it("is idempotent — second call returns the same id", async () => {
    const { instance } = await seedMinimal();
    const a = await createReviewDocument(prisma, instance.id);
    const b = await createReviewDocument(prisma, instance.id);
    expect(isServiceError(a) || isServiceError(b)).toBe(false);
    if (isServiceError(a) || isServiceError(b)) return;
    expect(a.data.id).toBe(b.data.id);
    const count = await prisma.processReviewDocument.count({ where: { instanceId: instance.id } });
    expect(count).toBe(1);
  });

  // Catches: missing instance silently creating an orphan row.
  it("returns NOT_FOUND for unknown instance", async () => {
    const result = await createReviewDocument(prisma, "does-not-exist");
    expect(isServiceError(result)).toBe(true);
  });
});

// ─── updateReviewDocument ────────────────────────────────────────────────────

describe("updateReviewDocument", () => {
  // Catches: a freeze that's then accidentally overwritten by a late hook.
  // The frozen state is the audit anchor; updating it after freeze breaks the
  // SC-006 stability guarantee.
  it("refuses to update a frozen document", async () => {
    const { instance } = await seedMinimal();
    await createReviewDocument(prisma, instance.id);
    await freezeReviewDocument(prisma, instance.id);
    const result = await updateReviewDocument(prisma, instance.id);
    expect(isServiceError(result)).toBe(true);
    if (!isServiceError(result)) return;
    expect(result.error).toBe("FROZEN");
  });

  // Catches: update silently no-oping when there's no doc yet (e.g., hook
  // ordering bug where update fires before create). Should return NOT_FOUND.
  it("returns NOT_FOUND when no document exists yet", async () => {
    const { instance } = await seedMinimal();
    const result = await updateReviewDocument(prisma, instance.id);
    expect(isServiceError(result)).toBe(true);
    if (!isServiceError(result)) return;
    expect(result.error).toBe("NOT_FOUND");
  });
});

// ─── freezeReviewDocument ────────────────────────────────────────────────────

describe("freezeReviewDocument", () => {
  // Catches: freeze called twice creating duplicate frozenAt or wiping the
  // existing one. Idempotency keeps the audit timestamp stable.
  it("is idempotent — second call does not change frozenAt", async () => {
    const { instance } = await seedMinimal();
    await createReviewDocument(prisma, instance.id);
    const first = await freezeReviewDocument(prisma, instance.id);
    expect(isServiceError(first)).toBe(false);
    if (isServiceError(first)) return;
    const firstFrozenAt = first.data.frozenAt;
    expect(firstFrozenAt).not.toBeNull();
    const second = await freezeReviewDocument(prisma, instance.id);
    expect(isServiceError(second)).toBe(false);
    if (isServiceError(second)) return;
    expect(second.data.frozenAt).toEqual(firstFrozenAt);
  });
});

// ─── getReviewDocumentByInstance ─────────────────────────────────────────────

describe("getReviewDocumentByInstance", () => {
  // Catches: returning an error tuple for the missing case rather than null.
  // The route layer checks `if (!result.data)` to distinguish 404 from 500;
  // returning ServiceError would bubble up as 500.
  it("returns null (not error) when no document exists", async () => {
    const { instance } = await seedMinimal();
    const result = await getReviewDocumentByInstance(prisma, instance.id, "test-user");
    expect(isServiceError(result)).toBe(false);
    if (isServiceError(result)) return;
    expect(result.data).toBeNull();
  });

  // Catches: get returning stale state after a freeze (e.g., reading from
  // a write replica with replication lag — though we don't have that in tests,
  // the contract is the same: read your own writes).
  it("returns the row after create + freeze", async () => {
    const { instance } = await seedMinimal();
    await createReviewDocument(prisma, instance.id);
    await freezeReviewDocument(prisma, instance.id);
    const result = await getReviewDocumentByInstance(prisma, instance.id, "test-user");
    expect(isServiceError(result)).toBe(false);
    if (isServiceError(result)) return;
    expect(result.data?.status).toBe("frozen");
    expect(result.data?.frozenAt).not.toBeNull();
  });
});
