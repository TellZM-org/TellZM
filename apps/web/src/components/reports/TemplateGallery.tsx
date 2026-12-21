"use client";

import { useRouter, useParams } from "next/navigation";
import { LayoutTemplate, Star, Trash2 } from "lucide-react";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "../../lib/api-client";
import { useMyCapabilities } from "../../hooks/useCapabilities";
import { useMe, useWorkspaceMembers } from "../../hooks/useWorkspace";

type Template = {
  id: string;
  name: string;
  description: string | null;
  category: string | null;
  isSystem: boolean;
  createdBy: { id: string; name: string | null; email: string } | null;
};

export function TemplateGallery({ workspaceId }: { workspaceId: string }) {
  const params = useParams<{ workspaceSlug: string }>();
  const router = useRouter();
  const qc = useQueryClient();
  // "Use this template" makes a report: it needs the right to create reports, as on the server.
  // Deleting a workspace template is for an owner or admin with the right to manage reports.
  const caps = useMyCapabilities(workspaceId || undefined);
  const mayUse = caps.hasCapability("create_reports");
  const { data: me } = useMe();
  const { data: members } = useWorkspaceMembers(workspaceId || undefined);
  const myRole = members?.find((m) => m.userId === me?.id)?.role;
  const mayDelete = caps.hasCapability("manage_reports") && (myRole === "OWNER" || myRole === "ADMIN");

  const { data: templates, isLoading } = useQuery({
    queryKey: ["reportTemplates", workspaceId],
    queryFn: () => api.get<Template[]>(`/workspaces/${workspaceId}/report-templates`),
    enabled: !!workspaceId,
  });

  const instantiate = useMutation({
    mutationFn: ({ templateId, name }: { templateId: string; name?: string }) =>
      api.post<{ reportId: string }>(
        `/workspaces/${workspaceId}/report-templates/${templateId}/instantiate`,
        name ? { name } : undefined,
      ),
    onSuccess: (data) => {
      void qc.invalidateQueries({ queryKey: ["reports", workspaceId] });
      router.push(`/${params!.workspaceSlug}/reports/${data.reportId}`);
    },
  });

  const deleteTpl = useMutation({
    mutationFn: (templateId: string) =>
      api.delete(`/workspaces/${workspaceId}/report-templates/${templateId}`),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ["reportTemplates", workspaceId] }); },
  });

  if (isLoading) {
    return (
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        {Array.from({ length: 3 }).map((_, i) => (
          <div key={i} className="h-36 bg-surface-2 rounded-lg animate-pulse" />
        ))}
      </div>
    );
  }

  const systemTpls = templates?.filter((t) => t.isSystem) ?? [];
  const workspaceTpls = templates?.filter((t) => !t.isSystem) ?? [];

  return (
    <div className="space-y-6">
      {(instantiate.isError || deleteTpl.isError) && (
        <p role="alert" className="text-sm text-danger">
          {(() => {
            const err = instantiate.error ?? deleteTpl.error;
            return err instanceof ApiError ? err.message : "That did not work. Try again.";
          })()}
        </p>
      )}
      {systemTpls.length > 0 && (
        <section>
          <h2 className="text-xs font-semibold text-text-muted uppercase tracking-wide mb-3 flex items-center gap-1.5">
            <Star size={11} /> System templates
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {systemTpls.map((tpl) => (
              <TemplateCard
                key={tpl.id}
                template={tpl}
                onUse={mayUse ? () => instantiate.mutate({ templateId: tpl.id }) : undefined}
                isInstantiating={instantiate.isPending}
              />
            ))}
          </div>
        </section>
      )}

      {workspaceTpls.length > 0 && (
        <section>
          <h2 className="text-xs font-semibold text-text-muted uppercase tracking-wide mb-3 flex items-center gap-1.5">
            <LayoutTemplate size={11} /> Workspace templates
          </h2>
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {workspaceTpls.map((tpl) => (
              <TemplateCard
                key={tpl.id}
                template={tpl}
                onUse={mayUse ? () => instantiate.mutate({ templateId: tpl.id }) : undefined}
                onDelete={mayDelete ? () => {
                  if (confirm(`Delete template "${tpl.name}"?`)) deleteTpl.mutate(tpl.id);
                } : undefined}
                isInstantiating={instantiate.isPending}
              />
            ))}
          </div>
        </section>
      )}

      {!templates?.length && (
        <div className="text-center py-12 text-sm text-text-muted">
          No templates available yet. System templates will appear once the API seeds them on first load.
        </div>
      )}
    </div>
  );
}

function TemplateCard({
  template,
  onUse,
  onDelete,
  isInstantiating,
}: {
  template: Template;
  onUse?: () => void;
  onDelete?: () => void;
  isInstantiating: boolean;
}) {
  return (
    <div className="border border-border rounded-lg bg-surface p-4 flex flex-col">
      <div className="flex items-start justify-between mb-2">
        <div>
          <h3 className="text-sm font-medium text-text">{template.name}</h3>
          {template.category && (
            <span className="text-[9px] uppercase tracking-wide text-text-muted bg-surface-2 px-1.5 py-0.5 rounded mt-1 inline-block">
              {template.category}
            </span>
          )}
        </div>
        {template.isSystem && <Star size={12} className="text-warning shrink-0" />}
      </div>
      {template.description && (
        <p className="text-xs text-text-muted mb-3 flex-1">{template.description}</p>
      )}
      <div className="flex items-center gap-2 mt-auto">
        {onUse && (
          <button
            type="button"
            onClick={onUse}
            disabled={isInstantiating}
            className="flex-1 px-3 py-1.5 text-xs bg-accent text-white rounded hover:bg-accent-hover disabled:opacity-50"
          >
            {isInstantiating ? "Creating…" : "Use this template"}
          </button>
        )}
        {onDelete && (
          <button
            type="button"
            aria-label={`Delete template ${template.name}`}
            onClick={onDelete}
            className="p-1.5 text-text-muted hover:text-danger rounded"
          >
            <Trash2 size={12} />
          </button>
        )}
      </div>
    </div>
  );
}
