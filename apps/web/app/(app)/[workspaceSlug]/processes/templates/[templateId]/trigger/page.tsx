"use client";

/**
 * Trigger an instance of a published form-process template.
 *
 * Multi-stage draft surface (feature 053) extended for multi-draft per template
 * (feature 054):
 *   - URL carries ?draftId=<id>; missing → bootstrap a fresh draft and replace URL
 *   - "Trigger instance" link → no draftId → mints a new one (existing drafts
 *     remain resumable from My Activities)
 *   - "Resume" link → ?draftId=<existing>
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { useParams, useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowLeft, Loader2, AlertCircle } from "lucide-react";
import type { DraftPayload, FormFieldDef } from "@axon/shared-types";
import { api, ApiError } from "../../../../../../../src/lib/api-client";
import { useFormProcessTemplate } from "../../../../../../../src/hooks/useFormProcess";
import { useWorkspaceBySlug } from "../../../../../../../src/hooks/useWorkspace";
import { useTriggerDraft } from "../../../../../../../src/hooks/useTriggerDraft";
import { DraftTriggerEditor } from "../../../../../../../src/components/form-process/draft/DraftTriggerEditor";
import { useCompanySlug } from "../../../../../../../src/hooks/useCompanySlug";

type Template = {
  id: string;
  name: string;
  nameAr?: string | null;
  status: "DRAFT" | "PUBLISHED" | "ARCHIVED";
  triggerFormId: string;
  triggerFormRef: string;
  nodes: Array<{
    ref: string;
    label: string;
    labelAr?: string | null;
    formId: string;
    nodeType?: "form" | "project_step" | "checklist";
    processTemplateId?: string | null;
    processChecklistId?: string | null;
    ownerResolver?: { type: string; roleKey?: string } | null;
    joinBehaviour?: "wait_all" | "wait_any";
    isTerminal?: boolean;
  }>;
  edges: Array<{
    fromRef: string;
    toRef: string;
    kind: "forward" | "skip" | "back";
    trigger: string;
    condition?: { conditions: Array<{ field: string; operator: string; value: unknown }>; logic?: string };
  }>;
};

type Form = {
  id: string;
  name: string;
  fields: Array<Record<string, unknown>>;
  layout: Array<Record<string, unknown>>;
};

type OptionItem = { value: string; label: string; labelAr?: string };
type OptionSource = { id: string; options: OptionItem[] | null };

export default function TriggerInstancePage() {
  const companySlug = useCompanySlug();
  const params = useParams<{ workspaceSlug: string; templateId: string }>();
  const router = useRouter();
  const searchParams = useSearchParams();
  const draftIdFromUrl = searchParams?.get("draftId") ?? null;
  const qc = useQueryClient();

  const { data: workspace } = useWorkspaceBySlug(params?.workspaceSlug);
  const { data: tplData, isLoading: tplLoading } = useFormProcessTemplate(params?.templateId);
  const template = tplData as Template | undefined;

  // Bootstrap: when there's no draftId in the URL and we have workspace + template loaded,
  // POST a fresh draft and replace the URL with ?draftId=<new>. Use a ref to avoid double-firing.
  const bootstrapped = useRef(false);
  const createDraftMutation = useMutation({
    mutationFn: () =>
      api.post<DraftPayload>(
        `/workspaces/${workspace!.id}/templates/${params!.templateId}/draft/new`,
      ),
  });

  useEffect(() => {
    if (draftIdFromUrl) return;
    if (!workspace?.id || !params?.templateId) return;
    if (bootstrapped.current) return;
    bootstrapped.current = true;
    createDraftMutation
      .mutateAsync()
      .then((d) => {
        router.replace(`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/processes/templates/${params.templateId}/trigger?draftId=${d.id}`);
      })
      .catch(() => {
        bootstrapped.current = false;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftIdFromUrl, workspace?.id, params?.templateId, params?.workspaceSlug]);

  // Forms referenced by template's *form* nodes only — project_step and
  // checklist nodes don't have a form, so we skip them. (An empty formId on
  // those nodes would otherwise 404 the parallel load and wipe formsByRef.)
  const formIds = useMemo(() => {
    if (!template) return [] as string[];
    return Array.from(
      new Set(
        template.nodes
          .filter((n) => (!n.nodeType || n.nodeType === "form") && !!n.formId)
          .map((n) => n.formId),
      ),
    );
  }, [template]);

  // Process templates referenced by project_step nodes — used to preview the
  // project that will be cloned + its owner/SLA in the trigger surface.
  const processTemplateIds = useMemo(() => {
    if (!template) return [] as string[];
    return Array.from(
      new Set(
        template.nodes
          .filter((n) => n.nodeType === "project_step" && !!n.processTemplateId)
          .map((n) => n.processTemplateId!),
      ),
    );
  }, [template]);

  const { data: processTemplates } = useQuery({
    queryKey: ["process-templates-for-trigger", processTemplateIds.sort().join(",")],
    queryFn: async () =>
      Promise.all(
        processTemplateIds.map((id) =>
          api.get<{
            id: string;
            slaHours: number;
            project: { id: string; name: string; slug: string };
            ownerTeam: { id: string; name: string; color: string | null };
            responsibleUser: { id: string; name: string | null; email: string };
          }>(`/process-templates/${id}`),
        ),
      ),
    enabled: processTemplateIds.length > 0,
  });

  // Checklist templates referenced by checklist nodes — used to preview the
  // tree of items + assignees in the trigger surface.
  const checklistIds = useMemo(() => {
    if (!template) return [] as string[];
    return Array.from(
      new Set(
        template.nodes
          .filter((n) => n.nodeType === "checklist" && !!n.processChecklistId)
          .map((n) => n.processChecklistId!),
      ),
    );
  }, [template]);

  const { data: checklistTemplates } = useQuery({
    queryKey: ["checklists-for-trigger", checklistIds.sort().join(",")],
    queryFn: async () =>
      Promise.all(
        checklistIds.map((id) =>
          api.get<{
            id: string;
            name: string;
            description: string | null;
            items: Array<{
              id: string;
              parentId: string | null;
              position: number;
              title: string;
              description: string | null;
              durationHours: number | null;
              assignee: { id: string; name: string | null; email: string } | null;
              outgoingDeps: { dependsOnId: string }[];
            }>;
          }>(`/process-checklists/${id}`),
        ),
      ),
    enabled: checklistIds.length > 0,
  });

  const { data: forms, isLoading: formsLoading } = useQuery({
    queryKey: ["forms-for-trigger", formIds.sort().join(",")],
    queryFn: async () => {
      const all = await Promise.all(formIds.map((id) => api.get<Form>(`/forms/${id}`)));
      return all;
    },
    enabled: formIds.length > 0,
  });

  const optionSourceIds = useMemo(() => {
    const ids = new Set<string>();
    for (const f of forms ?? []) {
      for (const field of (f.fields as Array<{ optionSourceId?: string }>) ?? []) {
        if (field.optionSourceId) ids.add(field.optionSourceId);
      }
    }
    return Array.from(ids);
  }, [forms]);

  const { data: optionSources } = useQuery({
    queryKey: ["option-sources-for-trigger", optionSourceIds.sort().join(",")],
    queryFn: async () =>
      Promise.all(optionSourceIds.map((id) => api.get<OptionSource>(`/option-sources/${id}`))),
    enabled: optionSourceIds.length > 0,
  });

  const formsByRef = useMemo(() => {
    const map = new Map<string, Form>();
    if (!template || !forms) return map;
    const formById = new Map((forms as Form[]).map((f) => [f.id, f]));
    const sourceById = new Map<string, OptionSource>();
    for (const s of optionSources ?? []) sourceById.set(s.id, s);
    for (const node of template.nodes) {
      const f = formById.get(node.formId);
      if (!f) continue;
      const resolvedFields = (f.fields as Array<FormFieldDef & { optionSourceId?: string; options?: string[] }>).map((fd) => {
        if (!fd.optionSourceId) return fd;
        const src = sourceById.get(fd.optionSourceId);
        const opts = (src?.options ?? []) as OptionItem[];
        return {
          ...fd,
          options: opts.map((o) => o.label || o.value),
        };
      });
      map.set(node.ref, { ...f, fields: resolvedFields as unknown as Form["fields"] });
    }
    return map;
  }, [template, forms, optionSources]);

  const processTemplatesByRef = useMemo(() => {
    const map = new Map<string, NonNullable<typeof processTemplates>[number]>();
    if (!template || !processTemplates) return map;
    const ptById = new Map(processTemplates.map((p) => [p.id, p]));
    for (const node of template.nodes) {
      if (node.nodeType !== "project_step" || !node.processTemplateId) continue;
      const pt = ptById.get(node.processTemplateId);
      if (pt) map.set(node.ref, pt);
    }
    return map;
  }, [template, processTemplates]);

  const checklistsByRef = useMemo(() => {
    const map = new Map<string, NonNullable<typeof checklistTemplates>[number]>();
    if (!template || !checklistTemplates) return map;
    const cById = new Map(checklistTemplates.map((c) => [c.id, c]));
    for (const node of template.nodes) {
      if (node.nodeType !== "checklist" || !node.processChecklistId) continue;
      const c = cById.get(node.processChecklistId);
      if (c) map.set(node.ref, c);
    }
    return map;
  }, [template, checklistTemplates]);

  // Draft state — keyed by URL draftId.
  const draft = useTriggerDraft(draftIdFromUrl ?? undefined);
  const [triggerRefusedFields, setTriggerRefusedFields] = useState<Set<string>>(new Set());

  const handleSubmit = async () => {
    try {
      const result = await draft.submitWithFlush();
      void qc.invalidateQueries({ queryKey: ["drafts"] });
      void qc.invalidateQueries({ queryKey: ["my-activities"] });
      router.push(`/${params!.workspaceSlug}/processes/instances/${result.instanceId}/process`);
    } catch (err) {
      // The sentence stands in the error row below; the fields it names are marked in the form.
      const details = err instanceof ApiError ? (err.details as { fields?: string[] } | undefined) : undefined;
      setTriggerRefusedFields(new Set(details?.fields ?? []));
    }
  };

  const handleDiscard = async () => {
    if (window.confirm("Discard this draft? This cannot be undone.")) {
      try {
        await draft.discard();
        router.push(`/${params!.workspaceSlug}/processes/my-activities`);
      } catch {
        /* error row below */
      }
    }
  };

  // ─── Loading + error states ────────────────────────────────

  const loading = tplLoading || formsLoading || (draftIdFromUrl ? draft.draftQuery.isLoading : createDraftMutation.isPending || !draftIdFromUrl);
  if (loading) {
    return (
      <div className="flex items-center justify-center p-12 text-text-muted">
        <Loader2 size={20} className="animate-spin" />
        <span className="ml-2 text-sm">
          {!draftIdFromUrl ? "Starting new draft…" : "Loading trigger surface…"}
        </span>
      </div>
    );
  }

  if (!template) {
    return (
      <div className="max-w-2xl mx-auto p-6 my-8 border border-danger/30 bg-danger/5 rounded">
        <h2 className="text-lg font-semibold mb-2 text-text">Template not found</h2>
      </div>
    );
  }

  if (template.status !== "PUBLISHED") {
    return (
      <div className="max-w-2xl mx-auto p-6 my-8">
        <Link
          href={`/${params?.workspaceSlug}/processes/templates/${params?.templateId}`}
          className="inline-flex items-center gap-1 text-sm text-text-muted hover:text-text mb-4"
        >
          <ArrowLeft size={14} /> Back to template
        </Link>
        <div className="border border-warning/30 bg-warning/5 rounded p-4">
          <div className="inline-flex items-center gap-2 text-warning font-medium">
            <AlertCircle size={16} /> Template is not PUBLISHED
          </div>
          <p className="text-sm text-text-muted mt-2">
            Status is <code>{template.status}</code>. Publish the template before triggering instances.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="bg-bg min-h-screen">
      <div className="max-w-4xl mx-auto px-6 py-3 border-b border-border">
        <Link
          href={`/${params?.workspaceSlug}/processes/templates/${params?.templateId}`}
          className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
        >
          <ArrowLeft size={12} /> Back to template
        </Link>
      </div>
      <DraftTriggerEditor
        workspaceId={workspace!.id}
        templateId={template.id}
        templateName={template.name}
        templateNameAr={template.nameAr ?? null}
        triggerFormRef={template.triggerFormRef}
        nodes={template.nodes}
        edges={template.edges}
        formsByRef={formsByRef}
        processTemplatesByRef={processTemplatesByRef}
        checklistsByRef={checklistsByRef}
        initialDraft={draft.draftQuery.data ?? null}
        values={draft.localValues}
        dirtyCount={draft.dirtyCount}
        coEditors={draft.coEditors}
        typingByField={draft.typingByField}
        onFieldChange={(stageRef, fieldKey, value, pickedExtra, fields) => {
          if (stageRef === template.triggerFormRef) {
            setTriggerRefusedFields((prev) => {
              if (!prev.has(fieldKey)) return prev;
              const next = new Set(prev);
              next.delete(fieldKey);
              return next;
            });
          }
          draft.setFieldValue(stageRef, fieldKey, value, pickedExtra, fields);
          draft.emitTyping(stageRef, fieldKey);
        }}
        triggerRefusedFields={triggerRefusedFields}
        onFocusField={draft.setFocusedField}
        onManualSave={draft.manualSave}
        onSubmit={handleSubmit}
        onDiscard={handleDiscard}
        saving={draft.patchMutation.isPending}
        submitting={draft.submitMutation.isPending}
      />
      {(draft.submitMutation.isError || draft.patchMutation.isError) && (
        <div className="max-w-4xl mx-auto px-6 py-2">
          <div role="alert" className="text-xs text-danger border border-danger/30 bg-danger/5 rounded p-2">
            {((draft.submitMutation.error ?? draft.patchMutation.error) as Error)?.message ?? "Operation failed."}
          </div>
        </div>
      )}
    </div>
  );
}
