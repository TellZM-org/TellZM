"use client";

import { useCallback, useEffect, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import type {
  CloseAccountInput,
  CloseAccountResponse,
  DeleteCompanyInput,
  DeleteCompanyResponse,
  ExportJobDTO,
  ExportScope,
  ExportStatus,
  SoleOwnerCompany,
  StartExportResponse,
} from "@axon/shared-types";
import { api, ApiError, getAuthHeader } from "../lib/api-client";
import { absoluteApiUrl } from "../lib/api-url";
import { qk } from "../lib/queryKeys";

export { ApiError };

// ─── Pure helpers (unit-tested in __tests__/useAccount.test.ts) ──────────────

/**
 * The job id of an export this person started must survive a page reload, so
 * it is kept in localStorage under a key naming the scope and the target:
 * a USER export and each workspace export track their own job independently.
 */
export function exportJobStorageKey(scope: ExportScope, targetId: string): string {
  return `axon.export.job.${scope}.${targetId}`;
}

export function readStoredExportJobId(scope: ExportScope, targetId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    const id = window.localStorage.getItem(exportJobStorageKey(scope, targetId));
    return id ? id : null;
  } catch {
    return null;
  }
}

export function storeExportJobId(scope: ExportScope, targetId: string, jobId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(exportJobStorageKey(scope, targetId), jobId);
  } catch {
    // Storage unavailable (private mode etc.): the page simply won't
    // re-attach to the job after a reload.
  }
}

export function clearStoredExportJobId(scope: ExportScope, targetId: string): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(exportJobStorageKey(scope, targetId));
  } catch {
    // ignore
  }
}

export type ExportStatusView = {
  /** QUEUED or RUNNING — the archive is still being built. */
  inProgress: boolean;
  /** DONE and unexpired — a download link can be offered. */
  downloadable: boolean;
  /** "info" | "success" | "error" — maps to the design tokens. */
  tone: "info" | "success" | "error";
  message: string;
};

/** Status → what the page shows. Null when there is no job to show. */
export function exportStatusView(job: ExportJobDTO | null | undefined): ExportStatusView | null {
  if (!job) return null;
  switch (job.status) {
    case "QUEUED":
      return { inProgress: true, downloadable: false, tone: "info", message: "Your export is queued…" };
    case "RUNNING":
      return { inProgress: true, downloadable: false, tone: "info", message: "Your export is being prepared…" };
    case "DONE": {
      const size = formatExportBytes(job.sizeBytes);
      return {
        inProgress: false,
        downloadable: job.downloadUrl !== null,
        tone: "success",
        message: size ? `Your export is ready (${size}).` : "Your export is ready.",
      };
    }
    case "FAILED":
      return {
        inProgress: false,
        downloadable: false,
        tone: "error",
        message: job.error ? `The export failed: ${job.error}` : "The export failed. You can start it again.",
      };
    case "EXPIRED":
      return {
        inProgress: false,
        downloadable: false,
        tone: "error",
        message: "This export has expired — archives are kept for seven days. Start it again to get a fresh one.",
      };
  }
}

/**
 * May a new export be started for this target? One rule for both the button
 * and its handler: nothing tracked yet, or the tracked job is finished
 * (ready, failed or expired). While a tracked job is loading, queued or
 * running the answer is no.
 */
export function canStartExport(
  storedJobId: string | null,
  job: ExportJobDTO | null | undefined,
): boolean {
  if (!storedJobId) return true;
  if (!job) return false;
  return job.status !== "QUEUED" && job.status !== "RUNNING";
}

/** React Query refetchInterval: poll only while the job has not finished. */
export function pollIntervalMs(status: ExportStatus | undefined): number | false {
  return status === "QUEUED" || status === "RUNNING" ? 2_000 : false;
}

export function shouldStopPolling(status: ExportStatus | undefined): boolean {
  return pollIntervalMs(status) === false;
}

/** Human-readable archive size, shown before and with the download. */
export function formatExportBytes(bytes: number | null): string | null {
  if (bytes === null || bytes === undefined) return null;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${Math.round(bytes / (1024 * 1024))} MB`;
}

/**
 * The 409 SOLE_OWNER details carry the companies that block closure. The
 * details are typed `unknown` at the ApiError boundary, so the shape is
 * checked field by field rather than cast.
 */
export function soleOwnerCompanies(err: ApiError): SoleOwnerCompany[] {
  const details = err.details as { companies?: unknown } | undefined;
  const list = details?.companies;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (c): c is SoleOwnerCompany =>
      typeof c === "object" &&
      c !== null &&
      typeof (c as { companyId?: unknown }).companyId === "string" &&
      typeof (c as { name?: unknown }).name === "string",
  );
}

/**
 * Error-code → message mapping for the account-data actions. The server's
 * message is used when we have nothing better; the mapped ones add the
 * guidance the code implies (what to do next, what was not lost).
 */
export function exportErrorMessage(err: unknown): string {
  if (!(err instanceof ApiError)) {
    return err instanceof Error ? err.message : "Something went wrong. Please try again.";
  }
  switch (err.code) {
    case "SOLE_OWNER": {
      const companies = soleOwnerCompanies(err);
      const names = companies.map((c) => `"${c.name}"`).join(", ");
      return [
        "You are the only owner of:",
        names.length > 0 ? `${names}.` : "one or more companies.",
        "Each company needs another owner (transfer ownership to a member) or must be deleted first. Then close your account.",
      ].join(" ");
    }
    case "CLERK_ERROR":
      return "The sign-in provider failed to process the request. Please try again — your account has not been closed.";
    case "SUBSCRIPTION_ACTIVE":
      return "This company still has a live subscription. Cancel the subscription in the company's billing settings first, then delete the company.";
    case "EXPORT_IN_PROGRESS":
      return "An export for this target is already queued or running — check its status below and wait for it to finish.";
    case "VALIDATION":
      return err.message || "The confirmation you typed does not match.";
    case "FORBIDDEN":
      return /workspace/i.test(err.message)
        ? "Only the workspace's owner, or an admin with all rights, can export it."
        : err.message || "You are not allowed to do this.";
    default:
      return err.message || "Something went wrong. Please try again.";
  }
}

// ─── Queries and mutations ───────────────────────────────────────────────────

/** DELETE /users/me — close the caller's own account. */
export function useCloseAccount() {
  return useMutation<CloseAccountResponse, ApiError, CloseAccountInput>({
    mutationFn: (data) => api.delete<CloseAccountResponse>("/users/me", data),
  });
}

/** DELETE /companies/:companyId — the company's owner deletes it. */
export function useDeleteCompany() {
  return useMutation<
    DeleteCompanyResponse,
    ApiError,
    DeleteCompanyInput & { companyId: string }
  >({
    mutationFn: ({ companyId, ...data }) =>
      api.delete<DeleteCompanyResponse>(`/companies/${companyId}`, data),
  });
}

/**
 * POST /users/me/export and POST /workspaces/:workspaceId/export (empty body
 * by design). The returned job id is stored under the scope+target key so a
 * page reload re-attaches to the running job.
 */
export function useStartExport() {
  return useMutation<StartExportResponse, ApiError, { scope: ExportScope; targetId: string }>({
    mutationFn: ({ scope, targetId }) => {
      const path =
        scope === "USER" ? "/users/me/export" : `/workspaces/${targetId}/export`;
      return api.post<StartExportResponse>(path, {});
    },
  });
}

/**
 * GET /exports/:jobId for the stored job of one scope+target. Re-attaches to
 * the job after a reload (reading localStorage is a DOM effect), polls while
 * QUEUED or RUNNING, and drops the stored id once the job is EXPIRED or gone
 * (404) so the page offers a fresh start.
 */
export function useExportJob(scope: ExportScope, targetId: string | undefined) {
  const [storedJobId, setStoredJobId] = useState<string | null>(null);

  // DOM effect: read the persisted job id once per target on the client.
  useEffect(() => {
    setStoredJobId(targetId ? readStoredExportJobId(scope, targetId) : null);
  }, [scope, targetId]);

  const query = useQuery<ExportJobDTO | null, ApiError>({
    queryKey: qk.exportJob(storedJobId ?? ""),
    queryFn: () => api.get<ExportJobDTO>(`/exports/${storedJobId}`),
    enabled: !!storedJobId,
    refetchInterval: (q) => pollIntervalMs(q.state.data?.status),
    retry: false,
    staleTime: 0,
  });

  const targetIdReady = targetId ?? "";
  // A final or missing job releases its slot: EXPIRED by status, or a 404
  // (never ours / already swept). The download itself stays valid until
  // expiresAt, so DONE is kept.
  useEffect(() => {
    if (!storedJobId || !targetIdReady) return;
    const status = query.data?.status;
    if (status === "EXPIRED" || (query.error && query.error.status === 404)) {
      clearStoredExportJobId(scope, targetIdReady);
      setStoredJobId(null);
    }
  }, [storedJobId, targetIdReady, scope, query.data?.status, query.error]);

  // A job the person has just started: remember it and show it at once. The
  // id is state as well as storage — reading storage only on mount left a
  // started export invisible until the page was reloaded.
  const track = useCallback(
    (jobId: string) => {
      if (!targetIdReady) return;
      storeExportJobId(scope, targetIdReady, jobId);
      setStoredJobId(jobId);
    },
    [scope, targetIdReady],
  );

  return { ...query, storedJobId, track };
}

/**
 * Stream GET /exports/:jobId/download with the bearer token (the API reads
 * the Authorization header only, so a plain link 401s) and hand the zip to
 * the browser as a blob. Returns true on success, false after showing err.
 */
export async function downloadExportArchive(
  downloadUrl: string,
  fileName: string,
  handlers: { onPreparingChange?: (preparing: boolean) => void; onError: (message: string) => void },
): Promise<boolean> {
  handlers.onPreparingChange?.(true);
  try {
    const auth = await getAuthHeader();
    const res = await fetch(`${getApiBase()}${downloadUrl}`, {
      credentials: "include",
      headers: auth ? { Authorization: auth } : {},
    });
    if (!res.ok) {
      handlers.onError(`The download failed (${res.status}).`);
      return false;
    }
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(a.href);
    return true;
  } catch {
    handlers.onError("The download failed. Please try again.");
    return false;
  } finally {
    handlers.onPreparingChange?.(false);
  }
}

function getApiBase(): string {
  return absoluteApiUrl();
}
