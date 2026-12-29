"use client";

import { useState } from "react";
import { useParams, useRouter } from "next/navigation";
import Link from "next/link";
import { Plus, ClipboardList, Trash2, FileText, MoreHorizontal, List } from "lucide-react";
import { useMe, useWorkspaceBySlug } from "../../../../src/hooks/useWorkspace";
import { useMyCapabilities } from "../../../../src/hooks/useCapabilities";
import { useForms, useCreateForm, useDeleteForm } from "../../../../src/hooks/useForms";
import type { FormFieldType } from "@axon/shared-types";
import { withAccess } from "../../../../src/components/access/withAccess";

type FormSummary = {
  createdById?: string | null;
  id: string;
  name: string;
  description?: string;
  icon?: string;
  tableName: string;
  submissionCount: number;
  linkCount: number;
  updatedAt: string;
};

function FormsPage() {
  const params = useParams();
  const router = useRouter();
  const { data: ws } = useWorkspaceBySlug(params?.workspaceSlug as string);
  const caps = useMyCapabilities(ws?.id);
  const { data: me } = useMe();
  const { data: rawForms } = useForms(ws?.id);
  const createForm = useCreateForm(ws?.id ?? "");
  const deleteForm = useDeleteForm(ws?.id ?? "");
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [creating, setCreating] = useState(false);

  const forms = (rawForms as FormSummary[] | undefined) ?? [];

  const handleDelete = (form: FormSummary) => {
    const message =
      `Delete "${form.name}"?\n\n` +
      "The form will leave this list. Responses already collected stay in the linked table. " +
      "The program offers no way to bring the form back.";
    if (!window.confirm(message)) return;
    deleteForm.mutate(form.id);
  };

  const handleCreate = async () => {
    if (!newName.trim() || creating) return;
    setCreating(true);
    try {
      const defaultFields: { key: string; type: FormFieldType; label: string; required: boolean }[] = [
        { key: "name", type: "text", label: "Name", required: true },
        { key: "email", type: "email", label: "Email", required: true },
        { key: "message", type: "textarea", label: "Message", required: false },
      ];
      const result = await createForm.mutateAsync({
        name: newName.trim(),
        fields: defaultFields,
        settings: { submitLabel: "Submit", successMessage: "Thank you for your submission!" },
      });
      const data = result as { formId: string };
      router.push(`/${params?.workspaceSlug}/forms/${data.formId}`);
    } finally {
      setCreating(false);
      setShowCreate(false);
      setNewName("");
    }
  };

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-5xl mx-auto px-6 py-8">
        <div className="flex items-center justify-between mb-6">
          <div>
            <h1 className="text-xl font-semibold text-text">Forms</h1>
            <p className="text-sm text-text-muted mt-1">Create forms and collect data into tables</p>
          </div>
          <div className="flex items-center gap-2">
            <Link href={`/${params?.workspaceSlug}/forms/option-sources`}
              className="flex items-center gap-1.5 px-3 py-2 text-sm text-text-muted hover:text-text border border-border rounded-lg hover:bg-surface-2">
              <List size={14} /> Option Sources
            </Link>
            {caps.hasCapability("create_forms") && (
              <button
                type="button"
                onClick={() => setShowCreate(true)}
                className="flex items-center gap-2 px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover"
              >
                <Plus size={16} /> New Form
              </button>
            )}
          </div>
        </div>

        {/* Create modal */}
        {showCreate && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40">
            <div className="bg-surface rounded-lg border border-border shadow-xl w-[420px] p-5">
              <h2 className="text-sm font-semibold text-text mb-3">Create New Form</h2>
              <input
                type="text"
                value={newName}
                onChange={e => setNewName(e.target.value)}
                placeholder="Form name..."
                autoFocus
                onKeyDown={e => e.key === "Enter" && handleCreate()}
                className="w-full px-3 py-2 text-sm bg-bg border border-border rounded-lg text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
              />
              <p className="text-[10px] text-text-muted mt-2">A data table will be created automatically to store responses.</p>
              <div className="flex justify-end gap-2 mt-4">
                <button type="button" onClick={() => { setShowCreate(false); setNewName(""); }}
                  className="text-sm px-3 py-1.5 rounded text-text-muted hover:text-text hover:bg-surface-2">Cancel</button>
                <button type="button" onClick={handleCreate} disabled={!newName.trim() || creating}
                  className="text-sm px-4 py-1.5 rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50">
                  {creating ? "Creating..." : "Create"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Forms list */}
        {forms.length === 0 ? (
          <div className="text-center py-16 border border-dashed border-border rounded-xl">
            <ClipboardList size={32} className="text-text-muted mx-auto mb-3" />
            <p className="text-sm text-text-muted mb-1">No forms yet</p>
            <p className="text-xs text-text-muted">Create a form to start collecting data from pages, projects, routines, and more.</p>
          </div>
        ) : (
          <div className="grid gap-3">
            {forms.map(form => (
              <div
                key={form.id}
                className="flex items-center gap-4 px-4 py-3 bg-surface border border-border rounded-lg hover:border-accent/30 hover:bg-surface-2/30 transition-colors group"
              >
                <Link
                  href={`/${params?.workspaceSlug}/forms/${form.id}`}
                  className="flex items-center gap-4 flex-1 min-w-0 text-left no-underline"
                >
                  <div className="w-9 h-9 rounded-lg bg-accent/10 flex items-center justify-center flex-shrink-0">
                    <ClipboardList size={18} className="text-accent" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <div className="text-sm font-medium text-text">{form.name}</div>
                    {form.description && <div className="text-xs text-text-muted truncate mt-0.5">{form.description}</div>}
                  </div>
                  <div className="flex items-center gap-4 text-xs text-text-muted flex-shrink-0">
                    <span>{form.submissionCount} response{form.submissionCount !== 1 ? "s" : ""}</span>
                    <span>{form.linkCount} link{form.linkCount !== 1 ? "s" : ""}</span>
                    <span>→ {form.tableName}</span>
                  </div>
                </Link>
                {caps.mayChange("delete_forms", form.createdById, me?.id) && (
                <button
                  type="button"
                  aria-label={`Delete form ${form.name}`}
                  onClick={() => handleDelete(form)}
                  className="p-1.5 rounded opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 text-text-muted hover:text-danger hover:bg-surface-2"
                >
                  <Trash2 size={14} />
                </button>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export default withAccess({ capability: "view_forms" }, FormsPage);
