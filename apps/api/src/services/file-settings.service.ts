/**
 * Per-workspace file-upload policy + S3 credential storage.
 * Credentials are encrypted at rest via lib/crypto's encryptString.
 *
 * Only workspace OWNER / ADMIN can read or write — secrets never leave
 * the API. The returned DTO masks the secret.
 */

import type { PrismaClient } from "@prisma/client";
import type { WorkspaceFileSettingsPutBody } from "@axon/shared-types";
import { encryptString } from "../lib/crypto.js";
import { checkOutboundUrl } from "../lib/safe-fetch.js";

function refuseOutbound(field: "scannerUrl" | "s3Endpoint", value: string | null | undefined): { error: string; message: string } | null {
  if (!value || checkOutboundUrl(value).ok) return null;
  return {
    error: "BAD_REQUEST",
    message: `${field} points to an address that is not allowed. For a server inside your own network, use its host name and have the operator add it to OUTBOUND_ALLOWED_HOSTS.`,
  };
}

export type FileSettingsDTO = {
  workspaceId: string;
  s3Endpoint: string | null;
  s3Region: string;
  s3Bucket: string;
  s3AccessKeyId: string;
  /** Always returned as "***" — never the real secret. */
  s3SecretAccessKey: string;
  /** True when the secret is set; UI uses this to label the input. */
  hasSecret: boolean;
  s3UsePathStyle: boolean;
  publicBaseUrl: string | null;
  maxFileSizeBytes: number;
  allowedExtensions: string[];
  scannerUrl: string | null;
  updatedAt: string;
};

async function requireAdmin(prisma: PrismaClient, workspaceId: string, userId: string): Promise<true | { error: string; message: string }> {
  const member = await prisma.workspaceMember.findUnique({
    where: { workspaceId_userId: { workspaceId, userId }, isActive: true, workspace: { deletedAt: null } },
  });
  if (!member) return { error: "FORBIDDEN", message: "Not a workspace member" };
  if (member.role !== "OWNER" && member.role !== "ADMIN") {
    return { error: "FORBIDDEN", message: "Only workspace owners and admins can manage file settings" };
  }
  return true;
}

export async function getSettings(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<{ data: FileSettingsDTO | null } | { error: string; message: string }> {
  const check = await requireAdmin(prisma, workspaceId, userId);
  if (check !== true) return check;
  const row = await prisma.workspaceFileSettings.findUnique({ where: { workspaceId } });
  if (!row) return { data: null };
  return { data: rowToDTO(row) };
}

export async function upsertSettings(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
  input: WorkspaceFileSettingsPutBody,
): Promise<{ data: FileSettingsDTO } | { error: string; message: string }> {
  const check = await requireAdmin(prisma, workspaceId, userId);
  if (check !== true) return check;

  const scannerRefusal = refuseOutbound("scannerUrl", input.scannerUrl);
  if (scannerRefusal) return scannerRefusal;
  const endpointRefusal = refuseOutbound("s3Endpoint", input.s3Endpoint);
  if (endpointRefusal) return endpointRefusal;

  const secretKey = process.env["ENCRYPTION_KEY"];
  if (!secretKey) return { error: "CONFIG_ERROR", message: "ENCRYPTION_KEY not configured" };

  const existing = await prisma.workspaceFileSettings.findUnique({ where: { workspaceId } });

  // For a fresh row, require the credentials.
  if (!existing) {
    if (!input.s3Bucket) return { error: "BAD_REQUEST", message: "s3Bucket is required" };
    if (!input.s3AccessKeyId) return { error: "BAD_REQUEST", message: "s3AccessKeyId is required" };
    if (!input.s3SecretAccessKey) return { error: "BAD_REQUEST", message: "s3SecretAccessKey is required" };
  }

  const encryptedSecret =
    input.s3SecretAccessKey !== undefined
      ? encryptString(input.s3SecretAccessKey, secretKey)
      : existing!.s3SecretAccessKey;

  const data = {
    workspaceId,
    s3Endpoint: input.s3Endpoint ?? existing?.s3Endpoint ?? null,
    s3Region: input.s3Region ?? existing?.s3Region ?? "us-east-1",
    s3Bucket: input.s3Bucket ?? existing!.s3Bucket,
    s3AccessKeyId: input.s3AccessKeyId ?? existing!.s3AccessKeyId,
    s3SecretAccessKey: encryptedSecret,
    s3UsePathStyle: input.s3UsePathStyle ?? existing?.s3UsePathStyle ?? false,
    publicBaseUrl: input.publicBaseUrl ?? existing?.publicBaseUrl ?? null,
    maxFileSizeBytes: input.maxFileSizeBytes ?? existing?.maxFileSizeBytes ?? 26_214_400,
    allowedExtensions:
      input.allowedExtensions?.map((e) => e.toLowerCase().replace(/^\./, ""))
        ?? existing?.allowedExtensions
        ?? ["pdf", "doc", "docx", "xls", "xlsx", "csv", "txt", "md", "png", "jpg", "jpeg", "gif", "webp"],
    scannerUrl: input.scannerUrl ?? existing?.scannerUrl ?? null,
  };

  const row = existing
    ? await prisma.workspaceFileSettings.update({ where: { workspaceId }, data })
    : await prisma.workspaceFileSettings.create({ data });
  return { data: rowToDTO(row) };
}

export async function deleteSettings(
  prisma: PrismaClient,
  workspaceId: string,
  userId: string,
): Promise<{ data: { deleted: true } } | { error: string; message: string }> {
  const check = await requireAdmin(prisma, workspaceId, userId);
  if (check !== true) return check;
  await prisma.workspaceFileSettings.delete({ where: { workspaceId } }).catch(() => null);
  return { data: { deleted: true } };
}

function rowToDTO(row: {
  workspaceId: string;
  s3Endpoint: string | null;
  s3Region: string;
  s3Bucket: string;
  s3AccessKeyId: string;
  s3SecretAccessKey: string;
  s3UsePathStyle: boolean;
  publicBaseUrl: string | null;
  maxFileSizeBytes: number;
  allowedExtensions: string[];
  scannerUrl: string | null;
  updatedAt: Date;
}): FileSettingsDTO {
  return {
    workspaceId: row.workspaceId,
    s3Endpoint: row.s3Endpoint,
    s3Region: row.s3Region,
    s3Bucket: row.s3Bucket,
    s3AccessKeyId: row.s3AccessKeyId,
    s3SecretAccessKey: "***",
    hasSecret: Boolean(row.s3SecretAccessKey),
    s3UsePathStyle: row.s3UsePathStyle,
    publicBaseUrl: row.publicBaseUrl,
    maxFileSizeBytes: row.maxFileSizeBytes,
    allowedExtensions: row.allowedExtensions,
    scannerUrl: row.scannerUrl,
    updatedAt: row.updatedAt.toISOString(),
  };
}
