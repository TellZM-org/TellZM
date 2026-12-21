"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { X, Loader2, Check, AlertCircle } from "lucide-react";
import { useMyCompanies } from "../../hooks/useCompanies";
import {
  DEFAULT_ENTITY_CHOICES,
  type EntityChoices,
  useDuplicateWorkspace,
  useDuplicationJob,
} from "../../hooks/useWorkspaceDuplicate";

type Props = {
  workspaceId: string;
  workspaceName: string;
  defaultTargetCompanyId: string;
  onClose: () => void;
};

type Step = "target" | "name" | "entities" | "running";

const ENTITY_OPTIONS: { key: keyof EntityChoices; label: string; choices: string[] }[] = [
  { key: "roles", label: "Roles", choices: ["skip", "include"] },
  { key: "members", label: "Members", choices: ["skip", "overlap_only"] },
  { key: "teams", label: "Teams", choices: ["skip", "structure", "with_members"] },
  { key: "projects", label: "Projects", choices: ["skip", "structure_only", "with_content"] },
  { key: "tables", label: "Tables", choices: ["skip", "structure_only", "with_content"] },
  { key: "processes", label: "Processes", choices: ["skip", "structure_only", "with_content"] },
  { key: "pages", label: "Pages", choices: ["skip", "structure_only", "with_content"] },
  { key: "forms", label: "Forms", choices: ["skip", "structure_only", "with_submissions"] },
  { key: "workflows", label: "Workflows", choices: ["skip", "include"] },
  { key: "custom_fields", label: "Custom fields", choices: ["skip", "include"] },
  { key: "tags", label: "Tags", choices: ["skip", "include"] },
  { key: "calendars", label: "Calendars", choices: ["skip", "structure_only", "with_events"] },
  { key: "apps", label: "Apps", choices: ["skip", "structure_only", "with_instances"] },
  { key: "whiteboards", label: "Whiteboards", choices: ["skip", "with_content"] },
];

export function DuplicateWorkspaceDialog({ workspaceId, workspaceName, defaultTargetCompanyId, onClose }: Props) {
  const router = useRouter();
  const [step, setStep] = useState<Step>("target");
  const [targetCompanyId, setTargetCompanyId] = useState(defaultTargetCompanyId);
  const [name, setName] = useState(`${workspaceName} (copy)`);
  const [slug, setSlug] = useState("");
  const [choices, setChoices] = useState<EntityChoices>(DEFAULT_ENTITY_CHOICES);
  const [jobId, setJobId] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const { data: companies = [] } = useMyCompanies();
  const duplicate = useDuplicateWorkspace(workspaceId);
  const job = useDuplicationJob(jobId);

  // The API only accepts OWNER/ADMIN of the target company (404 otherwise).
  const allowedCompanies = companies.filter(
    (c) => c.callerRole === "OWNER" || c.callerRole === "ADMIN",
  );
  const effectiveTargetId = allowedCompanies.some((c) => c.id === targetCompanyId)
    ? targetCompanyId
    : allowedCompanies[0]?.id;

  function next() {
    setSubmitError(null);
    if (step === "target") setStep("name");
    else if (step === "name") setStep("entities");
    else if (step === "entities") submit();
  }

  function submit() {
    if (!effectiveTargetId) return;
    setSubmitError(null);
    setStep("running");
    duplicate.mutate(
      { targetCompanyId: effectiveTargetId, newName: name.trim(), newSlug: slug.trim() || undefined, entities: choices },
      {
        onSuccess: (data) => setJobId(data.jobId),
        onError: (err) => {
          setSubmitError(err.message);
          setStep("entities");
        },
      },
    );
  }

  const status = job.data?.status;
  const result = job.data?.result;
  const done = status === "completed" && result?.status === "completed";
  const partial = result?.status === "partial_rewrites";
  const failed = status === "failed" || result?.status === "failed";

  if (done || partial) {
    const newWorkspaceId = result?.result?.newWorkspaceId;
    if (newWorkspaceId) {
      // Best-effort redirect; the new workspace may live under a different
      // company slug — for now just go to the workspaces list.
      setTimeout(() => router.push(`/`), 1500);
    }
  }

  return (
    <div className="fixed inset-0 bg-black/60 flex items-center justify-center z-50">
      <div className="bg-surface border border-border rounded-xl w-[640px] max-w-[90vw] max-h-[90vh] overflow-hidden flex flex-col">
        <header className="flex items-center justify-between p-4 border-b border-border">
          <h2 className="text-lg font-semibold text-text">Duplicate workspace</h2>
          <button type="button" onClick={onClose} className="text-text-muted hover:text-text">
            <X size={18} />
          </button>
        </header>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {submitError && (
            <p className="text-sm text-danger flex items-center gap-1.5" role="alert">
              <AlertCircle size={14} aria-hidden="true" />
              {submitError}
            </p>
          )}

          {step === "target" && (
            <div className="space-y-3">
              {allowedCompanies.length === 0 ? (
                <p className="text-sm text-text-muted">
                  You need to be an owner or admin of a company to duplicate a workspace into it.
                </p>
              ) : (
                <>
                  <p className="text-sm text-text-muted">Pick the Company that will own the duplicate.</p>
                  <select
                    value={effectiveTargetId}
                    onChange={(e) => {
                      setSubmitError(null);
                      setTargetCompanyId(e.target.value);
                    }}
                    className="w-full bg-surface-2 border border-border rounded px-3 py-2 text-sm"
                  >
                    {allowedCompanies.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </>
              )}
            </div>
          )}

          {step === "name" && (
            <div className="space-y-3">
              <label className="block text-sm text-text-muted">Name</label>
              <input
                type="text"
                value={name}
                onChange={(e) => {
                  setSubmitError(null);
                  setName(e.target.value);
                }}
                className="w-full bg-surface-2 border border-border rounded px-3 py-2 text-sm"
              />
              <label className="block text-sm text-text-muted">Slug (optional)</label>
              <input
                type="text"
                value={slug}
                onChange={(e) => {
                  setSubmitError(null);
                  setSlug(e.target.value);
                }}
                placeholder="auto-generated if empty"
                className="w-full bg-surface-2 border border-border rounded px-3 py-2 text-sm font-mono"
              />
            </div>
          )}

          {step === "entities" && (
            <div className="space-y-2">
              <p className="text-sm text-text-muted">
                Choose what to copy per entity type. Defaults aim for "the workspace as the
                user knows it"; tighten or skip as needed.
              </p>
              <div className="grid grid-cols-2 gap-3">
                {ENTITY_OPTIONS.map((e) => (
                  <div key={e.key} className="bg-surface-2 border border-border rounded p-2">
                    <div className="text-xs font-medium mb-1">{e.label}</div>
                    <select
                      value={choices[e.key] as string}
                      onChange={(ev) => {
                        setSubmitError(null);
                        setChoices({ ...choices, [e.key]: ev.target.value as EntityChoices[typeof e.key] });
                      }}
                      className="w-full bg-surface border border-border rounded px-1.5 py-0.5 text-xs"
                    >
                      {e.choices.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
            </div>
          )}

          {step === "running" && (
            <div className="space-y-3 text-center py-8">
              {failed ? (
                <>
                  <AlertCircle size={32} className="mx-auto text-danger" />
                  <div className="text-sm font-medium">Duplication failed</div>
                  <div className="text-xs text-text-muted">
                    {result?.error?.message ?? job.data?.failedReason ?? "Unknown error"}
                  </div>
                </>
              ) : done || partial ? (
                <>
                  <Check size={32} className="mx-auto text-success" />
                  <div className="text-sm font-medium">
                    {done ? "Workspace duplicated" : "Duplicated with partial rewrites"}
                  </div>
                  {result?.result?.report && (
                    <div className="text-xs text-text-muted text-left bg-surface-2 rounded p-2">
                      Skipped members: {result.result.report.skippedMembers.length} ·
                      Dropped links: {result.result.report.droppedLinks.length}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <Loader2 size={32} className="mx-auto animate-spin text-accent" />
                  <div className="text-sm font-medium">Working on it…</div>
                  {job.data?.progress && (
                    <div className="text-xs text-text-muted">
                      {job.data.progress.entitiesDone} / {job.data.progress.entitiesTotal} entity types
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>

        <footer className="flex items-center justify-between gap-2 p-4 border-t border-border">
          <button
            type="button"
            onClick={onClose}
            className="px-3 py-1.5 text-sm text-text-muted hover:text-text"
            disabled={step === "running" && !failed && !done && !partial}
          >
            {failed || done || partial ? "Close" : "Cancel"}
          </button>
          {step !== "running" && (
            <button
              type="button"
              onClick={next}
              disabled={!effectiveTargetId || (step === "name" && name.trim().length === 0)}
              className="px-3 py-1.5 bg-accent text-white text-sm rounded hover:bg-accent-hover disabled:opacity-50"
            >
              {step === "entities" ? "Start duplicate" : "Next"}
            </button>
          )}
        </footer>
      </div>
    </div>
  );
}
