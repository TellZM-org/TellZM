import { z } from "zod";

const nullableHttpUrl = z.union([z.string().url().max(2048), z.literal(""), z.null()]).optional();

export const WorkspaceFileSettingsPutBodySchema = z
  .object({
    s3Endpoint: nullableHttpUrl,
    s3Region: z.string().min(1).max(64).optional(),
    s3Bucket: z.string().min(1).max(256).optional(),
    s3AccessKeyId: z.string().min(1).max(256).optional(),
    s3SecretAccessKey: z.string().min(1).max(512).optional(),
    s3UsePathStyle: z.boolean().optional(),
    publicBaseUrl: nullableHttpUrl,
    maxFileSizeBytes: z.number().int().positive().max(536_870_912).optional(),
    allowedExtensions: z.array(z.string().min(1).max(32)).max(200).optional(),
    scannerUrl: nullableHttpUrl,
  })
  .strict();

export type WorkspaceFileSettingsPutBody = z.output<typeof WorkspaceFileSettingsPutBodySchema>;