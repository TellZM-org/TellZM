"use client";

import { useState } from "react";
import { FileText, CheckSquare, Link2, Tags } from "lucide-react";
import type { BaseField, FieldValue } from "@axon/shared-types";
import { ChecklistField } from "./ChecklistField";
import { RelationField } from "./RelationField";
import { EntityCalendarLinker } from "../calendar/EntityCalendarLinker";

type Props = {
  tableId: string;
  workspaceId: string;
  fields: BaseField[];
  record?: { id: string; values: Record<string, FieldValue> };
  onSave: (values: Record<string, FieldValue>) => void;
  onCancel: () => void;
};

const PRIMARY_FIELDS = new Set(["Title", "Status", "Priority", "Start Date", "Due Date"]);
const TAB_DEFS = [
  { key: "details", label: "Details", icon: FileText, fieldNames: ["Description", "Notes"] },
  { key: "checklist", label: "Checklist", icon: CheckSquare, fieldNames: ["Checklist"] },
  { key: "relations", label: "Relations", icon: Link2, fieldNames: ["Bucket", "Workspace", "Project"] },
  { key: "tags", label: "Tags", icon: Tags, fieldNames: ["Tags"] },
] as const;

export function GtdRecordForm({ fields, workspaceId, record, onSave, onCancel }: Props) {
  const [values, setValues] = useState<Record<string, FieldValue>>(
    record?.values ?? {},
  );
  const [activeTab, setActiveTab] = useState<string>("details");

  const set = (fieldId: string, val: FieldValue) => {
    setValues((prev) => ({ ...prev, [fieldId]: val }));
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    onSave(values);
  };

  const primary = fields.find((f) => f.isPrimary);
  const fieldByName = new Map(fields.map((f) => [f.name, f]));

  const primaryFields = fields.filter(
    (f) => PRIMARY_FIELDS.has(f.name) && f.id !== primary?.id,
  );

  const knownSecondaryNames = new Set<string>(TAB_DEFS.flatMap((t) => [...t.fieldNames]));
  const customFields = fields.filter(
    (f) =>
      f.id !== primary?.id &&
      !PRIMARY_FIELDS.has(f.name) &&
      !knownSecondaryNames.has(f.name),
  );

  const activeTabDef = TAB_DEFS.find((t) => t.key === activeTab);
  const activeFields = activeTabDef
    ? activeTabDef.fieldNames
        .map((name) => fieldByName.get(name))
        .filter((f): f is BaseField => !!f)
    : [];

  const checklistField = fieldByName.get("Checklist");
  const checklistItems = checklistField
    ? (values[checklistField.id] as unknown as Array<{ text: string; checked: boolean }>) ?? []
    : [];
  const checklistCount = checklistItems.length;

  return (
    <form onSubmit={handleSubmit} className="flex flex-col gap-0">
      {/* Title — full width, prominent */}
      {primary && (
        <div className="mb-4">
          <input
            type="text"
            autoFocus
            value={(values[primary.id] as string) ?? ""}
            onChange={(e) => set(primary.id, e.target.value || null)}
            placeholder="What needs to be done?"
            className="w-full bg-surface border border-border rounded-lg px-3 py-2.5 text-lg font-medium text-text outline-none focus:border-accent placeholder-text-muted"
          />
        </div>
      )}

      {/* Two-column layout: Primary fields (left) + Tabbed secondary (right) */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* LEFT COLUMN — Core fields */}
        <div className="space-y-3">
          <h3 className="text-[11px] font-semibold text-text-muted uppercase tracking-wider">
            Core
          </h3>

          {primaryFields.map((field) => (
            <FieldRow key={field.id} field={field} value={values[field.id] ?? null} onChange={(val) => set(field.id, val)} />
          ))}

          {/* Custom fields also in left column */}
          {customFields.length > 0 && (
            <>
              <div className="border-t border-border pt-3 mt-3">
                <h3 className="text-[11px] font-semibold text-text-muted uppercase tracking-wider mb-3">
                  Custom Fields
                </h3>
              </div>
              {customFields.map((field) => (
                <FieldRow key={field.id} field={field} value={values[field.id] ?? null} onChange={(val) => set(field.id, val)} />
              ))}
            </>
          )}
        </div>

        {/* RIGHT COLUMN — Tabbed secondary fields */}
        <div className="border-t md:border-t-0 md:border-l border-border md:pl-4 pt-3 md:pt-0">
          {/* Tab bar */}
          <div className="flex items-center gap-0.5 mb-3 border-b border-border">
            {TAB_DEFS.map((tab) => {
              const isActive = activeTab === tab.key;
              const badge =
                tab.key === "checklist" && checklistCount > 0
                  ? checklistCount
                  : null;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setActiveTab(tab.key)}
                  className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium border-b-2 transition-colors ${
                    isActive
                      ? "border-accent text-accent"
                      : "border-transparent text-text-muted hover:text-text"
                  }`}
                >
                  <tab.icon size={13} />
                  <span className="hidden sm:inline">{tab.label}</span>
                  {badge !== null && (
                    <span className="ml-0.5 px-1 py-0 text-[10px] bg-surface-2 rounded-full">
                      {badge}
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          {/* Tab content */}
          <div className="min-h-[140px]">
            {activeFields.map((field) => (
              <div key={field.id} className="mb-3">
                <label className="text-[11px] font-medium text-text-muted uppercase tracking-wider mb-1 block">
                  {field.name}
                </label>
                <div className="border border-border rounded-md bg-surface min-h-[36px]">
                  <FieldInput
                    field={field}
                    value={values[field.id] ?? null}
                    onChange={(val) => set(field.id, val)}
                  />
                </div>
              </div>
            ))}

            {activeFields.length === 0 && (
              <div className="flex items-center justify-center h-[100px] text-sm text-text-muted">
                No fields in this tab
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Sub-calendar memberships — only for saved records (need an id) */}
      {record && (
        <div className="px-4 pt-3 pb-1 border-t border-border">
          <EntityCalendarLinker
            workspaceId={workspaceId}
            entityType="GTD_ITEM"
            entityId={record.id}
            canEdit
            compact
          />
        </div>
      )}

      {/* Actions — full width */}
      <div className="flex items-center justify-end gap-2 pt-4 mt-4 border-t border-border">
        <button
          type="button"
          onClick={onCancel}
          className="px-4 py-1.5 text-sm text-text-muted hover:text-text rounded-md transition-colors"
        >
          Cancel
        </button>
        <button
          type="submit"
          className="px-5 py-1.5 text-sm font-medium bg-accent hover:bg-accent-hover text-white rounded-md transition-colors"
        >
          {record ? "Save Changes" : "Create Item"}
        </button>
      </div>
    </form>
  );
}

function FieldRow({
  field,
  value,
  onChange,
}: {
  field: BaseField;
  value: FieldValue;
  onChange: (val: FieldValue) => void;
}) {
  return (
    <div className="flex items-start gap-3">
      <label className="text-xs text-text-muted w-20 pt-2 flex-shrink-0 text-right">
        {field.name}
      </label>
      <div className="flex-1 border border-border rounded-md bg-surface min-h-[34px]">
        <FieldInput field={field} value={value} onChange={onChange} />
      </div>
    </div>
  );
}

function FieldInput({
  field,
  value,
  onChange,
}: {
  field: BaseField;
  value: FieldValue;
  onChange: (val: FieldValue) => void;
}) {
  switch (field.type) {
    case "text":
      return (
        <input
          type="text"
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value || null)}
          className="w-full bg-surface px-3 py-1.5 text-sm text-text outline-none"
        />
      );

    case "long_text":
      return (
        <textarea
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value || null)}
          rows={4}
          className="w-full bg-surface px-3 py-1.5 text-sm text-text outline-none resize-y"
        />
      );

    case "number":
      return (
        <input
          type="number"
          value={(value as number) ?? ""}
          onChange={(e) =>
            onChange(e.target.value === "" ? null : Number(e.target.value))
          }
          className="w-full bg-surface px-3 py-1.5 text-sm text-text outline-none tabular-nums"
        />
      );

    case "date":
    case "datetime":
      return (
        <input
          type={field.type === "datetime" ? "datetime-local" : "date"}
          value={
            typeof value === "string"
              ? value.slice(0, field.type === "datetime" ? 16 : 10)
              : ""
          }
          onChange={(e) =>
            onChange(e.target.value ? new Date(e.target.value).toISOString() : null)
          }
          className="w-full bg-surface px-3 py-1.5 text-sm text-text outline-none"
        />
      );

    case "checkbox":
      return (
        <div className="px-3 py-1.5">
          <input
            type="checkbox"
            checked={value === true}
            onChange={(e) => onChange(e.target.checked)}
            className="accent-accent"
          />
        </div>
      );

    case "select": {
      const cfg = field.config.type === "select" ? field.config : null;
      if (!cfg) return null;
      return (
        <select
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value || null)}
          className="w-full bg-surface px-3 py-1.5 text-sm text-text outline-none"
        >
          <option value="">--</option>
          {cfg.options.map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      );
    }

    case "multi_select": {
      const cfg = field.config.type === "multi_select" ? field.config : null;
      if (!cfg) return null;
      const selected = Array.isArray(value) ? (value as string[]) : [];
      return (
        <div className="flex flex-wrap gap-1 px-3 py-1.5">
          {cfg.options.map((o) => {
            const isOn = selected.includes(o.id);
            return (
              <button
                key={o.id}
                type="button"
                onClick={() => {
                  const next = isOn
                    ? selected.filter((s) => s !== o.id)
                    : [...selected, o.id];
                  onChange(next.length > 0 ? next : null);
                }}
                className="text-[11px] px-2 py-0.5 rounded border transition-colors"
                style={{
                  backgroundColor: isOn ? `${o.color}33` : "transparent",
                  borderColor: isOn ? o.color : "var(--color-border)",
                  color: isOn ? o.color : "var(--color-text-muted)",
                }}
              >
                {o.label}
              </button>
            );
          })}
        </div>
      );
    }

    case "checklist": {
      const items = Array.isArray(value)
        ? (value as unknown as Array<{ text: string; checked: boolean }>)
        : [];
      return (
        <div className="px-3 py-1.5">
          <ChecklistField
            value={items}
            onChange={(val) => onChange(val as unknown as FieldValue)}
          />
        </div>
      );
    }

    case "url":
      return (
        <input
          type="url"
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value || null)}
          placeholder="https://"
          className="w-full bg-surface px-3 py-1.5 text-sm text-text outline-none"
        />
      );

    case "email":
      return (
        <input
          type="email"
          value={(value as string) ?? ""}
          onChange={(e) => onChange(e.target.value || null)}
          placeholder="name@example.com"
          className="w-full bg-surface px-3 py-1.5 text-sm text-text outline-none"
        />
      );

    case "relation": {
      const cfg = field.config as { type: string; targetType?: string };
      const targetType =
        cfg.targetType === "bucket" || cfg.targetType === "workspace" || cfg.targetType === "project"
          ? cfg.targetType
          : "bucket";
      return (
        <RelationField
          targetType={targetType}
          value={typeof value === "string" ? value : null}
          onChange={onChange}
        />
      );
    }

    default:
      return (
        <input
          type="text"
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value || null)}
          className="w-full bg-surface px-3 py-1.5 text-sm text-text outline-none"
        />
      );
  }
}
