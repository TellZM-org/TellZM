"use client";

import { useState, useCallback } from "react";
import { ChevronDown, ChevronRight, Plus } from "lucide-react";
import { useCustomFields, type CustomField } from "../../hooks/useCustomFields";
import FieldValueEditor from "../custom-fields/FieldValueEditor";
import CreateFieldDialog from "../custom-fields/CreateFieldDialog";
import { api, ApiError } from "../../lib/api-client";
import { useToast } from "../ui/Toast";
import { useRights, useViewOnly } from "../access/ViewOnly";
import { FieldRenderer } from "./fields/FieldRenderer";

type CustomFieldsSectionProps = {
  taskId: string;
  projectId: string;
  /** The fields that came with the task, for somebody to whom the project is closed. They cannot add one. */
  fields?: CustomField[];
};

type FieldValue = {
  customFieldId: string;
  value: unknown;
};

export function CustomFieldsSection({ taskId, projectId, fields: given }: CustomFieldsSectionProps) {
  const { data: loadedFields } = useCustomFields(given === undefined ? projectId : undefined);
  const fields = given ?? loadedFields;
  const { toast } = useToast();
  const isViewOnly = useViewOnly();
  // A field belongs to the project, its value to the task.
  const mayAddField = useRights().mayEditProject(projectId).allowed && given === undefined;
  const [expanded, setExpanded] = useState(true);
  const [values, setValues] = useState<Record<string, unknown>>({});
  const [loaded, setLoaded] = useState(false);
  const [showCreate, setShowCreate] = useState(false);

  // Load field values for this task
  if (fields && !loaded) {
    void (async () => {
      try {
        const taskData = await api.get<{ customValues?: FieldValue[] }>(`/tasks/${taskId}`);
        const vals: Record<string, unknown> = {};
        if (taskData.customValues) {
          for (const v of taskData.customValues) {
            vals[v.customFieldId] = v.value;
          }
        }
        setValues(vals);
        setLoaded(true);
      } catch {
        setLoaded(true);
      }
    })();
  }

  const handleValueChange = useCallback(
    async (fieldId: string, value: unknown) => {
      const before = values[fieldId];
      setValues((prev) => ({ ...prev, [fieldId]: value }));
      try {
        await api.patch(`/custom-fields/${fieldId}/values`, {
          values: [{ taskId, value }],
        });
      } catch (err) {
        setValues((prev) => (Object.is(prev[fieldId], value) ? { ...prev, [fieldId]: before } : prev));
        toast("error", err instanceof ApiError && err.status === 403 ? err.message : "The value could not be saved. Try again.");
      }
    },
    [taskId, values, toast],
  );

  const fieldCount = fields?.length ?? 0;

  return (
    <div className="border-b border-border">
      <div className="flex items-center gap-2 w-full px-4 py-2">
        <button
          type="button"
          onClick={() => setExpanded(!expanded)}
          className="flex items-center gap-2 flex-1 text-xs font-medium text-text-muted uppercase tracking-wider hover:bg-surface-2 transition-colors rounded"
        >
          {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
          Custom Fields ({fieldCount})
        </button>
        {mayAddField && (
          <button
            type="button"
            onClick={() => setShowCreate(true)}
            className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover px-2 py-1 rounded hover:bg-surface-2"
          >
            <Plus size={12} />
            Add field
          </button>
        )}
      </div>

      {expanded && fields && fields.length > 0 && (
        <div className="px-4 pb-3 space-y-2">
          {fields.map((field) => (
            <div key={field.id} className="flex items-center gap-3">
              <label className="text-xs text-text-muted w-28 shrink-0 truncate">{field.name}</label>
              <div className="flex-1 min-w-0">
                {isViewOnly ? (
                  <FieldRenderer
                    field={{ type: field.type, config: field.config ?? undefined }}
                    value={values[field.id] ?? null}
                    mode="display"
                    onChange={() => undefined}
                  />
                ) : (
                  <FieldValueEditor
                    field={field}
                    value={values[field.id] ?? null}
                    onChange={(v: unknown) => void handleValueChange(field.id, v)}
                  />
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {expanded && fieldCount === 0 && (
        <p className="px-4 pb-3 text-xs text-text-muted">{mayAddField ? "No custom fields yet. Add one for this project." : "This project has no custom fields."}</p>
      )}

      <CreateFieldDialog
        isOpen={showCreate}
        onClose={() => setShowCreate(false)}
        projectId={projectId}
      />
    </div>
  );
}
