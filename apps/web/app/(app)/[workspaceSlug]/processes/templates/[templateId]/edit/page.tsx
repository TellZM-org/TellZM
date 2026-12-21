"use client";

import { useParams } from "next/navigation";
import Link from "next/link";
import { Loader2, Lock, ArrowLeft } from "lucide-react";
import { useFormProcessTemplate } from "../../../../../../../src/hooks/useFormProcess";
import { useMayChange } from "../../../../../../../src/hooks/useCapabilities";
import { FormProcessEditor, type EditableTemplate } from "../../../../../../../src/components/form-process/editor/FormProcessEditor";

export default function FormProcessTemplateEditPage() {
  const params = useParams<{ workspaceSlug: string; templateId: string }>();
  const { data: tpl, isLoading } = useFormProcessTemplate(params?.templateId);
  // The same rule as the template page's Edit button: edit_processes, of this maker's processes.
  const maker = tpl as { workspaceId?: string; createdById?: string | null } | undefined;
  const mayEdit = useMayChange(maker?.workspaceId, "edit_processes", maker?.createdById);

  if (isLoading) {
    return (
      <div className="h-full flex items-center justify-center text-text-muted text-sm">
        <Loader2 size={18} className="animate-spin mr-2" /> Loading template…
      </div>
    );
  }
  if (!tpl) {
    return <div className="p-6 text-sm text-danger">Template not found.</div>;
  }
  const t = tpl as EditableTemplate;
  if (!mayEdit) {
    return (
      <div className="p-6 max-w-xl text-sm text-text">
        <p className="mb-3">You can view this process. Your role does not let you change it.</p>
        <Link
          href={`/${params?.workspaceSlug}/processes/templates/${params?.templateId}`}
          className="inline-flex items-center gap-1 text-accent hover:text-accent-hover"
        >
          <ArrowLeft size={12} /> Back to the process
        </Link>
      </div>
    );
  }

  // Edit-in-place is now allowed on any status. Each save bumps the template's
  // version; in-flight and completed instances are isolated via their
  // nodesSnapshot/edgesSnapshot frozen at trigger time.
  return (
    <div className="h-screen w-full">
      {t.status !== "DRAFT" && (
        <div className="bg-warning/10 border-b border-warning/30 text-text px-4 py-2 text-xs flex items-center gap-2">
          <Lock size={12} className="text-warning" />
          Editing a <strong className="text-warning">{t.status.toLowerCase()}</strong> template — saving creates a
          new version. In-flight instances continue with their frozen snapshot;
          new triggers use the latest version.
          <Link
            href={`/${params?.workspaceSlug}/processes/templates/${params?.templateId}`}
            className="ml-auto inline-flex items-center gap-1 text-text-muted hover:text-text"
          >
            <ArrowLeft size={12} /> Back
          </Link>
        </div>
      )}
      <FormProcessEditor template={t} workspaceSlug={params?.workspaceSlug ?? ""} />
    </div>
  );
}
