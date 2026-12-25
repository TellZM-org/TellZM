import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import { createNotification } from "../notification.service.js";

export async function submitForm(
  prisma: PrismaClient,
  pageId: string,
  blockId: string,
  userId: string,
  values: Record<string, unknown>,
): Promise<ServiceResult<{ submissionId: string; resultRecordId?: string; resultPageId?: string }>> {
  const block = await prisma.pageBlock.findFirst({
    where: { id: blockId, pageId },
    include: { page: { select: { workspaceId: true } } },
  });
  if (!block) return { error: "NOT_FOUND", message: "Form block not found" };

  const props = block.props as Record<string, unknown>;
  if (block.type !== "form") return { error: "BAD_REQUEST", message: "Block is not a form" };

  const fields = (props.fields ?? []) as { key: string; type: string; required: boolean }[];
  for (const field of fields) {
    if (field.required && (values[field.key] === undefined || values[field.key] === "")) {
      return { error: "VALIDATION", message: `Field '${field.key}' is required` };
    }
  }

  const targetType = props.targetType as string;
  const targetId = props.targetId as string;
  const mappings = (props.fieldMappings ?? []) as { formFieldKey: string; targetFieldId: string }[];

  let resultRecordId: string | undefined;
  let resultPageId: string | undefined;

  if (targetType === "base_table") {
    // The record lands in whatever table targetId names (spec 078): the table
    // must exist, not be soft-deleted, and belong to the page's own workspace.
    // Otherwise the WHOLE submit is refused before anything is written — no
    // record, no FormSubmission row — answered like a missing resource.
    const table = await prisma.baseTable.findFirst({
      where: { id: targetId, deletedAt: null },
      select: { workspaceId: true },
    });
    if (!table || table.workspaceId !== block.page.workspaceId) {
      return { error: "NOT_FOUND", message: "Not found" };
    }
    const mappedValues: Record<string, unknown> = {};
    for (const m of mappings) {
      mappedValues[m.targetFieldId] = values[m.formFieldKey];
    }
    const record = await prisma.baseRecord.create({
      data: {
        tableId: targetId,
        values: mappedValues as object,
        createdById: userId,
      },
    });
    resultRecordId = record.id;
  }

  const submission = await prisma.formSubmission.create({
    data: {
      pageId,
      blockId,
      submitterId: userId,
      values: values as object,
      targetType,
      targetId,
      resultRecordId: resultRecordId ?? null,
      resultPageId: resultPageId ?? null,
    },
  });

  if (props.notifyOwner) {
    const page = await prisma.page.findUnique({ where: { id: pageId }, select: { ownerId: true, title: true } });
    if (page) {
      await createNotification(prisma, {
        userIds: [page.ownerId],
        type: "form_submission",
        title: `New form submission on "${page.title}"`,
        body: `Submitted by a user`,
        data: { blockId, submissionId: submission.id },
        about: { pageId },
      });
    }
  }

  return { data: { submissionId: submission.id, resultRecordId, resultPageId } };
}

export async function deleteSubmission(
  prisma: PrismaClient,
  pageId: string,
  blockId: string,
  submissionId: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const submission = await prisma.formSubmission.findFirst({
    where: { id: submissionId, pageId, blockId },
  });
  if (!submission) return { error: "NOT_FOUND", message: "Submission not found" };

  // Delete the corresponding base record if one was created
  if (submission.resultRecordId) {
    await prisma.baseRecord.delete({ where: { id: submission.resultRecordId } }).catch(() => {});
  }

  await prisma.formSubmission.delete({ where: { id: submissionId } });
  return { data: { deleted: true } };
}

export async function listSubmissions(
  prisma: PrismaClient,
  pageId: string,
  blockId: string,
  limit = 50,
  cursor?: string,
): Promise<ServiceResult<{ items: unknown[]; nextCursor: string | null }>> {
  const submissions = await prisma.formSubmission.findMany({
    where: { pageId, blockId },
    orderBy: { createdAt: "desc" },
    take: limit + 1,
    ...(cursor && { cursor: { id: cursor }, skip: 1 }),
    include: { submitter: { select: { id: true, name: true, email: true } } },
  });

  const hasMore = submissions.length > limit;
  const items = hasMore ? submissions.slice(0, limit) : submissions;
  return { data: { items, nextCursor: hasMore ? items[items.length - 1]!.id : null } };
}
