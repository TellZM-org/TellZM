"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import {
  ArrowLeft, ClipboardList, FileBarChart, Download,
  Trash2, Plus, Loader2, ExternalLink, CheckCircle2,
  Globe, Copy, Check, RotateCcw,
} from "lucide-react";
import {
  useForm, useUpdateForm, useFormSubmissionsStandalone,
  useDeleteFormSubmission, useLinkForm, useUnlinkForm,
  useFormPublicState, useEnableFormPublic, useDisableFormPublic, useRotateFormPublic,
  usePublishForm, useUnpublishForm,
} from "../../../../../src/hooks/useForms";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useReach } from "../../../../../src/hooks/useCapabilities";
import { ViewOnlyNotice } from "../../../../../src/components/ui/ViewOnlyNotice";
import Link from "next/link";
import { FormBuilderCanvas } from "../../../../../src/components/forms/FormBuilderCanvas";
import { useDebouncedRemoteField } from "../../../../../src/hooks/useDebouncedRemoteField";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";
import { AssignedToCard } from "../../../../../src/components/assignments/AssignedToCard";
import { AnswerCell } from "../../../../../src/components/forms/AnswerCell";
import { useToast } from "../../../../../src/components/ui/Toast";
import { ApiError, errorText } from "../../../../../src/lib/api-client";
import {
  answerText,
  answerTextForField,
  csvCell,
  type FormFieldDef,
  type FormFieldType,
  type FormLayoutBlock,
  type FormStatus,
} from "@axon/shared-types";

const ENTITY_TYPES = [
  { value: "page", label: "Page" },
  { value: "project", label: "Project" },
  { value: "routine", label: "Routine" },
  { value: "process", label: "Process" },
  { value: "space", label: "Space" },
];

type FormData = {
  id: string;
  workspaceId: string;
  name: string;
  description?: string;
  status: FormStatus;
  tableId: string;
  tableName: string;
  fields: FormFieldDef[];
  fieldMappings: { formFieldKey: string; targetFieldId: string }[];
  layout: FormLayoutBlock[];
  settings: {
    submitLabel?: string;
    successMessage?: string;
    notifyOwner?: boolean;
    publicDailySubmissionQuota?: number;
  };
  /** `entityId` is null when the entity belongs to a project the person cannot open (spec 086). */
  links: { id: string; entityType: string; entityId: string | null; closed?: true; createdAt: string }[];
  submissionCount: number;
  assignedToCompanyId: string | null;
};

type Submission = {
  id: string;
  values: Record<string, unknown>;
  submitterId: string | null;
  submitterName: string | null;
  submitterEmail: string | null;
  isAnonymous: boolean;
  sourceType?: string;
  sourceEntityName?: string;
  createdAt: string;
};

function isAnonymousSubmission(submission: Submission): boolean {
  return submission.isAnonymous || submission.submitterId === null;
}

function SubmitterCell({ submission }: { submission: Submission }) {
  if (isAnonymousSubmission(submission)) {
    return (
      <span className="text-[10px] uppercase bg-surface-2 px-1.5 py-0.5 rounded text-text-muted">
        Anonymous
      </span>
    );
  }
  const label = submission.submitterName ?? submission.submitterEmail ?? "—";
  return <span>{label}</span>;
}

const SAVE_DEBOUNCE_MS = 4000;

export default function FormDetailPage() {
  const params = useParams();
  const router = useRouter();
  const companySlug = useCompanySlug();
  const formId = params?.formId as string;
  const workspaceSlug = params?.workspaceSlug as string;
  const { data: ws } = useWorkspaceBySlug(params?.workspaceSlug as string);
  const { data: rawForm } = useForm(formId);
  const updateForm = useUpdateForm(formId);
  const publishForm = usePublishForm(formId);
  const unpublishForm = useUnpublishForm(formId);
  const { toast: pageToast } = useToast();
  const [activeTab, setActiveTab] = useState<"builder" | "submissions" | "public">("builder");

  const form = rawForm as FormData | undefined;
  const makerId = (rawForm as { createdById?: string | null } | undefined)?.createdById;
  const refused = useReach(ws?.id, "edit_forms", "forms")(makerId);
  const mayEdit = refused === undefined;
  const answersRefused = useReach(ws?.id, "manage_form_submissions", "forms")(makerId);
  // Read by the autosave, which is made once: a person who may only view sends nothing.
  const mayEditRef = useRef(mayEdit);
  mayEditRef.current = mayEdit;

  // Debounced autosave: edits accumulate into pendingRef and flush once the
  // user pauses for SAVE_DEBOUNCE_MS. Local state mirrors what the user sees;
  // server state is only synced into local state when nothing is pending.
  const pendingRef = useRef<Record<string, unknown>>({});
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const saving = useRef(Promise.resolve());
  // Only `mutateAsync` itself: the object around it is a new one on every render, and with it
  // the clean-up below would send a request for every key pressed.
  const { mutateAsync: save } = updateForm;
  const flushNow = useCallback((): Promise<void> => {
    if (timerRef.current) { clearTimeout(timerRef.current); timerRef.current = null; }
    saving.current = saving.current.then(async () => {
      if (Object.keys(pendingRef.current).length === 0) return;
      const payload = pendingRef.current;
      pendingRef.current = {};
      try {
        await save(payload);
      } catch (e) {
        // Kept for the next try; what was changed in the meantime wins.
        pendingRef.current = { ...payload, ...pendingRef.current };
        pageToast("error", e instanceof Error ? e.message : "Your changes could not be saved");
      }
    });
    return saving.current;
  }, [save, pageToast]);
  const scheduleSave = useCallback((patch: Record<string, unknown>) => {
    if (!mayEditRef.current) return;
    pendingRef.current = { ...pendingRef.current, ...patch };
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => void flushNow(), SAVE_DEBOUNCE_MS);
  }, [flushNow]);
  useEffect(() => {
    return () => { void flushNow(); };
  }, [flushNow]);
  useEffect(() => {
    const onHide = () => { if (document.visibilityState === "hidden") void flushNow(); };
    const onUnload = () => void flushNow();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, [flushNow]);

  // Local mirror so typing is instant — server save is only debounced.
  const [localFields, setLocalFields] = useState<FormFieldDef[] | null>(null);
  const [localLayout, setLocalLayout] = useState<FormLayoutBlock[] | null>(null);
  const [localSettings, setLocalSettings] = useState<FormData["settings"] | null>(null);
  useEffect(() => {
    // An answer from before the last change must not replace it.
    if (form && Object.keys(pendingRef.current).length === 0 && !timerRef.current && !updateForm.isPending) {
      setLocalFields(null);
      setLocalLayout(null);
      setLocalSettings(null);
    }
  }, [form?.name, form?.description, form?.fields, form?.layout, form?.settings, updateForm.isPending]);

  const nameField = useDebouncedRemoteField({
    remoteValue: form?.name ?? "",
    onPersist: (name) => scheduleSave({ name }),
  });
  const descriptionField = useDebouncedRemoteField({
    remoteValue: form?.description ?? "",
    onPersist: (description) => scheduleSave({ description }),
  });

  const hasPending = !!timerRef.current || updateForm.isPending;

  if (!form) {
    return <div className="flex-1 flex items-center justify-center text-sm text-text-muted">Loading...</div>;
  }

  const tabs = [
    { key: "builder", label: "Form Builder", icon: ClipboardList },
    { key: "submissions", label: `Submissions (${form.submissionCount})`, icon: FileBarChart },
    { key: "public", label: "Public Form", icon: Globe },
  ] as const;

  const dataTableHref = `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/data/${form.tableId}`;

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-5xl mx-auto px-6 py-6">
        {!mayEdit && <ViewOnlyNotice what="form" reason={refused} />}
        {/* Header */}
        <div className="flex items-center gap-3 mb-6">
          <button type="button" onClick={() => router.push(`/${params?.workspaceSlug}/forms`)}
            className="p-1.5 rounded hover:bg-surface-2 text-text-muted"><ArrowLeft size={18} /></button>
          <div className="flex-1">
            <input
              type="text"
              {...nameField.inputProps}
              readOnly={!mayEdit}
              onBlur={() => { nameField.inputProps.onBlur(); void flushNow(); }}
              className="text-lg font-semibold text-text bg-transparent w-full focus:outline-none"
            />
            <input
              type="text"
              {...descriptionField.inputProps}
              readOnly={!mayEdit}
              onBlur={() => { descriptionField.inputProps.onBlur(); void flushNow(); }}
              placeholder="Add description..."
              className="text-xs text-text-muted bg-transparent w-full focus:outline-none mt-0.5 placeholder:text-text-muted"
            />
          </div>
          {mayEdit && <SaveIndicator pending={hasPending} />}
          {!mayEdit ? (
            form.status === "published" ? (
              <span className="flex items-center gap-1 text-xs text-success px-2 py-1 bg-success/10 rounded">
                <CheckCircle2 size={12} /> Published
              </span>
            ) : null
          ) : form.status === "published" ? (
            <>
              <span className="flex items-center gap-1 text-xs text-success px-2 py-1 bg-success/10 rounded">
                <CheckCircle2 size={12} /> Published
              </span>
              <button
                type="button"
                disabled={unpublishForm.isPending}
                onClick={async () => {
                  try { await unpublishForm.mutateAsync(); pageToast("success", "Reverted to draft"); }
                  catch (e) { pageToast("error", e instanceof Error ? e.message : "Failed to revert"); }
                }}
                className="text-xs text-text-muted hover:text-text px-2 py-1 rounded hover:bg-surface-2 disabled:opacity-50"
              >
                Revert to draft
              </button>
            </>
          ) : (
            <button
              type="button"
              disabled={publishForm.isPending}
              onClick={async () => {
                try {
                  await flushNow();
                  if (Object.keys(pendingRef.current).length > 0) return;
                  await publishForm.mutateAsync();
                  pageToast("success", "Form published");
                }
                catch (e) { pageToast("error", e instanceof Error ? e.message : "Failed to publish"); }
              }}
              className="flex items-center gap-1.5 text-xs bg-accent text-white px-3 py-1.5 rounded-lg hover:bg-accent-hover disabled:opacity-50"
            >
              {publishForm.isPending ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
              Publish
            </button>
          )}
          <Link
            href={dataTableHref}
            className="text-xs text-accent hover:text-accent-hover px-2 py-1 bg-surface-2 rounded no-underline"
          >
            Open data table → {form.tableName}
          </Link>
        </div>

        {/* Assigned-to Company */}
        {mayEdit && <div className="mb-6">
          <AssignedToCard
            workspaceCompanyId={ws?.companyId ?? null}
            value={form.assignedToCompanyId}
            onSave={async (next) => {
              await updateForm.mutateAsync({ assignedToCompanyId: next });
            }}
          />
        </div>}

        {/* Tabs */}
        <div className="flex gap-1 border-b border-border mb-6">
          {tabs.map(t => (
            <button
              key={t.key}
              type="button"
              onClick={() => setActiveTab(t.key)}
              className={`flex items-center gap-1.5 px-3 py-2 text-sm border-b-2 -mb-px transition-colors ${
                activeTab === t.key ? "border-accent text-accent" : "border-transparent text-text-muted hover:text-text"
              }`}
            >
              <t.icon size={14} /> {t.label}
            </button>
          ))}
        </div>

        {/* Tab Content */}
        {/* A disabled fieldset turns off every field, button and list inside it for a person who may only view. */}
        {activeTab === "builder" && (
          <fieldset disabled={!mayEdit} aria-label={mayEdit ? undefined : "Form (view only)"} className="min-w-0 border-0 p-0 m-0 disabled:opacity-60">
          <FormBuilderCanvas
            fields={localFields ?? form.fields}
            layout={localLayout ?? form.layout ?? []}
            settings={localSettings ?? form.settings}
            workspaceId={form.workspaceId}
            onUpdate={(data) => {
              if ("fields" in data) setLocalFields(data.fields as FormFieldDef[]);
              if ("layout" in data) setLocalLayout(data.layout as FormLayoutBlock[]);
              if ("settings" in data && data.settings) {
                // Two settings may change before the next drawing: the second must see the first.
                const merged = {
                  ...form.settings,
                  ...localSettings,
                  ...(pendingRef.current.settings as Partial<FormData["settings"]> | undefined),
                  ...(data.settings as Partial<FormData["settings"]>),
                };
                setLocalSettings(merged);
                scheduleSave({ settings: merged });
              } else scheduleSave(data);
            }}
          />
          </fieldset>
        )}
        {activeTab === "submissions" && (
          answersRefused !== undefined ? (
            <p role="note" className="text-sm text-text-muted border border-border rounded-lg px-4 py-6 text-center">You cannot see the answers to this form. {answersRefused}</p>
          ) : <SubmissionsTab formId={formId} fields={form.fields} formName={form.name} />
        )}
        {activeTab === "public" && (
          <fieldset disabled={!mayEdit} className="min-w-0 border-0 p-0 m-0 disabled:opacity-60">
            <PublicSharePanel
              formId={formId}
              formStatus={form.status}
              settings={form.settings}
              onSaveSettings={(patch) => scheduleSave(patch)}
            />
          </fieldset>
        )}
      </div>
    </div>
  );
}

function SaveIndicator({ pending }: { pending: boolean }) {
  return pending ? (
    <span className="inline-flex items-center gap-1 text-[11px] text-text-muted">
      <Loader2 size={11} className="animate-spin" /> Saving…
    </span>
  ) : (
    <span className="inline-flex items-center gap-1 text-[11px] text-text-muted opacity-70">
      <CheckCircle2 size={11} /> Saved
    </span>
  );
}

// ─── Linked Entities Tab ──────────────────────────────────────

// ─── Submissions Tab ──────────────────────────────────────────

function SubmissionsTab({ formId, fields, formName }: {
  formId: string; fields: FormFieldDef[]; formName: string;
}) {
  const { data: rawData, error: listError } = useFormSubmissionsStandalone(formId);
  const { toast } = useToast();
  const deleteMutation = useDeleteFormSubmission(formId);
  const [deleting, setDeleting] = useState<string | null>(null);

  const items = ((rawData as { items?: unknown[] })?.items ?? []) as Submission[];

  const handleDelete = async (id: string) => {
    setDeleting(id);
    try { await deleteMutation.mutateAsync(id); }
    catch (err) { toast("error", errorText(err, "The answer could not be deleted. Try again.")); }
    finally { setDeleting(null); }
  };

  const exportCSV = () => {
    const headers = [...fields.map(f => f.label), "Source", "Entity", "Submitted", "By"];
    const rows = items.map(item => [
      ...fields.map(f => answerTextForField(f, item.values[f.key])),
      item.sourceType ?? "direct",
      item.sourceEntityName ?? "—",
      new Date(item.createdAt).toLocaleString(),
      item.submitterName ?? (isAnonymousSubmission(item) ? "Anonymous" : "—"),
    ]);
    const csv = [headers, ...rows].map(r => r.map(csvCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${formName.replace(/\s+/g, "-")}-submissions.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (listError) {
    return (
      <p role="alert" className="text-sm text-text-muted border border-border rounded-lg px-4 py-6 text-center">
        {listError instanceof ApiError && listError.status === 403
          ? "Your role does not let you see the answers to this form."
          : "The answers could not be loaded. Try again."}
      </p>
    );
  }

  return (
    <div>
      {items.length === 0 ? (
        <div className="text-center py-12 border border-dashed border-border rounded-lg">
          <FileBarChart size={20} className="text-text-muted mx-auto mb-2" />
          <p className="text-xs text-text-muted">No submissions yet</p>
        </div>
      ) : (
        <>
          <div className="flex items-center justify-between mb-3">
            <span className="text-xs text-text-muted">{items.length} submission{items.length !== 1 ? "s" : ""}</span>
            <button type="button" onClick={exportCSV}
              className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover px-2 py-1 rounded hover:bg-surface-2">
              <Download size={12} /> Export CSV
            </button>
          </div>
          <div className="overflow-x-auto border border-border rounded-lg">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-border bg-surface-2">
                  {fields.map(f => <th key={f.key} className="px-3 py-2 text-left font-medium text-text-muted whitespace-nowrap">{f.label}</th>)}
                  <th className="px-3 py-2 text-left font-medium text-text-muted whitespace-nowrap">Source</th>
                  <th className="px-3 py-2 text-left font-medium text-text-muted whitespace-nowrap">Entity</th>
                  <th className="px-3 py-2 text-left font-medium text-text-muted whitespace-nowrap">Submitted</th>
                  <th className="px-3 py-2 text-left font-medium text-text-muted whitespace-nowrap">By</th>
                  <th className="w-8" />
                </tr>
              </thead>
              <tbody>
                {items.map(item => (
                  <tr key={item.id} className="border-b border-border last:border-0 group hover:bg-surface-2/30">
                    {fields.map(f => (
                      <td key={f.key} className="px-3 py-2 text-text max-w-[180px] truncate">
                        <AnswerCell answer={item.values[f.key]} field={f} />
                      </td>
                    ))}
                    <td className="px-3 py-2 text-text-muted whitespace-nowrap">
                      <span className="text-[10px] uppercase bg-surface-2 px-1.5 py-0.5 rounded">{item.sourceType ?? "direct"}</span>
                    </td>
                    <td className="px-3 py-2 text-text-muted whitespace-nowrap truncate max-w-[120px]">{item.sourceEntityName ?? "—"}</td>
                    <td className="px-3 py-2 text-text-muted whitespace-nowrap">{new Date(item.createdAt).toLocaleDateString()}</td>
                    <td className="px-3 py-2 text-text-muted whitespace-nowrap">
                      <SubmitterCell submission={item} />
                    </td>
                    <td className="px-2">
                      <button type="button" aria-label="Delete this answer" onClick={() => handleDelete(item.id)} disabled={deleting === item.id}
                        className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 p-1 text-text-muted hover:text-danger rounded">
                        {deleting === item.id ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Public share panel (073 US1) ─────────────────────────────

function PublicSharePanel({
  formId,
  formStatus,
  settings,
  onSaveSettings,
}: {
  formId: string;
  formStatus: FormStatus;
  settings: FormData["settings"];
  onSaveSettings: (patch: Record<string, unknown>) => void;
}) {
  const { toast } = useToast();
  const publicState = useFormPublicState(formId);
  const enablePublic = useEnableFormPublic(formId);
  const disablePublic = useDisableFormPublic(formId);
  const rotatePublic = useRotateFormPublic(formId);
  const [copied, setCopied] = useState(false);
  const [enableError, setEnableError] = useState<string | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [quotaInput, setQuotaInput] = useState("");

  const state = publicState.data;
  const isPublished = formStatus === "published";
  const toggling = enablePublic.isPending || disablePublic.isPending;

  useEffect(() => {
    const q = settings.publicDailySubmissionQuota;
    setQuotaInput(q != null && q > 0 ? String(q) : "");
  }, [settings.publicDailySubmissionQuota]);

  const handleToggle = async () => {
    setEnableError(null);
    try {
      if (state?.enabled) {
        await disablePublic.mutateAsync();
        setWarnings([]);
        toast("success", "Public submissions disabled");
      } else {
        setWarnings((await enablePublic.mutateAsync()).warnings ?? []);
        toast("success", "Public submissions enabled");
      }
    } catch (e) {
      if (e instanceof ApiError && e.code === "FORM_NOT_PUBLISHED") {
        setEnableError("Publish the form before enabling public submissions.");
      } else {
        toast("error", e instanceof Error ? e.message : "Failed to update public setting");
      }
    }
  };

  const handleCopy = () => {
    if (!state?.publicUrl) return;
    void navigator.clipboard.writeText(state.publicUrl);
    setCopied(true);
    toast("success", "Link copied");
    setTimeout(() => setCopied(false), 1500);
  };

  const handleRotate = async () => {
    const ok = confirm(
      "Rotate the public link?\n\nAnyone using the current URL will no longer be able to submit.",
    );
    if (!ok) return;
    try {
      await rotatePublic.mutateAsync();
      toast("success", "Public link rotated");
    } catch (e) {
      toast("error", e instanceof Error ? e.message : "Failed to rotate link");
    }
  };

  const handleQuotaBlur = () => {
    const trimmed = quotaInput.trim();
    let next: number | undefined;
    if (trimmed === "") {
      next = undefined;
    } else {
      const parsed = Number.parseInt(trimmed, 10);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        toast("error", "Daily limit must be a positive whole number, or leave empty for unlimited");
        const q = settings.publicDailySubmissionQuota;
        setQuotaInput(q != null && q > 0 ? String(q) : "");
        return;
      }
      next = parsed;
    }
    if (next === settings.publicDailySubmissionQuota) return;
    onSaveSettings({ settings: { ...settings, publicDailySubmissionQuota: next } });
  };

  if (publicState.error instanceof ApiError && publicState.error.status === 403) {
    return (
      <p role="alert" className="text-sm text-text-muted border border-border rounded-lg px-4 py-6 text-center">
        Your role does not let you see or change how this form is shared.
      </p>
    );
  }

  return (
    <section className="mb-6 border border-border rounded-lg p-4 bg-surface-2/20">
      <div className="flex items-center gap-2 mb-3">
        <Globe size={16} className="text-accent" />
        <h2 className="text-sm font-semibold text-text">Share / Publish public</h2>
      </div>
      <p className="text-xs text-text-muted mb-4">
        Allow anyone with the link to submit this form without signing in.
      </p>

      <div className="space-y-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <label className="text-sm text-text">Allow public submissions</label>
            {!isPublished && (
              <p className="text-[11px] text-text-muted mt-0.5">
                Publish the form to enable public submissions.
              </p>
            )}
            {enableError && (
              <p className="text-[11px] text-danger mt-0.5">{enableError}</p>
            )}
            {warnings.map((warning) => (
              <p key={warning} role="status" className="text-[11px] text-warning mt-0.5">{warning}</p>
            ))}
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={!!state?.enabled}
            disabled={!isPublished || toggling || publicState.isLoading}
            onClick={() => void handleToggle()}
            className={`relative w-10 h-5 rounded-full transition-colors shrink-0 ${
              state?.enabled ? "bg-accent" : "bg-border"
            } ${!isPublished ? "opacity-40 cursor-not-allowed" : ""}`}
          >
            <span
              className={`absolute top-0.5 left-0.5 w-4 h-4 rounded-full bg-white transition-transform ${
                state?.enabled ? "translate-x-5" : ""
              }`}
            />
          </button>
        </div>

        {state?.enabled && state.publicUrl && (
          <div className="border border-border rounded-lg p-3 bg-bg space-y-2">
            <div className="text-[10px] uppercase tracking-wide text-text-muted">Public URL</div>
            <div className="flex items-start gap-2">
              <code className="text-[11px] text-text break-all flex-1">{state.publicUrl}</code>
              <button
                type="button"
                aria-label="Copy link"
                onClick={handleCopy}
                className="text-text-muted hover:text-text shrink-0 p-1"
              >
                {copied ? <Check size={14} /> : <Copy size={14} />}
              </button>
            </div>
            <button
              type="button"
              onClick={() => void handleRotate()}
              disabled={rotatePublic.isPending}
              className="inline-flex items-center gap-1 text-[11px] text-accent hover:underline disabled:opacity-50"
            >
              {rotatePublic.isPending ? (
                <Loader2 size={11} className="animate-spin" />
              ) : (
                <RotateCcw size={11} />
              )}
              Rotate link
            </button>
          </div>
        )}

        <div>
          <label htmlFor="daily-quota" className="block text-xs font-medium text-text mb-1">
            Daily submission limit
          </label>
          <input
            id="daily-quota"
            type="number"
            min={1}
            step={1}
            value={quotaInput}
            onChange={(e) => setQuotaInput(e.target.value)}
            onBlur={handleQuotaBlur}
            placeholder="Unlimited"
            className="w-full max-w-xs text-xs bg-bg border border-border rounded px-2 py-1.5 text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
          <p className="text-[10px] text-text-muted mt-1">Leave empty for unlimited submissions per day.</p>
        </div>
      </div>
    </section>
  );
}
