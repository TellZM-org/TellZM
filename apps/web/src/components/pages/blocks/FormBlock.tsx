"use client";

import { useState, useCallback } from "react";
import {
  DndContext,
  closestCenter,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import type { DragEndEvent } from "@dnd-kit/core";
import {
  SortableContext,
  verticalListSortingStrategy,
  useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Loader2, CheckCircle, AlertCircle, ClipboardList, Settings,
  Plus, Trash2, GripVertical, Download, Link2, Unlink,
} from "lucide-react";
import {
  answerText,
  csvCell,
  type FormBlockProps,
  type FormFieldDef,
  type FormFieldType,
} from "@axon/shared-types";
import { AnswerCell } from "../../forms/AnswerCell";
import { FormConfigPanel } from "../embed/FormConfigPanel";
import { useSubmitForm, useFormSubmissions, useDeleteSubmission } from "../../../hooks/useFormSubmissions";
import { useFillRefusal, useForm, useSubmitStandaloneForm, useForms } from "../../../hooks/useForms";
import { FormRenderer } from "../../forms/FormRenderer";
import { useQuery } from "@tanstack/react-query";
import { api, errorText } from "../../../lib/api-client";
import { usePathname } from "next/navigation";
import { parseRoute } from "../../../lib/route-segments";

type Props = {
  blockId: string;
  pageId: string;
  props: FormBlockProps & { formId?: string };
  onPropsChange?: (newProps: Partial<FormBlockProps & { formId?: string }>) => void;
  isEditor?: boolean;
  /**
   * A form inside a column or a toggle of the page document. It has no row of
   * its own, so its submissions have nowhere to go: no Submit and no responses.
   */
  nested?: boolean;
  /**
   * The form's settings are not yet stored (spec 079 T095). A submission is
   * checked against the stored row, so Submit waits, labelled "Saving…",
   * until the save that carries them has answered.
   */
  unsaved?: boolean;
};

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const URL_RE = /^https?:\/\/.+/;
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

const FIELD_TYPES: { value: FormFieldType; label: string }[] = [
  { value: "text", label: "Text" },
  { value: "textarea", label: "Long text" },
  { value: "number", label: "Number" },
  { value: "email", label: "Email" },
  { value: "date", label: "Date" },
  { value: "url", label: "URL" },
  { value: "phone", label: "Phone" },
  { value: "select", label: "Select" },
  { value: "multi_select", label: "Multi select" },
  { value: "checkbox", label: "Checkbox" },
];

export default function FormBlock({ blockId, pageId, props, onPropsChange, isEditor, nested, unsaved }: Props) {
  // If linked to a standalone form, render that instead
  if (props.formId) {
    return (
      <StandaloneFormEmbed
        formId={props.formId}
        pageId={pageId}
        isEditor={isEditor}
        onUnlink={() => onPropsChange?.({ formId: undefined })}
      />
    );
  }

  return (
    <InlineFormBlock
      blockId={blockId}
      pageId={pageId}
      props={props}
      onPropsChange={onPropsChange}
      isEditor={isEditor}
      nested={nested}
      unsaved={unsaved}
    />
  );
}

// ─── Standalone Form Embed ──────────────────────────────────

function StandaloneFormEmbed({
  formId,
  pageId,
  isEditor,
  onUnlink,
}: {
  formId: string;
  pageId: string;
  isEditor?: boolean;
  onUnlink: () => void;
}) {
  const { data: formData, isLoading } = useForm(formId);
  const submitMutation = useSubmitStandaloneForm(formId);
  const refused = useFillRefusal(formData as { workspaceId?: string; status?: string } | undefined);

  if (isLoading) {
    return (
      <div className="border border-border rounded-xl bg-surface p-8 flex items-center justify-center">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  const form = formData as any;
  if (!form) {
    return (
      <div className="border border-dashed border-danger/30 rounded-xl p-6 bg-surface text-center">
        <AlertCircle size={20} className="text-danger mx-auto mb-2" />
        <p className="text-sm text-text-muted">Linked form not found or deleted</p>
        {isEditor && (
          <button type="button" onClick={onUnlink}
            className="mt-2 text-xs text-accent hover:text-accent-hover flex items-center gap-1 mx-auto">
            <Unlink size={12} /> Unlink
          </button>
        )}
      </div>
    );
  }

  const handleSubmit = async (values: Record<string, unknown>) => {
    await submitMutation.mutateAsync({
      values,
      source: { type: "page", entityId: pageId, entityName: "" },
    });
  };

  return (
    <div className="border border-border rounded-xl bg-surface overflow-hidden">
      {/* Editor toolbar */}
      {isEditor && (
        <div className="flex items-center gap-2 px-4 py-2 bg-surface-2/50 border-b border-border">
          <Link2 size={12} className="text-accent" />
          <span className="text-xs text-text-muted flex-1">
            Linked to: <strong className="text-text">{form.name}</strong>
            {form.status !== "published" && (
              <span className="ml-1.5 px-1.5 py-0.5 text-[10px] bg-warning/10 text-warning rounded">
                {form.status}
              </span>
            )}
          </span>
          <button type="button" onClick={onUnlink}
            className="text-xs text-text-muted hover:text-danger flex items-center gap-1">
            <Unlink size={11} /> Unlink
          </button>
        </div>
      )}

      {/* Render the full standalone form */}
      <div className="p-1">
        {refused !== undefined && <p role="note" className="px-4 pt-3 text-xs text-text-muted">{refused}</p>}
        <FormRenderer
          submitDisabled={refused !== undefined}
          fields={(form.fields ?? []) as FormFieldDef[]}
          layout={(form.layout ?? []) as any[]}
          settings={form.settings ?? {}}
          onSubmit={handleSubmit}
        />
      </div>
    </div>
  );
}

// ─── Form Picker (for editor to link a standalone form) ─────

function FormPicker({
  onSelect,
  onClose,
}: {
  onSelect: (formId: string) => void;
  onClose: () => void;
}) {
  const pathname = usePathname();
  const workspaceSlug = parseRoute(pathname).workspaceSlug;

  // Resolve workspace ID from slug
  const { data: workspaces } = useQuery({
    queryKey: ["workspaces"],
    queryFn: () => api.get<{ id: string; slug: string }[]>("/workspaces"),
    enabled: !!workspaceSlug,
  });
  const workspaceId = (workspaces as { id: string; slug: string }[] | undefined)?.find(w => w.slug === workspaceSlug)?.id;

  const { data, isLoading } = useForms(workspaceId);
  const forms = (data ?? []) as { id: string; name: string; status: string; submissionCount: number }[];

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div className="bg-surface border border-border rounded-xl w-full max-w-md shadow-xl" onClick={e => e.stopPropagation()}>
        <div className="px-4 py-3 border-b border-border">
          <h3 className="text-sm font-medium text-text">Link a Standalone Form</h3>
          <p className="text-xs text-text-muted mt-0.5">Select a form to embed on this page</p>
        </div>
        <div className="p-2 max-h-[300px] overflow-y-auto">
          {isLoading && (
            <div className="flex items-center justify-center py-6">
              <Loader2 size={16} className="animate-spin text-text-muted" />
            </div>
          )}
          {!isLoading && forms.length === 0 && (
            <p className="text-xs text-text-muted text-center py-6">No forms in this workspace. Create one from the Forms page first.</p>
          )}
          {forms.map(f => (
            <button
              key={f.id}
              type="button"
              onClick={() => onSelect(f.id)}
              className="w-full flex items-center gap-3 px-3 py-2.5 rounded-lg hover:bg-surface-2 text-left"
            >
              <ClipboardList size={16} className="text-accent shrink-0" />
              <div className="flex-1 min-w-0">
                <div className="text-sm text-text truncate">{f.name}</div>
                <div className="text-[10px] text-text-muted">
                  {f.submissionCount} submission{f.submissionCount !== 1 ? "s" : ""}
                  {f.status !== "published" && (
                    <span className="ml-1.5 px-1 py-0.5 bg-warning/10 text-warning rounded">{f.status}</span>
                  )}
                </div>
              </div>
            </button>
          ))}
        </div>
        <div className="px-4 py-3 border-t border-border">
          <button type="button" onClick={onClose} className="text-xs text-text-muted hover:text-text">Cancel</button>
        </div>
      </div>
    </div>
  );
}

// ─── Inline Form Block (legacy / page-level forms) ──────────

function InlineFormBlock({ blockId, pageId, props, onPropsChange, isEditor, nested, unsaved = false }: Props) {
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [status, setStatus] = useState<"idle" | "loading" | "success" | "error">("idle");
  const [submitError, setSubmitError] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [showConfig, setShowConfig] = useState(false);
  const [showFormPicker, setShowFormPicker] = useState(false);
  const [activeTab, setActiveTab] = useState<"form" | "responses">("form");
  const submitMutation = useSubmitForm(pageId, blockId);

  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));

  const updateFields = useCallback((newFields: FormFieldDef[]) => {
    onPropsChange?.({ fields: newFields });
  }, [onPropsChange]);

  const handleChange = (key: string, value: unknown) => {
    setValues(prev => ({ ...prev, [key]: value }));
    setErrors(prev => { const n = { ...prev }; delete n[key]; return n; });
  };

  const handleMultiSelectToggle = (key: string, option: string) => {
    const current = (values[key] as string[] | undefined) ?? [];
    const next = current.includes(option)
      ? current.filter(o => o !== option)
      : [...current, option];
    handleChange(key, next);
  };

  const handleSubmit = async () => {
    if (nested || unsaved) return;
    const newErrors: Record<string, string> = {};
    for (const field of props.fields) {
      const v = values[field.key];
      if (field.required && (v === undefined || v === "" || (Array.isArray(v) && v.length === 0))) {
        newErrors[field.key] = `${field.label} is required`;
      }
      if (field.type === "email" && v && typeof v === "string" && !EMAIL_RE.test(v)) {
        newErrors[field.key] = "Invalid email format";
      }
      if (field.type === "url" && v && typeof v === "string" && !URL_RE.test(v)) {
        newErrors[field.key] = "Must start with http:// or https://";
      }
    }
    if (Object.keys(newErrors).length > 0) {
      setErrors(newErrors);
      return;
    }

    setStatus("loading");
    try {
      await submitMutation.mutateAsync(values);
      setStatus("success");
      setValues({});
    } catch (err) {
      setSubmitError(errorText(err, "Submission failed. Please try again."));
      setStatus("error");
    }
  };

  const handleFieldDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = props.fields.findIndex(f => f.key === active.id);
    const newIdx = props.fields.findIndex(f => f.key === over.id);
    if (oldIdx < 0 || newIdx < 0) return;
    const reordered = [...props.fields];
    const [removed] = reordered.splice(oldIdx, 1);
    reordered.splice(newIdx, 0, removed!);
    updateFields(reordered);
  };

  const addField = () => {
    const n = props.fields.length + 1;
    const newField: FormFieldDef = {
      key: `field_${n}_${Date.now()}`,
      type: "text",
      label: `Field ${n}`,
      required: false,
    };
    updateFields([...props.fields, newField]);
  };

  const updateField = (key: string, patch: Partial<FormFieldDef>) => {
    updateFields(props.fields.map(f => f.key === key ? { ...f, ...patch } : f));
  };

  const removeField = (key: string) => {
    updateFields(props.fields.filter(f => f.key !== key));
  };

  if (status === "success") {
    return (
      <div className="flex flex-col items-center gap-2 py-8 px-4 border border-success/20 bg-success/5 rounded-xl">
        <CheckCircle size={24} className="text-success" />
        <p className="text-sm text-text">{props.successMessage || "Submitted successfully!"}</p>
        <button type="button" onClick={() => setStatus("idle")} className="text-xs text-accent hover:underline mt-2">
          Submit another
        </button>
      </div>
    );
  }

  // Unconfigured state — offer to link a standalone form or create inline
  if (!props.targetId && !props.fields?.length) {
    return (
      <div className="border border-dashed border-border rounded-xl p-6 bg-surface text-center">
        <ClipboardList size={24} className="text-text-muted mx-auto mb-2" />
        <p className="text-sm text-text-muted mb-3">
          {isEditor ? "Embed a form on this page" : "Form not yet configured"}
        </p>
        {isEditor && (
          <div className="flex flex-col gap-2 items-center">
            <button type="button" onClick={() => setShowFormPicker(true)}
              className="px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover flex items-center gap-2">
              <Link2 size={14} /> Link Standalone Form
            </button>
            <span className="text-[10px] text-text-muted">or</span>
            <button type="button" onClick={() => setShowConfig(true)}
              className="px-4 py-2 text-sm border border-border text-text rounded-lg hover:bg-surface-2">
              Create Inline Form
            </button>
            {showFormPicker && (
              <FormPicker
                onSelect={(formId) => { onPropsChange?.({ formId } as any); setShowFormPicker(false); }}
                onClose={() => setShowFormPicker(false)}
              />
            )}
            {showConfig && (
              <FormConfigPanel
                onSave={(config) => {
                  onPropsChange?.({
                    targetType: config.targetType as FormBlockProps["targetType"],
                    targetId: config.targetId,
                    fields: config.fields as FormBlockProps["fields"],
                    fieldMappings: config.fieldMappings as FormBlockProps["fieldMappings"],
                  });
                  setShowConfig(false);
                }}
                onClose={() => setShowConfig(false)}
              />
            )}
          </div>
        )}
      </div>
    );
  }

  const inputClass = "w-full px-3 py-2 text-sm bg-bg border border-border rounded-lg text-text placeholder:text-text-muted focus:outline-none focus:border-accent";

  return (
    <div className="border border-border rounded-xl bg-surface">
      {/* Title + Description */}
      <div className="px-5 pt-5">
        {isEditor ? (
          <>
            <input
              type="text"
              value={props.title ?? ""}
              onChange={e => onPropsChange?.({ title: e.target.value })}
              placeholder="Form title"
              className="text-base font-semibold text-text bg-transparent w-full focus:outline-none placeholder:text-text-muted"
            />
            <input
              type="text"
              value={props.description ?? ""}
              onChange={e => onPropsChange?.({ description: e.target.value })}
              placeholder="Optional description"
              className="text-xs text-text-muted bg-transparent w-full focus:outline-none mt-1 placeholder:text-text-muted"
            />
          </>
        ) : (
          <>
            {props.title && <h3 className="text-base font-semibold text-text">{props.title}</h3>}
            {props.description && <p className="text-xs text-text-muted mt-1">{props.description}</p>}
          </>
        )}
      </div>

      {/* Editor toolbar with tabs */}
      {isEditor && (
        <div className="flex items-center gap-2 px-5 mt-3 pb-3 border-b border-border">
          <button type="button" onClick={() => setActiveTab("form")}
            className={`text-xs font-medium px-2 py-1 rounded ${activeTab === "form" ? "bg-accent/10 text-accent" : "text-text-muted hover:text-text"}`}>
            Form
          </button>
          {!nested && (
            <button type="button" onClick={() => setActiveTab("responses")}
              className={`text-xs font-medium px-2 py-1 rounded ${activeTab === "responses" ? "bg-accent/10 text-accent" : "text-text-muted hover:text-text"}`}>
              Responses
            </button>
          )}
          <div className="ml-auto flex items-center gap-1">
            <button type="button" onClick={() => setShowFormPicker(true)}
              className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover px-2 py-1 rounded hover:bg-surface-2">
              <Link2 size={12} /> Link Form
            </button>
            <button type="button" onClick={() => setShowConfig(true)}
              className="flex items-center gap-1 text-xs text-text-muted hover:text-text px-2 py-1 rounded hover:bg-surface-2">
              <Settings size={12} /> Configure
            </button>
          </div>
        </div>
      )}

      {showFormPicker && (
        <FormPicker
          onSelect={(formId) => { onPropsChange?.({ formId } as any); setShowFormPicker(false); }}
          onClose={() => setShowFormPicker(false)}
        />
      )}

      {showConfig && (
        <FormConfigPanel
          currentTarget={props.targetId ? { tableId: props.targetId, fieldMappings: (props.fieldMappings as { formFieldKey: string; targetFieldId: string }[]) ?? [] } : undefined}
          onSave={(config) => {
            onPropsChange?.({
              targetType: config.targetType as FormBlockProps["targetType"],
              targetId: config.targetId,
              fields: config.fields as FormBlockProps["fields"],
              fieldMappings: config.fieldMappings as FormBlockProps["fieldMappings"],
            });
            setShowConfig(false);
          }}
          onClose={() => setShowConfig(false)}
        />
      )}

      <div className="px-5 py-4">
        {activeTab === "responses" && isEditor && !nested ? (
          <ResponsesTable pageId={pageId} blockId={blockId} fields={props.fields} formTitle={props.title} />
        ) : isEditor ? (
          /* ─── Inline Field Builder (Edit Mode) ─── */
          <div>
            <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleFieldDragEnd}>
              <SortableContext items={props.fields.map(f => f.key)} strategy={verticalListSortingStrategy}>
                <div className="space-y-3">
                  {props.fields.map(field => (
                    <SortableFieldEditor
                      key={field.key}
                      field={field}
                      onUpdate={(patch) => updateField(field.key, patch)}
                      onRemove={() => removeField(field.key)}
                    />
                  ))}
                </div>
              </SortableContext>
            </DndContext>
            <button type="button" onClick={addField}
              className="flex items-center gap-1.5 mt-3 px-3 py-2 text-xs text-accent hover:text-accent-hover border border-dashed border-border rounded-lg hover:border-accent/50 w-full justify-center">
              <Plus size={14} /> Add field
            </button>
          </div>
        ) : (
          /* ─── Submittable Form (View Mode) ─── */
          <div>
            <div className="space-y-4">
              {props.fields.map(field => (
                <div key={field.key}>
                  <label className="block text-xs font-medium text-text mb-1">
                    {field.label}
                    {field.required && <span className="text-danger ml-1">*</span>}
                  </label>
                  {renderField(field, values, handleChange, handleMultiSelectToggle, inputClass)}
                  {errors[field.key] && <p className="text-xs text-danger mt-1">{errors[field.key]}</p>}
                </div>
              ))}
            </div>

            {status === "error" && (
              <div className="flex items-center gap-2 mt-4 px-3 py-2 bg-danger/10 border border-danger/20 rounded-lg">
                <AlertCircle size={14} className="text-danger" />
                <span role="alert" className="text-xs text-danger">{submitError}</span>
              </div>
            )}

            {nested ? (
              <p className="mt-4 text-xs text-text-muted">This form works when it is a block of its own.</p>
            ) : (
              <button type="button" onClick={handleSubmit} disabled={status === "loading" || unsaved}
                className="flex items-center justify-center gap-2 w-full mt-4 px-4 py-2.5 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50">
                {status === "loading" && <Loader2 size={14} className="animate-spin" />}
                {unsaved ? "Saving…" : props.submitLabel || "Submit"}
              </button>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

// ─── Sortable Field Editor ────────────────────────────────────

function SortableFieldEditor({
  field,
  onUpdate,
  onRemove,
}: {
  field: FormFieldDef;
  onUpdate: (patch: Partial<FormFieldDef>) => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: field.key });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };
  const [showOptions, setShowOptions] = useState(false);
  const isSelectType = field.type === "select" || field.type === "multi_select";

  return (
    <div ref={setNodeRef} style={style} {...attributes}
      className="border border-border rounded-lg p-3 bg-surface-2/30 space-y-2">
      <div className="flex items-center gap-2">
        <div {...listeners} className="cursor-grab p-0.5 rounded hover:bg-surface-2">
          <GripVertical size={14} className="text-text-muted" />
        </div>
        <input type="text" value={field.label}
          onChange={e => onUpdate({ label: e.target.value, key: slugify(e.target.value) || field.key })}
          placeholder="Field label"
          className="flex-1 text-sm bg-transparent text-text focus:outline-none border-b border-transparent focus:border-accent" />
        <select value={field.type}
          onChange={e => onUpdate({ type: e.target.value as FormFieldType })}
          className="text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent w-[110px]">
          {FIELD_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
        <label className="flex items-center gap-1 text-[10px] text-text-muted whitespace-nowrap">
          <input type="checkbox" checked={field.required} onChange={e => onUpdate({ required: e.target.checked })}
            className="accent-accent" />
          Req
        </label>
        <button type="button" onClick={onRemove}
          className="p-1 text-text-muted hover:text-danger rounded hover:bg-surface-2">
          <Trash2 size={13} />
        </button>
      </div>
      <div className="ml-6">
        <input type="text" value={field.placeholder ?? ""}
          onChange={e => onUpdate({ placeholder: e.target.value })}
          placeholder="Placeholder text..."
          className="text-xs bg-transparent text-text-muted w-full focus:outline-none border-b border-transparent focus:border-border" />
      </div>
      {isSelectType && (
        <div className="ml-6">
          <button type="button" onClick={() => setShowOptions(!showOptions)}
            className="text-[10px] text-accent hover:text-accent-hover">
            {showOptions ? "Hide options" : `Options (${field.options?.length ?? 0})`}
          </button>
          {showOptions && (
            <div className="mt-1 space-y-1">
              {(field.options ?? []).map((opt, oi) => (
                <div key={oi} className="flex gap-1 items-center">
                  <input type="text" value={opt} placeholder={`Option ${oi + 1}`}
                    className="flex-1 text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent"
                    onChange={e => {
                      const opts = [...(field.options ?? [])];
                      opts[oi] = e.target.value;
                      onUpdate({ options: opts });
                    }} />
                  <button type="button"
                    onClick={() => onUpdate({ options: (field.options ?? []).filter((_, k) => k !== oi) })}
                    className="p-0.5 text-text-muted hover:text-danger"><Trash2 size={11} /></button>
                </div>
              ))}
              <button type="button"
                onClick={() => onUpdate({ options: [...(field.options ?? []), ""] })}
                className="text-[10px] text-accent hover:text-accent-hover flex items-center gap-0.5">
                <Plus size={10} /> Add option
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

// ─── Responses Table ──────────────────────────────────────────

function ResponsesTable({
  pageId,
  blockId,
  fields,
  formTitle,
}: {
  pageId: string;
  blockId: string;
  fields: FormFieldDef[];
  formTitle?: string;
}) {
  const { data } = useFormSubmissions(pageId, blockId);
  const deleteMutation = useDeleteSubmission(pageId, blockId);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const items = (data as { items?: unknown[] })?.items as { id: string; values: Record<string, unknown>; submitterName?: string; createdAt: string }[] ?? [];

  const handleDelete = async (id: string) => {
    setDeleting(id);
    setDeleteError(null);
    try {
      await deleteMutation.mutateAsync(id);
    } catch (err) {
      setDeleteError(errorText(err, "The answer could not be deleted. Try again."));
    } finally {
      setDeleting(null);
    }
  };

  const exportCSV = () => {
    const headers = [...fields.map(f => f.label), "Submitted", "By"];
    const rows = items.map(item => [
      ...fields.map(f => answerText(item.values[f.key])),
      new Date(item.createdAt).toLocaleString(),
      item.submitterName ?? "Anonymous",
    ]);
    const csv = [headers, ...rows].map(r => r.map(csvCell).join(",")).join("\n");
    const blob = new Blob([csv], { type: "text/csv" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${(formTitle ?? "form").replace(/\s+/g, "-")}-responses.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  if (items.length === 0) {
    return (
      <div className="text-center py-8">
        <ClipboardList size={20} className="text-text-muted mx-auto mb-2" />
        <p className="text-sm text-text-muted">No responses yet</p>
      </div>
    );
  }

  return (
    <div>
      <div className="flex items-center justify-between mb-3">
        <span className="text-xs text-text-muted">{items.length} response{items.length !== 1 ? "s" : ""}</span>
        <button type="button" onClick={exportCSV}
          className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover px-2 py-1 rounded hover:bg-surface-2">
          <Download size={12} /> Export CSV
        </button>
      </div>
      {deleteError && <p role="alert" className="mb-2 text-xs text-danger">{deleteError}</p>}
      <div className="overflow-x-auto border border-border rounded-lg">
        <table className="w-full text-xs">
          <thead>
            <tr className="border-b border-border bg-surface-2">
              {fields.map(f => (
                <th key={f.key} className="px-3 py-2 text-left font-medium text-text-muted whitespace-nowrap">{f.label}</th>
              ))}
              <th className="px-3 py-2 text-left font-medium text-text-muted whitespace-nowrap">Submitted</th>
              <th className="px-3 py-2 text-left font-medium text-text-muted whitespace-nowrap">By</th>
              <th className="w-8" />
            </tr>
          </thead>
          <tbody>
            {items.map(item => (
              <tr key={item.id} className="border-b border-border last:border-0 group hover:bg-surface-2/30">
                {fields.map(f => (
                  <td key={f.key} className="px-3 py-2 text-text max-w-[200px] truncate">
                    <AnswerCell answer={item.values[f.key]} />
                  </td>
                ))}
                <td className="px-3 py-2 text-text-muted whitespace-nowrap">
                  {new Date(item.createdAt).toLocaleDateString()}
                </td>
                <td className="px-3 py-2 text-text-muted whitespace-nowrap">
                  {item.submitterName ?? "Anonymous"}
                </td>
                <td className="px-2">
                  <button type="button" aria-label="Delete this answer" onClick={() => handleDelete(item.id)}
                    disabled={deleting === item.id}
                    className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 p-1 text-text-muted hover:text-danger rounded">
                    {deleting === item.id ? <Loader2 size={12} className="animate-spin" /> : <Trash2 size={12} />}
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ─── Field Renderer (View Mode) ───────────────────────────────

function renderField(
  field: FormFieldDef,
  values: Record<string, unknown>,
  onChange: (key: string, value: unknown) => void,
  onMultiToggle: (key: string, option: string) => void,
  inputClass: string,
) {
  const val = values[field.key];

  switch (field.type) {
    case "textarea":
      return (
        <textarea value={(val as string) ?? ""}
          onChange={e => onChange(field.key, e.target.value)}
          placeholder={field.placeholder ?? `Enter ${field.label.toLowerCase()}`}
          rows={3} className={`${inputClass} resize-y min-h-[60px]`} />
      );
    case "checkbox":
      return (
        <label className="flex items-center gap-2 text-sm text-text cursor-pointer">
          <input type="checkbox" checked={!!val}
            onChange={e => onChange(field.key, e.target.checked)}
            className="accent-accent w-4 h-4" />
          {field.placeholder || field.label}
        </label>
      );
    case "multi_select":
      return (
        <div className="space-y-1.5">
          {(field.options ?? []).map(opt => (
            <label key={opt} className="flex items-center gap-2 text-sm text-text cursor-pointer">
              <input type="checkbox" checked={((val as string[]) ?? []).includes(opt)}
                onChange={() => onMultiToggle(field.key, opt)}
                className="accent-accent w-4 h-4" />
              {opt}
            </label>
          ))}
          {(!field.options || field.options.length === 0) && (
            <span className="text-xs text-text-muted italic">No options configured</span>
          )}
        </div>
      );
    case "select":
      return (
        <select value={(val as string) ?? ""} onChange={e => onChange(field.key, e.target.value)} className={inputClass}>
          <option value="">Select...</option>
          {(field.options ?? []).map(opt => <option key={opt} value={opt}>{opt}</option>)}
        </select>
      );
    default: {
      const typeMap: Record<string, string> = {
        text: "text", number: "number", email: "email",
        date: "date", url: "url", phone: "tel",
      };
      return (
        <input type={typeMap[field.type] ?? "text"}
          value={(val as string) ?? ""}
          onChange={e => onChange(field.key, field.type === "number" ? Number(e.target.value) : e.target.value)}
          placeholder={field.placeholder ?? `Enter ${field.label.toLowerCase()}`}
          className={inputClass} />
      );
    }
  }
}
