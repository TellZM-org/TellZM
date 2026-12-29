"use client";

import { useState } from "react";
import { useSignOut } from "@edition/auth";
import { Loader2, Download, CloudDownload, AlertTriangle } from "lucide-react";
import { useMe, useWorkspaces } from "../../../../src/hooks/useWorkspace";
import {
  canStartExport,
  downloadExportArchive,
  exportErrorMessage,
  exportStatusView,
  formatExportBytes,
  soleOwnerCompanies,
  useCloseAccount,
  useExportJob,
  useStartExport,
} from "../../../../src/hooks/useAccount";
import { useMyCapabilities } from "../../../../src/hooks/useCapabilities";
import { ApiError } from "../../../../src/lib/api-client";
import { CloseAccountDialog } from "../../../../src/components/account/CloseAccountDialog";
import { WorkspaceExportExclusions } from "../../../../src/components/account/WorkspaceExportExclusions";

export default function AccountDataPage() {
  const signOut = useSignOut();
  const { data: me, isLoading: meLoading } = useMe();
  const { data: workspaces, isLoading: workspacesLoading } = useWorkspaces();

  const closeAccount = useCloseAccount();
  const startExport = useStartExport();

  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>("");
  const [closeOpen, setCloseOpen] = useState(false);
  const [closeError, setCloseError] = useState<string | null>(null);
  const [blockingCompanies, setBlockingCompanies] = useState<
    { companyId: string; name: string }[]
  >([]);
  const [preparing, setPreparing] = useState<string | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [startError, setStartError] = useState<string | null>(null);

  // One job tracker per scope: my-data exports and each workspace export
  // keep their own job id, so both can be shown at once.
  const userJob = useExportJob("USER", me?.id);
  const workspaceJob = useExportJob("WORKSPACE", selectedWorkspaceId || undefined);

  // The archive holds everything of the workspace, so it takes all rights.
  const chosen = useMyCapabilities(selectedWorkspaceId || undefined);

  const userJobView = exportStatusView(userJob.data);
  const workspaceJobView = exportStatusView(workspaceJob.data);

  // A finished-but-unusable job (failed, or a done job whose archive is gone)
  // frees its slot: a new export may be started over it.
  const startUserExport = () => {
    if (!me || !canStartExport(userJob.storedJobId, userJob.data)) return;
    setStartError(null);
    startExport.mutate(
      { scope: "USER", targetId: me.id },
      {
        onSuccess: (data) => userJob.track(data.jobId),
        onError: (e) => {
          // If the conflicting job's state is already on the page (the
          // stored id), showing it again as an error adds nothing.
          if (e instanceof ApiError && e.code === "EXPORT_IN_PROGRESS" && userJob.storedJobId) return;
          setStartError(exportErrorMessage(e));
        },
      },
    );
  };

  const startWorkspaceExport = () => {
    if (!selectedWorkspaceId || !canStartExport(workspaceJob.storedJobId, workspaceJob.data)) return;
    setStartError(null);
    startExport.mutate(
      { scope: "WORKSPACE", targetId: selectedWorkspaceId },
      {
        onSuccess: (data) => workspaceJob.track(data.jobId),
        onError: (e) => {
          if (e instanceof ApiError && e.code === "EXPORT_IN_PROGRESS" && workspaceJob.storedJobId) return;
          setStartError(exportErrorMessage(e));
        },
      },
    );
  };

  const download = (jobId: string, downloadUrl: string, scopeLabel: string) => {
    setDownloadError(null);
    void downloadExportArchive(downloadUrl, `tellzm-${scopeLabel}-export-${jobId}.zip`, {
      onPreparingChange: (p) => setPreparing(p ? jobId : null),
      onError: (m) => setDownloadError(m),
    });
  };

  const onCloseAccount = (confirmEmail: string) => {
    if (!me) return;
    closeAccount.mutate(
      { confirmEmail: confirmEmail.trim() },
      {
        onSuccess: () => {
          // The person's session is gone after a 200 — sign out for real
          // and land on the home page.
          setCloseOpen(false);
          void signOut({ redirectUrl: "/" });
        },
        onError: (e) => {
          if (e instanceof ApiError && e.code === "SOLE_OWNER") {
            setBlockingCompanies(soleOwnerCompanies(e));
          }
          setCloseError(exportErrorMessage(e));
        },
      },
    );
  };

  if (meLoading) {
    return (
      <div className="flex items-center justify-center p-12">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="max-w-2xl mx-auto p-6 space-y-6">
      <header>
        <h1 className="text-xl font-semibold text-text">Account data</h1>
        <p className="mt-1 text-sm text-text-muted">
          Download a copy of your data, or close your account.
        </p>
      </header>

      {(startError || downloadError) && (
        <div role="alert" className="text-sm text-danger border border-danger/30 bg-danger/10 rounded-md px-3 py-2">
          {startError ?? downloadError}
        </div>
      )}

      {/* ── Export my data ─────────────────────────────────────────── */}
      <section className="border border-border rounded-xl bg-surface p-4 space-y-3">
        <h2 className="text-sm font-medium text-text">Export my data</h2>
        <p className="text-xs text-text-muted">
          A zip archive with your profile, memberships and preferences. Archives are kept for
          seven days.
          {userJob.data && userJobView && formatExportBytes(userJob.data.sizeBytes) && userJobView.downloadable
            ? ` Size: ${formatExportBytes(userJob.data.sizeBytes)}.`
            : ""}
        </p>
        <JobStatus view={userJobView} preparing={preparing === userJob.data?.id} />
        {!canStartExport(userJob.storedJobId, userJob.data) ? null : (
          <button
            type="button"
            onClick={startUserExport}
            disabled={startExport.isPending || !me}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {startExport.isPending ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <CloudDownload size={14} />}
            {startExport.isPending ? "Starting…" : "Export my data"}
          </button>
        )}
        {userJob.data && userJobView?.downloadable && (
          <button
            type="button"
            onClick={() => download(userJob.data!.id, userJob.data!.downloadUrl!, "user")}
            disabled={preparing === userJob.data.id}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {preparing === userJob.data.id ? (
              <Loader2 size={14} className="animate-spin" aria-hidden />
            ) : (
              <Download size={14} />
            )}
            {preparing === userJob.data.id ? "Preparing download…" : "Download archive"}
          </button>
        )}
      </section>

      {/* ── Export this workspace ──────────────────────────────────── */}
      <section className="border border-border rounded-xl bg-surface p-4 space-y-3">
        <h2 className="text-sm font-medium text-text">Export this workspace</h2>
        <p className="text-xs text-text-muted">
          A zip archive of one workspace&apos;s contents. Available to the workspace&apos;s
          owner, and to admins with all rights.
        </p>
        <WorkspaceExportExclusions />
        <label className="block text-xs text-text-muted" htmlFor="workspace-export-select">
          Workspace
        </label>
        <select
          id="workspace-export-select"
          value={selectedWorkspaceId}
          onChange={(e) => {
            setSelectedWorkspaceId(e.target.value);
            setStartError(null);
          }}
          disabled={workspacesLoading || (workspaces?.length ?? 0) === 0}
          className="w-full bg-surface-2 border border-border rounded-md px-3 py-2 text-sm text-text disabled:opacity-50 focus:outline-none focus:ring-2 focus:ring-accent"
        >
          <option value="">{workspacesLoading ? "Loading…" : "Choose a workspace…"}</option>
          {(workspaces ?? []).map((w) => (
            <option key={w.id} value={w.id}>
              {w.name}
            </option>
          ))}
        </select>
        <JobStatus view={workspaceJobView} preparing={preparing === workspaceJob.data?.id} />
        {selectedWorkspaceId && chosen.isSuccess && !chosen.fullRights && (
          <p className="text-xs text-text-muted">Your role in this workspace does not let you export it.</p>
        )}
        {selectedWorkspaceId && chosen.fullRights && canStartExport(workspaceJob.storedJobId, workspaceJob.data) && (
          <button
            type="button"
            onClick={startWorkspaceExport}
            disabled={startExport.isPending}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {startExport.isPending ? <Loader2 size={14} className="animate-spin" aria-hidden /> : <CloudDownload size={14} />}
            {startExport.isPending ? "Starting…" : "Export this workspace"}
          </button>
        )}
        {selectedWorkspaceId && workspaceJob.data && workspaceJobView?.downloadable && (
          <button
            type="button"
            onClick={() => download(workspaceJob.data!.id, workspaceJob.data!.downloadUrl!, "workspace")}
            disabled={preparing === workspaceJob.data.id}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {preparing === workspaceJob.data.id ? (
              <Loader2 size={14} className="animate-spin" aria-hidden />
            ) : (
              <Download size={14} />
            )}
            {preparing === workspaceJob.data.id ? "Preparing download…" : "Download archive"}
          </button>
        )}
        {workspaceJob.error && workspaceJob.error.status === 403 && (
          <p role="alert" className="text-xs text-danger border border-danger/30 bg-danger/10 rounded-md px-3 py-2">
            {exportErrorMessage(workspaceJob.error)}
          </p>
        )}
      </section>

      {/* ── Close my account ───────────────────────────────────────── */}
      <section className="border border-danger/40 rounded-xl bg-surface p-4 space-y-3">
        <h2 className="text-sm font-medium text-text flex items-center gap-2">
          <AlertTriangle size={16} className="text-danger" /> Close my account
        </h2>
        <p className="text-xs text-text-muted">
          Permanently closes your account: your profile is erased, your memberships end, and your
          personal workspace is scheduled for deletion. You will be signed out.
        </p>
        <button
          type="button"
          onClick={() => {
            setCloseError(null);
            setBlockingCompanies([]);
            setCloseOpen(true);
          }}
          disabled={!me}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-danger border border-danger/40 hover:bg-danger/10 rounded-md disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-danger"
        >
          Close my account…
        </button>
      </section>

      <CloseAccountDialog
        open={closeOpen}
        expectedEmail={me?.email ?? ""}
        pending={closeAccount.isPending}
        error={closeError}
        blockingCompanies={blockingCompanies}
        onConfirm={onCloseAccount}
        onCancel={() => {
          setCloseOpen(false);
          setCloseError(null);
        }}
      />
    </div>
  );
}

function JobStatus({
  view,
  preparing,
}: {
  view: ReturnType<typeof exportStatusView>;
  preparing: boolean;
}) {
  if (!view) return null;
  const toneClass =
    view.tone === "success"
      ? "text-success border-success/30 bg-success/10"
      : view.tone === "error"
        ? "text-danger border-danger/30 bg-danger/10"
        : "text-text-muted border-border bg-surface-2";
  return (
    <p
      role="status"
      className={`text-sm rounded-md px-3 py-2 border ${toneClass}`}
      aria-live="polite"
    >
      {preparing ? "Preparing download…" : view.message}
    </p>
  );
}
