import { z } from "zod";

// Data export (spec 078 US4, research R31): an asynchronous job producing
// one archive in the object store. A workspace export walks the workspace's
// models (one JSON file per model, pages additionally as Markdown, uploaded
// files up to a size limit); a user export covers profile, memberships and
// preferences. At most one QUEUED or RUNNING job per requester and target.

export const ExportScopeSchema = z.enum(["USER", "WORKSPACE"]);
export type ExportScope = z.output<typeof ExportScopeSchema>;

export const ExportStatusSchema = z.enum(["QUEUED", "RUNNING", "DONE", "FAILED", "EXPIRED"]);
export type ExportStatus = z.output<typeof ExportStatusSchema>;

/** Body of POST /users/me/export and POST /workspaces/:workspaceId/export — empty by design. */
export const StartExportSchema = z.object({}).strict();
export type StartExportInput = z.output<typeof StartExportSchema>;

export type StartExportResponse = {
  jobId: string;
};

export type ExportJobDTO = {
  id: string;
  scope: ExportScope;
  /** User id (USER) or workspace id (WORKSPACE). */
  targetId: string;
  status: ExportStatus;
  sizeBytes: number | null;
  error: string | null;
  createdAt: string;
  completedAt: string | null;
  /** Seven days after completion; the archive is deleted then. */
  expiresAt: string | null;
  /** The download path, set only while the archive is DONE and unexpired. */
  downloadUrl: string | null;
};
