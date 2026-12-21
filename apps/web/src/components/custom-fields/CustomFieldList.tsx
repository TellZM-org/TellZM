"use client";

import { useState } from "react";
import {
  Plus,
  Loader2,
  Pencil,
  Trash2,
  Type,
  Hash,
  Calendar,
  List,
  ListChecks,
  CheckSquare,
  Link2,
  User,
  FileText,
} from "lucide-react";
import { useCustomFields, useDeleteCustomField } from "../../hooks/useCustomFields";
import CreateFieldDialog from "./CreateFieldDialog";

type CustomFieldListProps = {
  projectId: string;
};

const TYPE_CONFIG: Record<string, { icon: typeof Type; color: string }> = {
  TEXT: { icon: Type, color: "#60A5FA" },
  NUMBER: { icon: Hash, color: "#FBBF24" },
  DATE: { icon: Calendar, color: "#34D399" },
  SELECT: { icon: List, color: "#7C6FF7" },
  MULTI_SELECT: { icon: ListChecks, color: "#9389F8" },
  CHECKBOX: { icon: CheckSquare, color: "#34D399" },
  URL: { icon: Link2, color: "#60A5FA" },
  PERSON: { icon: User, color: "#FB923C" },
  FILE: { icon: FileText, color: "#888884" },
};

export default function CustomFieldList({ projectId }: CustomFieldListProps) {
  const { data: fields, isLoading } = useCustomFields(projectId);
  const deleteMutation = useDeleteCustomField(projectId);
  const [showCreate, setShowCreate] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  const handleDelete = (fieldId: string) => {
    deleteMutation.mutate(fieldId, {
      onSuccess: () => setConfirmDelete(null),
    });
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-2">
          <h1 className="text-lg font-semibold text-text">
            Custom Fields
          </h1>
          {fields && (
            <span className="text-xs text-text-muted bg-surface-2 px-2 py-0.5 rounded-full">
              {fields.length}
            </span>
          )}
        </div>
        <button
          onClick={() => setShowCreate(true)}
          className="flex items-center gap-2 px-3 py-1.5 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
        >
          <Plus size={14} />
          Add Field
        </button>
      </div>

      {/* List */}
      <div className="flex-1 overflow-y-auto p-6">
        {!fields || fields.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-64 text-center">
            <Type size={48} className="text-text-muted/30 mb-4" />
            <h2 className="text-lg font-medium text-text mb-1">
              No custom fields yet
            </h2>
            <p className="text-sm text-text-muted mb-4">
              Add custom fields to track additional data on your tasks.
            </p>
            <button
              onClick={() => setShowCreate(true)}
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-accent hover:bg-accent-hover rounded-md transition-colors"
            >
              <Plus size={14} />
              Create your first field
            </button>
          </div>
        ) : (
          <div className="flex flex-col gap-1">
            {fields.map((field) => {
              const typeConf = TYPE_CONFIG[field.type] ?? {
                icon: Type,
                color: "#888884",
              };
              const Icon = typeConf.icon;

              return (
                <div
                  key={field.id}
                  className="flex items-center gap-3 px-4 py-3 bg-surface border border-border rounded-lg hover:border-accent/20 transition-colors group"
                >
                  {/* Icon */}
                  <Icon
                    size={16}
                    className="flex-shrink-0"
                    style={{ color: typeConf.color }}
                  />

                  {/* Name */}
                  <span className="flex-1 text-sm font-medium text-text truncate">
                    {field.name}
                  </span>

                  {/* Type badge */}
                  <span
                    className="text-[10px] font-medium px-1.5 py-0.5 rounded"
                    style={{
                      backgroundColor: `${typeConf.color}20`,
                      color: typeConf.color,
                    }}
                  >
                    {field.type.replace("_", " ")}
                  </span>

                  {/* Required badge */}
                  {field.isRequired && (
                    <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-danger/15 text-danger">
                      Required
                    </span>
                  )}

                  {/* Actions */}
                  <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                    <button className="p-1 text-text-muted hover:text-text rounded transition-colors">
                      <Pencil size={14} />
                    </button>

                    {confirmDelete === field.id ? (
                      <div className="flex items-center gap-1">
                        <button
                          onClick={() => handleDelete(field.id)}
                          disabled={deleteMutation.isPending}
                          className="px-2 py-0.5 text-[10px] font-medium text-white bg-danger rounded transition-colors hover:bg-danger/80 disabled:opacity-50"
                        >
                          {deleteMutation.isPending ? (
                            <Loader2 size={10} className="animate-spin" />
                          ) : (
                            "Delete"
                          )}
                        </button>
                        <button
                          onClick={() => setConfirmDelete(null)}
                          className="px-2 py-0.5 text-[10px] text-text-muted hover:text-text transition-colors"
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        onClick={() => setConfirmDelete(field.id)}
                        className="p-1 text-text-muted hover:text-danger rounded transition-colors"
                      >
                        <Trash2 size={14} />
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Create dialog */}
      <CreateFieldDialog
        isOpen={showCreate}
        onClose={() => setShowCreate(false)}
        projectId={projectId}
      />
    </div>
  );
}
