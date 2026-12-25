// 073 — list/export tolerate anonymous (submitterId null) submissions.
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { listSubmissions, exportSubmissionsCsv } from "../form.service.js";

const EMPTY = {} as Prisma.InputJsonValue;
const rnd = () => Math.random().toString(36).slice(2, 10);

async function seedFormWithAnonymousSubmission() {
  const user = await prisma.user.create({
    data: { clerkId: `c_${rnd()}`, email: `t${rnd()}@local`, name: "Owner", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${rnd()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${rnd()}`, companyId: company.id, updatedAt: new Date() },
  });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "backing", createdById: user.id, updatedAt: new Date() },
  });
  const titleField = await prisma.baseField.create({
    data: { tableId: table.id, name: "Title", type: "text", config: EMPTY, position: 0, isPrimary: true },
  });
  const form = await prisma.form.create({
    data: {
      workspaceId: ws.id,
      slug: `form-${rnd()}`,
      name: "Anon Form",
      status: "published",
      tableId: table.id,
      fields: [{ key: "title", type: "text", label: "Title", required: true }] as Prisma.InputJsonValue,
      fieldMappings: [{ formFieldKey: "title", targetFieldId: titleField.id }] as Prisma.InputJsonValue,
      settings: EMPTY,
      createdById: user.id,
      updatedAt: new Date(),
    },
  });
  const record = await prisma.baseRecord.create({
    data: {
      tableId: table.id,
      values: { [titleField.id]: "public answer" } as Prisma.InputJsonValue,
      createdById: user.id,
      sourceType: "public_form",
      sourceEntityId: form.id,
      updatedAt: new Date(),
    },
  });
  const submission = await prisma.formSubmission.create({
    data: {
      formId: form.id,
      submitterId: null,
      values: { title: "public answer" } as Prisma.InputJsonValue,
      targetType: "base_table",
      targetId: table.id,
      resultRecordId: record.id,
      status: "pending",
      sourceType: "public_form",
    },
  });
  return { formId: form.id, submissionId: submission.id, userId: user.id };
}

describe("073 anonymous submissions — list and export", () => {
  beforeEach(async () => {
    await resetDb();
  });

  it("listSubmissions surfaces anonymous rows without throwing", async () => {
    const { formId, submissionId, userId } = await seedFormWithAnonymousSubmission();
    const r = await listSubmissions(prisma, formId, userId);
    if ("error" in r) throw new Error(r.message);

    const item = r.data.items.find((i) => (i as { id: string }).id === submissionId);
    expect(item).toBeTruthy();
    expect((item as { submitterId: string | null }).submitterId).toBeNull();
    expect((item as { submitterName: string | null }).submitterName).toBeNull();
    expect((item as { isAnonymous: boolean }).isAnonymous).toBe(true);
  });

  it("exportSubmissionsCsv formats attachment values as file names", async () => {
    const { formId, submissionId, userId } = await seedFormWithAnonymousSubmission();
    await prisma.formSubmission.update({
      where: { id: submissionId },
      data: {
        values: {
          title: "Doc",
          file: { fileName: "scan.pdf", storageUrl: "https://api.example/scan.pdf" },
        } as import("@prisma/client").Prisma.InputJsonValue,
      },
    });
    const form = await prisma.form.findUnique({ where: { id: formId } });
    await prisma.form.update({
      where: { id: formId },
      data: {
        fields: [
          { key: "title", type: "text", label: "Title", required: true },
          { key: "file", type: "attachment", label: "File", required: false },
        ] as import("@prisma/client").Prisma.InputJsonValue,
      },
    });
    void form;
    const r = await exportSubmissionsCsv(prisma, formId, userId);
    if ("error" in r) throw new Error(r.message);
    expect(r.data.csv).toContain("scan.pdf");
    expect(r.data.csv).not.toContain("[object Object]");
  });

  it("exportSubmissionsCsv labels anonymous submitter as Anonymous", async () => {
    const { formId, userId } = await seedFormWithAnonymousSubmission();
    const r = await exportSubmissionsCsv(prisma, formId, userId);
    if ("error" in r) throw new Error(r.message);

    expect(r.data.count).toBe(1);
    const lines = r.data.csv.split("\n");
    expect(lines[0]).toContain("Submitter");
    expect(lines[1]).toContain("Anonymous");
  });
});
