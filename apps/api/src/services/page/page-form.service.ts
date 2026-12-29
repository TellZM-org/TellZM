import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../../lib/service-result.js";
import type { FieldValue } from "@axon/shared-types";
import { createRecord, deleteRecord, loadLiveFields } from "../base/base-record.service.js";
import { validateValue } from "../base/field-types.js";
import { tableOpens } from "../base/table-access.js";
import { createNotification } from "../notification.service.js";
import { makerRefusal } from "../space/maker-right.service.js";
import { spaceWriteRefusal } from "../space/space-permissions.service.js";
import { getVisiblePeople, withoutAddress } from "../visible-people.service.js";

const YES = new Set(["yes", "true", "on", "1"]);
const NO = new Set(["no", "false", "off", "0"]);

/** A form over an existing table asks for everything as text: the answer in the form that the column takes, where there is one. */
function asColumn(type: string, answer: unknown): unknown {
  switch (type) {
    case "number":
      return typeof answer === "string" && answer.trim() !== "" ? Number(answer) : answer;
    case "checkbox": {
      const word = typeof answer === "string" ? answer.trim().toLowerCase() : null;
      if (word === null) return answer;
      return YES.has(word) ? true : NO.has(word) ? false : answer;
    }
    case "multi_select":
      return typeof answer === "string" ? answer.split(",").map((part) => part.trim()).filter(Boolean) : answer;
    case "text":
    case "long_text":
    case "rich_text":
      if (Array.isArray(answer)) return answer.join(", ");
      return typeof answer === "number" || typeof answer === "boolean" ? String(answer) : answer;
    default:
      return answer;
  }
}

/**
 * The answers as the columns of the table take them. An empty answer, a column that is gone and an answer that does not fit
 * its column are left out: the whole answer is kept as it was given, next to the entry.
 */
async function recordValues(
  prisma: PrismaClient,
  tableId: string,
  mappings: { formFieldKey: string; targetFieldId: string }[],
  answers: Record<string, unknown>,
): Promise<Record<string, FieldValue>> {
  const columns = new Map((await loadLiveFields(prisma, tableId)).map((column) => [column.id, column]));
  const values: Record<string, FieldValue> = {};
  for (const { formFieldKey, targetFieldId } of mappings) {
    const answer = answers[formFieldKey];
    const column = columns.get(targetFieldId);
    if (answer === undefined || answer === "" || column === undefined) continue;
    const checked = validateValue(column, asColumn(column.type, answer));
    if (checked.ok) values[targetFieldId] = checked.coerced;
  }
  return values;
}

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
  let noEntry: string | null = null;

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
    // Whoever can open the page may answer. The form writes with the rights of the person who last changed it (spec 088).
    const makerId = block.updatedById ?? block.createdById;
    if (!(await tableOpens(prisma, makerId, targetId)) || (await makerRefusal(prisma, { tableId: targetId, makerId, write: { kind: "contribute" } }))) {
      return { error: "FORBIDDEN", message: "This form cannot save answers at the moment. Tell the owner of the page." };
    }
    const record = await createRecord(prisma, {
      tableId: targetId,
      values: await recordValues(prisma, targetId, mappings, values),
      createdById: userId,
    });
    // The table can ask for more than the form does. The person who answers cannot repair that, so their answer is kept.
    if ("error" in record) noEntry = record.message;
    else resultRecordId = record.data.id;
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

  if (props.notifyOwner || noEntry !== null) {
    const page = await prisma.page.findUnique({ where: { id: pageId }, select: { ownerId: true, title: true } });
    if (page) {
      await createNotification(prisma, {
        userIds: [page.ownerId],
        type: "form_submission",
        title: `New form submission on "${page.title}"`,
        body: noEntry === null ? `Submitted by a user` : `The answer is kept, but it is not in the table: ${noEntry}`,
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
  userId: string,
): Promise<ServiceResult<{ deleted: boolean }>> {
  const submission = await prisma.formSubmission.findFirst({
    where: { id: submissionId, pageId, blockId },
  });
  if (!submission) return { error: "NOT_FOUND", message: "Submission not found" };

  // The record the answer became goes with it, for people who may delete it in its own table.
  const recordId = submission.resultRecordId;
  const record = recordId && (await prisma.baseRecord.findFirst({ where: { id: recordId, deletedAt: null }, select: { tableId: true } }));
  if (recordId && record) {
    if (!(await tableOpens(prisma, userId, record.tableId))) {
      return { error: "FORBIDDEN", message: "You cannot delete entries of this table" };
    }
    const refusal = await spaceWriteRefusal(prisma, record.tableId, userId, { kind: "delete", entryIds: [recordId] });
    if (refusal) return { error: "FORBIDDEN", message: refusal };
    await deleteRecord(prisma, recordId);
  }

  await prisma.formSubmission.delete({ where: { id: submissionId } });
  return { data: { deleted: true } };
}

export async function listSubmissions(
  prisma: PrismaClient,
  pageId: string,
  blockId: string,
  viewerId: string,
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
  const page = await prisma.page.findUniqueOrThrow({ where: { id: pageId }, select: { workspaceId: true } });
  const visible = await getVisiblePeople(prisma, viewerId, page.workspaceId);
  const items = (hasMore ? submissions.slice(0, limit) : submissions).map((submission) => ({
    ...submission,
    submitter: submission.submitter && withoutAddress(visible, submission.submitter),
  }));
  return { data: { items, nextCursor: hasMore ? items[items.length - 1]!.id : null } };
}
