/**
 * Append-only audit log for attachments on a form-process instance.
 *
 * Files are stored inline as base64 dataUrls (small files only — capped on
 * the route handler). Switch to S3 by populating `storageUrl` instead of
 * `dataUrl` later. Events are never deleted: the Status view's history reads
 * straight from this table.
 */

import type { PrismaClient } from "@prisma/client";
import type { ServiceResult } from "../lib/service-result.js";
import { checkStorageLimitBeforeUpload } from "./storage-usage.service.js";

export type AttachmentAction = "added" | "removed" | "replaced";

export type AttachmentInput = {
  fileId: string;
  fileName: string;
  mimeType: string;
  size: number;
  dataUrl?: string;
  storageUrl?: string;
};

/**
 * The decoded byte length of a dataUrl's base64 payload. Lenient by design:
 * whitespace or URL-safe characters are ignored; a dataUrl without a payload
 * separator decodes to 0 (the declared size is then used as-is).
 */
function decodedDataUrlByteLength(dataUrl: string): number {
  const comma = dataUrl.indexOf(",");
  if (comma === -1) return 0;
  const payload = dataUrl.slice(comma + 1).replace(/[^A-Za-z0-9+/=]/g, "");
  const padding = payload.endsWith("==") ? 2 : payload.endsWith("=") ? 1 : 0;
  return Math.max(0, Math.floor((payload.length * 3) / 4) - padding);
}

export async function recordAttachmentEvent(
  prisma: PrismaClient,
  args: {
    instanceId: string;
    stageRef: string;
    fieldKey: string;
    action: AttachmentAction;
    file: AttachmentInput;
    byUserId?: string | null;
  },
): Promise<ServiceResult<{ id: string }>> {
  const inst = await prisma.formProcessInstance.findUnique({
    where: { id: args.instanceId },
    select: { id: true, workspaceId: true },
  });
  if (!inst) return { error: "NOT_FOUND", message: "Instance not found" };

  if (!["added", "removed", "replaced"].includes(args.action)) {
    return { error: "VALIDATION", message: `Unknown action '${args.action}'` };
  }
  if (!args.file.fileId || !args.file.fileName || !args.file.mimeType) {
    return { error: "VALIDATION", message: "fileId / fileName / mimeType are required" };
  }
  // dataUrl OR storageUrl — at least one must be present.
  if (!args.file.dataUrl && !args.file.storageUrl) {
    return { error: "VALIDATION", message: "Either dataUrl or storageUrl must be provided" };
  }
  // The size is client input and drives the company's summed storage usage:
  // a negative or non-integer value could disable the storage cap for the
  // whole company. Refused for every action.
  if (!Number.isInteger(args.file.size) || args.file.size < 0) {
    return { error: "VALIDATION", message: "size must be a non-negative integer" };
  }

  // When the bytes ride along as a dataUrl, the payload itself is the truth
  // about the file size: whatever the larger of the declared size and the
  // decoded payload gates and is stored, so a mis-declared size can never
  // sneak bytes past the storage gate.
  const declaredSize = args.file.size;
  const effectiveSize = args.file.dataUrl
    ? Math.max(declaredSize, decodedDataUrlByteLength(args.file.dataUrl))
    : declaredSize;

  // Spec 078 T166 — storing a NEW file version (added/replaced) consumes
  // platform storage, so the storage gate runs before the event is written.
  // A "removed" event frees storage and is never gated.
  if (args.action !== "removed") {
    const gate = await checkStorageLimitBeforeUpload(prisma, inst.workspaceId, effectiveSize);
    if (!gate.ok) return gate.error;
  }

  const ev = await prisma.processAttachmentEvent.create({
    data: {
      instanceId: args.instanceId,
      stageRef: args.stageRef,
      fieldKey: args.fieldKey,
      action: args.action,
      fileId: args.file.fileId,
      fileName: args.file.fileName,
      mimeType: args.file.mimeType,
      size: effectiveSize,
      dataUrl: args.file.dataUrl ?? null,
      storageUrl: args.file.storageUrl ?? null,
      byUserId: args.byUserId ?? null,
    },
  });

  return { data: { id: ev.id } };
}

export async function listAttachmentEvents(
  prisma: PrismaClient,
  instanceId: string,
): Promise<ServiceResult<unknown[]>> {
  const events = await prisma.processAttachmentEvent.findMany({
    where: { instanceId },
    orderBy: { createdAt: "asc" },
    include: { byUser: { select: { id: true, name: true, email: true } } },
  });

  return {
    data: events.map((e: any) => ({
      id: e.id,
      instanceId: e.instanceId,
      stageRef: e.stageRef,
      fieldKey: e.fieldKey,
      action: e.action,
      fileId: e.fileId,
      fileName: e.fileName,
      mimeType: e.mimeType,
      size: e.size,
      dataUrl: e.dataUrl,
      storageUrl: e.storageUrl,
      byUserId: e.byUserId,
      byUserName: e.byUser?.name ?? e.byUser?.email ?? null,
      createdAt: e.createdAt.toISOString(),
    })),
  };
}
