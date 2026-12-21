"use client";

/**
 * FormBuilderCanvas — The layout-aware form builder.
 *
 * Renders an interleaved canvas of layout blocks (sections, dividers, richtext,
 * pagebreaks) and form fields. Fields can be assigned to sections, and sections
 * define the multi-page structure.
 */

import { useState } from "react";
import {
  DndContext, closestCenter, PointerSensor, useSensor, useSensors,
} from "@dnd-kit/core";
import type { DragEndEvent } from "@dnd-kit/core";
import {
  SortableContext, verticalListSortingStrategy, useSortable,
} from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import {
  Plus, Trash2, GripVertical, Settings, LayoutPanelTop,
  SplitSquareVertical, Type, Minus, Columns, Eye, Asterisk, Ban, Database,
} from "lucide-react";
import Link from "next/link";
import { useParams } from "next/navigation";
import type { FormFieldDef, FormFieldType, FormLayoutBlock, ConditionRule, OptionSourceDTO } from "@axon/shared-types";
import { ConditionBuilder } from "./ConditionBuilder";
import { useOptionSources } from "../../hooks/useOptionSources";
import { useCompanySlug } from "../../hooks/useCompanySlug";
import { useDebouncedRemoteField } from "../../hooks/useDebouncedRemoteField";
import { DebouncedRemoteInput } from "./DebouncedRemoteInput";
import { sortFormCanvasItems } from "../../lib/form-canvas-order";

type Props = {
  fields: FormFieldDef[];
  layout: FormLayoutBlock[];
  settings: { submitLabel?: string; successMessage?: string; notifyOwner?: boolean };
  workspaceId?: string;
  onUpdate: (data: Record<string, unknown>) => void;
};

const FIELD_TYPES: { value: FormFieldType; label: string }[] = [
  { value: "text", label: "Text" }, { value: "textarea", label: "Long text" },
  { value: "number", label: "Number" }, { value: "email", label: "Email" },
  { value: "date", label: "Date" }, { value: "url", label: "URL" },
  { value: "phone", label: "Phone" }, { value: "select", label: "Select" },
  { value: "multi_select", label: "Multi select" }, { value: "checkbox", label: "Checkbox" },
  { value: "table_group", label: "Table Group" },
  { value: "checklist", label: "Checklist" },
  { value: "approval", label: "Approval" },
  { value: "lookup", label: "Lookup" },
  { value: "formula", label: "Formula" },
  { value: "variable", label: "Variables" },
  { value: "steps", label: "Steps" },
  { value: "attachment", label: "Attachment" },
];

const WIDTH_OPTIONS: { value: string; label: string }[] = [
  { value: "full", label: "Full" },
  { value: "1/2", label: "1/2" },
  { value: "1/3", label: "1/3" },
  { value: "1/4", label: "1/4" },
  { value: "hidden", label: "Hidden" },
];

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");

type CanvasItem = { id: string; kind: "field" | "layout"; position: number };

export function FormBuilderCanvas({ fields, layout, settings, workspaceId, onUpdate }: Props) {
  const companySlug = useCompanySlug();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 8 } }));
  const [showAddMenu, setShowAddMenu] = useState(false);
  const { data: rawSources } = useOptionSources(workspaceId);
  const optionSources = (rawSources as OptionSourceDTO[] | undefined) ?? [];

  const items: CanvasItem[] = sortFormCanvasItems(fields, layout).map((item) =>
    item.kind === "layout"
      ? { id: item.block.id, kind: "layout" as const, position: item.position }
      : { id: item.field.key, kind: "field" as const, position: item.position },
  );

  const submitLabelField = useDebouncedRemoteField({
    remoteValue: settings.submitLabel ?? "Submit",
    onPersist: (submitLabel) => onUpdate({ settings: { submitLabel } }),
  });
  const successMessageField = useDebouncedRemoteField({
    remoteValue: settings.successMessage ?? "",
    onPersist: (successMessage) => onUpdate({ settings: { successMessage } }),
  });

  const handleDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (!over || active.id === over.id) return;
    const oldIdx = items.findIndex(i => i.id === active.id);
    const newIdx = items.findIndex(i => i.id === over.id);
    if (oldIdx < 0 || newIdx < 0) return;

    // Reorder and reassign positions
    const reordered = [...items];
    const [removed] = reordered.splice(oldIdx, 1);
    reordered.splice(newIdx, 0, removed!);

    // Apply new positions back to fields and layout
    const newFields = [...fields];
    const newLayout = [...layout];
    reordered.forEach((item, i) => {
      if (item.kind === "field") {
        const f = newFields.find(f => f.key === item.id);
        if (f) (f as any).position = i;
      } else {
        const l = newLayout.find(l => l.id === item.id);
        if (l) l.position = i;
      }
    });
    onUpdate({ fields: newFields, layout: newLayout });
  };

  const addField = () => {
    const n = fields.length + 1;
    const pos = items.length > 0 ? Math.max(...items.map(i => i.position)) + 1 : 0;
    const newField: any = {
      key: `field_${n}_${Date.now()}`,
      type: "text",
      label: `Field ${n}`,
      required: false,
      position: pos,
      width: "full",
    };
    onUpdate({ fields: [...fields, newField] });
    setShowAddMenu(false);
  };

  const addLayoutBlock = (type: FormLayoutBlock["type"]) => {
    const pos = items.length > 0 ? Math.max(...items.map(i => i.position)) + 1 : 0;
    const block: FormLayoutBlock = {
      id: `layout_${Date.now()}`,
      type,
      position: pos,
      label: type === "section" ? `Section ${layout.filter(l => l.type === "section").length + 1}`
        : type === "pagebreak" ? `Page ${layout.filter(l => l.type === "pagebreak").length + 2}`
        : type === "divider" ? ""
        : "Instructions",
      description: type === "richtext" ? "Add instructions or guidance here..." : undefined,
    };
    onUpdate({ layout: [...layout, block] });
    setShowAddMenu(false);
  };

  const updateField = (key: string, patch: Partial<FormFieldDef>) => {
    onUpdate({ fields: fields.map(f => f.key === key ? { ...f, ...patch } : f) });
  };

  const removeField = (key: string) => {
    onUpdate({ fields: fields.filter(f => f.key !== key) });
  };

  const updateLayoutBlock = (id: string, patch: Partial<FormLayoutBlock>) => {
    onUpdate({ layout: layout.map(b => b.id === id ? { ...b, ...patch } : b) });
  };

  const removeLayoutBlock = (id: string) => {
    onUpdate({ layout: layout.filter(b => b.id !== id) });
  };

  return (
    <div>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
        <SortableContext items={items.map(i => i.id)} strategy={verticalListSortingStrategy}>
          <div className="space-y-2">
            {items.map(item => {
              if (item.kind === "layout") {
                const block = layout.find(b => b.id === item.id);
                if (!block) return null;
                return (
                  <SortableLayoutBlock key={item.id} block={block} allFields={fields}
                    onUpdate={p => updateLayoutBlock(item.id, p)}
                    onRemove={() => removeLayoutBlock(item.id)} />
                );
              }
              const field = fields.find(f => f.key === item.id);
              if (!field) return null;
              return (
                <SortableFieldItem key={item.id} field={field} allFields={fields}
                  optionSources={optionSources}
                  onUpdate={p => updateField(item.id, p)}
                  onRemove={() => removeField(item.id)} />
              );
            })}
          </div>
        </SortableContext>
      </DndContext>

      {/* Add buttons */}
      <div className="relative mt-3">
        <button type="button" onClick={() => setShowAddMenu(!showAddMenu)}
          className="flex items-center gap-1.5 px-3 py-2.5 text-xs text-accent hover:text-accent-hover border border-dashed border-border rounded-lg hover:border-accent/50 w-full justify-center">
          <Plus size={14} /> Add Element
        </button>
        {showAddMenu && (
          <div className="absolute left-0 right-0 top-full mt-1 bg-surface border border-border rounded-lg shadow-lg p-2 z-10 grid grid-cols-2 gap-1">
            <button type="button" onClick={addField}
              className="flex items-center gap-2 px-3 py-2 text-xs text-text hover:bg-surface-2 rounded">
              <Type size={13} className="text-text-muted" /> Field
            </button>
            <button type="button" onClick={() => addLayoutBlock("section")}
              className="flex items-center gap-2 px-3 py-2 text-xs text-text hover:bg-surface-2 rounded">
              <LayoutPanelTop size={13} className="text-text-muted" /> Section
            </button>
            <button type="button" onClick={() => addLayoutBlock("divider")}
              className="flex items-center gap-2 px-3 py-2 text-xs text-text hover:bg-surface-2 rounded">
              <Minus size={13} className="text-text-muted" /> Divider
            </button>
            <button type="button" onClick={() => addLayoutBlock("richtext")}
              className="flex items-center gap-2 px-3 py-2 text-xs text-text hover:bg-surface-2 rounded">
              <SplitSquareVertical size={13} className="text-text-muted" /> Rich Text
            </button>
            <button type="button" onClick={() => addLayoutBlock("pagebreak")}
              className="flex items-center gap-2 px-3 py-2 text-xs text-text hover:bg-surface-2 rounded col-span-2 border-t border-border mt-1 pt-2">
              <Columns size={13} className="text-accent" /> Page Break
            </button>
          </div>
        )}
      </div>

      {/* Settings */}
      <div className="mt-6 border-t border-border pt-4">
        <div className="flex items-center gap-2 mb-3">
          <Settings size={14} className="text-text-muted" />
          <span className="text-xs font-medium text-text-muted">Form Settings</span>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="text-[10px] text-text-muted uppercase mb-1 block">Submit button label</label>
            <input type="text" {...submitLabelField.inputProps}
              className="w-full px-2 py-1.5 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent" />
          </div>
          <div>
            <label className="text-[10px] text-text-muted uppercase mb-1 block">Success message</label>
            <input type="text" {...successMessageField.inputProps}
              className="w-full px-2 py-1.5 text-xs bg-bg border border-border rounded text-text focus:outline-none focus:border-accent" />
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Sortable Layout Block ───────────────────────────────────

function SortableLayoutBlock({ block, allFields, onUpdate, onRemove }: {
  block: FormLayoutBlock;
  allFields: FormFieldDef[];
  onUpdate: (p: Partial<FormLayoutBlock>) => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: block.id });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };

  const typeColors: Record<string, string> = {
    section: "border-accent/30 bg-accent/5",
    divider: "border-border bg-transparent",
    richtext: "border-info/30 bg-info/5",
    pagebreak: "border-warning/30 bg-warning/5",
  };

  const typeLabels: Record<string, string> = {
    section: "Section",
    divider: "Divider",
    richtext: "Instructions",
    pagebreak: "Page Break",
  };

  return (
    <div ref={setNodeRef} style={style} {...attributes}
      className={`border rounded-lg p-3 ${typeColors[block.type] ?? "border-border"}`}>
      <div className="flex items-center gap-2">
        <div {...listeners} className="cursor-grab p-0.5 rounded hover:bg-surface-2">
          <GripVertical size={14} className="text-text-muted" />
        </div>
        <span className="text-[10px] text-text-muted uppercase font-medium px-1.5 py-0.5 bg-surface-2 rounded">
          {typeLabels[block.type] ?? block.type}
        </span>
        {block.type === "section" || block.type === "pagebreak" ? (
          <input type="text" value={block.label ?? ""}
            onChange={e => onUpdate({ label: e.target.value })}
            placeholder={block.type === "section" ? "Section title" : "Page label"}
            className="flex-1 text-sm bg-transparent text-text focus:outline-none font-medium" />
        ) : block.type === "divider" ? (
          <input type="text" value={block.label ?? ""}
            onChange={e => onUpdate({ label: e.target.value })}
            placeholder="Optional label"
            className="flex-1 text-xs bg-transparent text-text-muted focus:outline-none" />
        ) : null}
        <button type="button" onClick={onRemove}
          className="p-1 text-text-muted hover:text-danger rounded hover:bg-surface-2">
          <Trash2 size={13} />
        </button>
      </div>
      {(block.type === "section" || block.type === "richtext") && (
        <div className="mt-2 ml-6">
          <textarea
            value={block.description ?? ""}
            onChange={e => onUpdate({ description: e.target.value })}
            placeholder={block.type === "section" ? "Section description (optional)" : "Instructions, guidance, or notes..."}
            rows={block.type === "richtext" ? 3 : 1}
            className="w-full text-xs bg-transparent text-text-muted focus:outline-none resize-none placeholder:text-text-muted/50"
          />
        </div>
      )}
      {block.type === "section" && (
        <SectionVisibilityRule block={block} allFields={allFields} onUpdate={onUpdate} />
      )}
    </div>
  );
}

function SectionVisibilityRule({ block, allFields, onUpdate }: {
  block: FormLayoutBlock; allFields: FormFieldDef[];
  onUpdate: (p: Partial<FormLayoutBlock>) => void;
}) {
  const [showRule, setShowRule] = useState(false);
  const hasRule = block.visibilityRule?.conditions && block.visibilityRule.conditions.length > 0;
  const fieldOpts = allFields.map(f => ({ key: f.key, label: f.label, type: f.type, options: f.options }));

  return (
    <div className="ml-6 mt-1">
      <button type="button" onClick={() => setShowRule(!showRule)}
        className={`flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded ${hasRule ? "bg-accent/10 text-accent" : "text-text-muted hover:text-text hover:bg-surface-2"}`}>
        <Eye size={10} /> {hasRule ? "Visible when..." : "Add visibility rule"}
      </button>
      {showRule && (
        <div className="mt-1">
          <ConditionBuilder
            rule={block.visibilityRule}
            onChange={r => onUpdate({ visibilityRule: r })}
            availableFields={fieldOpts}
            label="Section visible when"
            onClose={() => setShowRule(false)}
          />
        </div>
      )}
    </div>
  );
}

// ─── Cascade Rule Editor ─────────────────────────────────────

function CascadeRuleEditor({ field, allFields, onUpdate }: {
  field: FormFieldDef; allFields: FormFieldDef[]; onUpdate: (p: Partial<FormFieldDef>) => void;
}) {
  const ext = field as any;
  const cascades = (ext.cascadeRules ?? []) as Array<{ parentFieldKey: string; filterColumn: string; operator: string; emptyParentBehavior: string; prefillFromExtra?: string }>;
  const selectParents = allFields.filter(f => f.key !== field.key && (f.type === "select" || f.type === "multi_select" || f.type === "text" || f.type === "number"));
  const [showCascade, setShowCascade] = useState(cascades.length > 0);

  const updateCascades = (newRules: typeof cascades) => {
    onUpdate({ cascadeRules: newRules } as any);
  };

  if (!showCascade && cascades.length === 0) {
    return (
      <button type="button" onClick={() => setShowCascade(true)}
        className="flex items-center gap-1 text-[10px] text-text-muted hover:text-accent">
        <Plus size={10} /> Add cascade (depends on...)
      </button>
    );
  }

  return (
    <div className="border border-warning/20 rounded p-2 bg-warning/5 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[10px] text-warning font-semibold uppercase">Depends on</span>
        <button type="button" onClick={() => { setShowCascade(false); updateCascades([]); }}
          className="text-[10px] text-text-muted hover:text-text">Clear</button>
      </div>
      {cascades.map((c, i) => {
        const isPrefill = c.prefillFromExtra !== undefined;
        return (
          <div key={i} className="space-y-1 pb-1.5 border-b border-warning/10 last:border-0 last:pb-0">
            <div className="flex items-center gap-1.5 flex-wrap">
              <select value={c.parentFieldKey}
                onChange={e => { const n = [...cascades]; n[i] = { ...c, parentFieldKey: e.target.value }; updateCascades(n); }}
                className="text-xs bg-bg border border-border rounded px-1.5 py-0.5 text-text focus:outline-none focus:border-accent max-w-[130px]">
                <option value="">Parent field...</option>
                {selectParents.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
              </select>
              <select
                value={isPrefill ? "prefill" : "filter"}
                onChange={e => {
                  const n = [...cascades];
                  if (e.target.value === "prefill") {
                    n[i] = { ...c, prefillFromExtra: c.prefillFromExtra || "" };
                  } else {
                    const { prefillFromExtra: _drop, ...rest } = c;
                    n[i] = rest;
                  }
                  updateCascades(n);
                  // Filter mode only makes sense on a select-type field. If the
                  // user is targeting filter on a plain text/number field, flip
                  // the type to select so options can actually be filtered.
                  if (e.target.value === "filter" && field.type !== "select" && field.type !== "multi_select") {
                    onUpdate({ type: "select" } as Partial<FormFieldDef>);
                  }
                }}
                className="text-[10px] bg-bg border border-border rounded px-1 py-0.5 text-text-muted focus:outline-none focus:border-accent">
                <option value="filter">filters by</option>
                <option value="prefill">auto-fills from</option>
              </select>
              {isPrefill ? (
                <input type="text" value={c.prefillFromExtra ?? ""} placeholder="extra alias (e.g. account)"
                  onChange={e => { const n = [...cascades]; n[i] = { ...c, prefillFromExtra: e.target.value }; updateCascades(n); }}
                  className="text-xs bg-bg border border-border rounded px-1.5 py-0.5 text-text font-mono focus:outline-none focus:border-accent w-[140px]" />
              ) : (
                <>
                  <input type="text" value={c.filterColumn} placeholder="column"
                    onChange={e => { const n = [...cascades]; n[i] = { ...c, filterColumn: e.target.value }; updateCascades(n); }}
                    className="text-xs bg-bg border border-border rounded px-1.5 py-0.5 text-text focus:outline-none focus:border-accent w-[80px]" />
                  <select value={c.emptyParentBehavior}
                    onChange={e => { const n = [...cascades]; n[i] = { ...c, emptyParentBehavior: e.target.value }; updateCascades(n); }}
                    className="text-[10px] bg-bg border border-border rounded px-1 py-0.5 text-text-muted focus:outline-none focus:border-accent">
                    <option value="disable">Disable if empty</option>
                    <option value="show_all">Show all if empty</option>
                  </select>
                </>
              )}
              <button type="button" onClick={() => updateCascades(cascades.filter((_, j) => j !== i))}
                className="p-0.5 text-text-muted hover:text-danger ml-auto"><Trash2 size={10} /></button>
            </div>
            {isPrefill && (
              <p className="text-[10px] text-text-muted pl-1">
                Reads <code className="font-mono text-warning">extra.{c.prefillFromExtra || "<alias>"}</code> from the parent's selected option. The parent's source must declare that extra column.
              </p>
            )}
          </div>
        );
      })}
      <button type="button" onClick={() => updateCascades([...cascades, { parentFieldKey: "", filterColumn: "", operator: "equals", emptyParentBehavior: "disable" }])}
        className="text-[10px] text-warning hover:text-warning flex items-center gap-0.5"><Plus size={9} /> Add dependency</button>
    </div>
  );
}

// ─── Sortable Field Item ─────────────────────────────────────

function SortableFieldItem({ field, allFields, optionSources, onUpdate, onRemove }: {
  field: FormFieldDef;
  allFields: FormFieldDef[];
  optionSources: OptionSourceDTO[];
  onUpdate: (p: Partial<FormFieldDef>) => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: field.key });
  const style = { transform: CSS.Transform.toString(transform), transition, opacity: isDragging ? 0.5 : 1 };
  const [showOpts, setShowOpts] = useState(false);
  const [activeRule, setActiveRule] = useState<"visibility" | "required" | "disable" | null>(null);
  const isSelect = field.type === "select" || field.type === "multi_select";
  const ext = field as any;
  // Determine current width selection: hidden flag wins; otherwise read
  // `width` (preferred) or fall back to legacy `columnSpan` 6/3/2/1.
  const currentWidth: string = ext.hidden
    ? "hidden"
    : (ext.width
       ?? (ext.columnSpan === 6 ? "full"
         : ext.columnSpan === 3 ? "1/2"
         : ext.columnSpan === 2 ? "1/3"
         : ext.columnSpan === 1 ? "1/4"
         : "full"));
  const hasVisibility = ext.visibilityRule?.conditions?.length > 0;
  const hasRequired = ext.requiredRule?.conditions?.length > 0;
  const hasDisable = ext.disableRule?.conditions?.length > 0;
  const otherFields = allFields.filter(f => f.key !== field.key).map(f => ({ key: f.key, label: f.label, type: f.type, options: f.options }));
  const labelField = useDebouncedRemoteField({
    remoteValue: field.label,
    onPersist: (label) => onUpdate({ label }),
  });

  return (
    <div ref={setNodeRef} style={style} {...attributes}
      className="border border-border rounded-lg p-3 bg-surface space-y-2">
      <div className="flex items-center gap-2">
        <div {...listeners} className="cursor-grab p-0.5 rounded hover:bg-surface-2">
          <GripVertical size={14} className="text-text-muted" />
        </div>
        <input type="text"
          {...labelField.inputProps}
          onBlur={(e) => {
            const label = e.target.value;
            labelField.inputProps.onBlur();
            const newSlug = slugify(label);
            const looksAuto = field.key.startsWith("field_") || field.key === slugify(field.label);
            const key = looksAuto && newSlug && newSlug !== field.key ? newSlug : field.key;
            const patch: Partial<FormFieldDef> = { label };
            if (key !== field.key) patch.key = key;
            if (label !== field.label || patch.key !== undefined) onUpdate(patch);
          }}
          className="flex-1 text-sm bg-transparent text-text focus:outline-none border-b border-transparent focus:border-accent" />
        <select value={field.type} onChange={e => onUpdate({ type: e.target.value as FormFieldType })}
          className="text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent w-[100px]">
          {FIELD_TYPES.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
        </select>
        <select
          value={currentWidth}
          onChange={e => {
            const v = e.target.value;
            if (v === "hidden") {
              onUpdate({ hidden: true } as Partial<FormFieldDef>);
            } else {
              onUpdate({ width: v as FormFieldDef["width"], hidden: false } as Partial<FormFieldDef>);
            }
          }}
          className="text-xs bg-bg border border-border rounded px-1.5 py-1 text-text-muted focus:outline-none focus:border-accent w-[80px]">
          {WIDTH_OPTIONS.map(c => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>
        <label className="flex items-center gap-1 text-[10px] text-text-muted whitespace-nowrap">
          <input type="checkbox" checked={field.required} onChange={e => onUpdate({ required: e.target.checked })} className="accent-accent" /> Req
        </label>
        <button type="button" onClick={onRemove} className="p-1 text-text-muted hover:text-danger rounded hover:bg-surface-2">
          <Trash2 size={13} />
        </button>
      </div>
      <div className="ml-6">
        <DebouncedRemoteInput
          remoteValue={field.placeholder ?? ""}
          onPersist={(placeholder) => onUpdate({ placeholder })}
          placeholder="Placeholder..."
          className="text-xs bg-transparent text-text-muted w-full focus:outline-none border-b border-transparent focus:border-border"
        />
      </div>

      {/* Condition rule toggles */}
      <div className="ml-6 flex items-center gap-1.5 flex-wrap">
        <button type="button" onClick={() => setActiveRule(activeRule === "visibility" ? null : "visibility")}
          className={`flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded ${hasVisibility ? "bg-accent/10 text-accent" : "text-text-muted hover:text-text hover:bg-surface-2"}`}>
          <Eye size={10} /> {hasVisibility ? "Visible when..." : "Visibility"}
        </button>
        <button type="button" onClick={() => setActiveRule(activeRule === "required" ? null : "required")}
          className={`flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded ${hasRequired ? "bg-warning/10 text-warning" : "text-text-muted hover:text-text hover:bg-surface-2"}`}>
          <Asterisk size={10} /> {hasRequired ? "Required when..." : "Conditional req"}
        </button>
        <button type="button" onClick={() => setActiveRule(activeRule === "disable" ? null : "disable")}
          className={`flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded ${hasDisable ? "bg-danger/10 text-danger" : "text-text-muted hover:text-text hover:bg-surface-2"}`}>
          <Ban size={10} /> {hasDisable ? "Disabled when..." : "Disable rule"}
        </button>
      </div>

      {/* Active condition builder */}
      {activeRule === "visibility" && (
        <div className="ml-6">
          <ConditionBuilder
            rule={ext.visibilityRule}
            onChange={r => onUpdate({ visibilityRule: r } as any)}
            availableFields={otherFields}
            label="Visible when"
            onClose={() => setActiveRule(null)}
          />
        </div>
      )}
      {activeRule === "required" && (
        <div className="ml-6">
          <ConditionBuilder
            rule={ext.requiredRule}
            onChange={r => onUpdate({ requiredRule: r } as any)}
            availableFields={otherFields}
            label="Required when"
            onClose={() => setActiveRule(null)}
          />
        </div>
      )}
      {activeRule === "disable" && (
        <div className="ml-6">
          <ConditionBuilder
            rule={ext.disableRule}
            onChange={r => onUpdate({ disableRule: r } as any)}
            availableFields={otherFields}
            label="Disabled when"
            onClose={() => setActiveRule(null)}
          />
        </div>
      )}

      {isSelect && (
        <div className="ml-6 space-y-2">
          <OptionSourcePicker field={field} sources={optionSources} onUpdate={onUpdate} />

          {field.type === "select" && (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] text-text-muted">Display</span>
              <button
                type="button"
                onClick={() => onUpdate({ display: undefined })}
                className={`text-[10px] px-1.5 py-0.5 rounded ${
                  field.display !== "radio" ? "bg-accent/10 text-accent" : "text-text-muted hover:text-text hover:bg-surface-2"
                }`}
              >
                Dropdown
              </button>
              <button
                type="button"
                onClick={() => onUpdate({ display: "radio" })}
                className={`text-[10px] px-1.5 py-0.5 rounded ${
                  field.display === "radio" ? "bg-accent/10 text-accent" : "text-text-muted hover:text-text hover:bg-surface-2"
                }`}
              >
                Radio
              </button>
            </div>
          )}

          {((field.type === "select" && field.display === "radio") || field.type === "multi_select") && (
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[10px] text-text-muted">Layout</span>
              <button
                type="button"
                onClick={() => onUpdate({ optionsLayout: undefined })}
                className={`text-[10px] px-1.5 py-0.5 rounded ${
                  field.optionsLayout !== "horizontal" ? "bg-accent/10 text-accent" : "text-text-muted hover:text-text hover:bg-surface-2"
                }`}
              >
                Vertical
              </button>
              <button
                type="button"
                onClick={() => onUpdate({ optionsLayout: "horizontal" })}
                className={`text-[10px] px-1.5 py-0.5 rounded ${
                  field.optionsLayout === "horizontal" ? "bg-accent/10 text-accent" : "text-text-muted hover:text-text hover:bg-surface-2"
                }`}
              >
                Horizontal
              </button>
            </div>
          )}

          {field.type === "multi_select" && (
            <div className="flex items-center gap-2">
              <label className="text-[10px] text-text-muted whitespace-nowrap">Max selections</label>
              <input
                type="number"
                min={1}
                value={field.maxSelect ?? ""}
                placeholder="Unlimited"
                onChange={e => {
                  const raw = e.target.value;
                  if (raw === "") {
                    onUpdate({ maxSelect: undefined });
                    return;
                  }
                  const parsed = Number.parseInt(raw, 10);
                  onUpdate({ maxSelect: Number.isFinite(parsed) && parsed > 0 ? parsed : undefined });
                }}
                className="w-20 text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent"
              />
            </div>
          )}

          {!field.optionSourceId && (
            <>
              <button type="button" onClick={() => setShowOpts(!showOpts)} className="text-[10px] text-accent hover:text-accent-hover">
                {showOpts ? "Hide options" : `Static options (${field.options?.length ?? 0})`}
              </button>
              {showOpts && (
                <div className="mt-1 space-y-1">
                  <div className="flex gap-1 text-[9px] text-text-muted">
                    <span className="flex-1">Option value (English — stored & used by rules)</span>
                    <span className="flex-1">Arabic label (optional)</span>
                    <span className="w-[18px]" />
                  </div>
                  {(field.options ?? []).map((opt, i) => (
                    <div key={i} className="flex gap-1">
                      <DebouncedRemoteInput
                        remoteValue={opt}
                        placeholder={`Option ${i + 1}`}
                        className="flex-1 text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent"
                        onPersist={(value) => {
                          const o = [...(field.options ?? [])];
                          o[i] = value;
                          onUpdate({ options: o });
                        }}
                      />
                      <DebouncedRemoteInput
                        remoteValue={field.optionsAr?.[i] ?? ""}
                        dir="rtl"
                        placeholder="التسمية بالعربية"
                        className="flex-1 text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent"
                        onPersist={(value) => {
                          const ar = [...(field.optionsAr ?? [])];
                          while (ar.length < (field.options?.length ?? 0)) ar.push("");
                          ar[i] = value;
                          onUpdate({ optionsAr: ar });
                        }}
                      />
                      <button type="button" onClick={() => {
                        const patch: Partial<FormFieldDef> = { options: (field.options ?? []).filter((_, k) => k !== i) };
                        if (field.optionsAr) patch.optionsAr = field.optionsAr.filter((_, k) => k !== i);
                        onUpdate(patch);
                      }}
                        className="p-0.5 text-text-muted hover:text-danger"><Trash2 size={11} /></button>
                    </div>
                  ))}
                  <button type="button" onClick={() => onUpdate({ options: [...(field.options ?? []), ""] })}
                    className="text-[10px] text-accent hover:text-accent-hover flex items-center gap-0.5"><Plus size={10} /> Add</button>
                </div>
              )}
            </>
          )}
        </div>
      )}

      {/* Cascade rule — available for any input-style field, since prefill
          targets often live on plain text/number/email fields. */}
      {(["select", "multi_select", "text", "textarea", "number", "email", "url", "phone", "tel"].includes(field.type as string)) && (
        <div className="ml-6">
          <CascadeRuleEditor field={field} allFields={allFields} onUpdate={onUpdate} />
        </div>
      )}

      {/* Table Group config */}
      {field.type === "table_group" && (
        <TableGroupConfigEditor field={field} onUpdate={onUpdate} />
      )}

      {/* Checklist config */}
      {field.type === "checklist" && (
        <ChecklistConfigEditor field={field} onUpdate={onUpdate} />
      )}

      {/* Approval config */}
      {field.type === "approval" && (
        <ApprovalConfigEditor field={field} onUpdate={onUpdate} />
      )}

      {/* Lookup config */}
      {field.type === "lookup" && (
        <LookupConfigEditor field={field} sources={optionSources} allFields={allFields} onUpdate={onUpdate} />
      )}

      {/* Formula config */}
      {field.type === "formula" && (
        <FormulaConfigEditor field={field} allFields={allFields} onUpdate={onUpdate} />
      )}

      {/* Variable config */}
      {field.type === "variable" && (
        <VariableConfigEditor field={field} allFields={allFields} onUpdate={onUpdate} />
      )}

      {/* Steps config */}
      {field.type === "steps" && (
        <StepsConfigEditor field={field} onUpdate={onUpdate} />
      )}

      {/* Attachment config */}
      {field.type === "attachment" && (
        <AttachmentConfigEditor field={field} onUpdate={onUpdate} />
      )}
    </div>
  );
}

function AttachmentConfigEditor({ field, onUpdate }: {
  field: FormFieldDef;
  onUpdate: (p: Partial<FormFieldDef>) => void;
}) {
  const cfg = field.attachmentConfig ?? { maxFiles: 10, maxFileSizeMB: 2 };
  const updateCfg = (patch: Record<string, unknown>) => onUpdate({ attachmentConfig: { ...cfg, ...patch } } as Partial<FormFieldDef>);
  return (
    <div className="ml-6 border border-border rounded-lg p-3 bg-surface-2/30 space-y-2">
      <span className="text-[10px] text-text-muted font-semibold uppercase">Attachment config</span>
      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Max files</label>
          <input type="number" min={1} max={50} value={cfg.maxFiles ?? 10}
            onChange={e => updateCfg({ maxFiles: Number(e.target.value) || 1 })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
        </div>
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Max size (MB)</label>
          <input type="number" min={1} max={5} step={0.5} value={cfg.maxFileSizeMB ?? 2}
            onChange={e => updateCfg({ maxFileSizeMB: Number(e.target.value) || 1 })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
        </div>
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Accept</label>
          <input type="text" value={cfg.accept ?? ""} placeholder="image/*,.pdf"
            onChange={e => updateCfg({ accept: e.target.value || undefined })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
        </div>
      </div>
    </div>
  );
}

function StepsConfigEditor({ field, onUpdate }: {
  field: FormFieldDef;
  onUpdate: (p: Partial<FormFieldDef>) => void;
}) {
  const cfg = field.stepsConfig ?? { defaultCount: 3, perRow: 3 };
  const updateCfg = (patch: Record<string, unknown>) => onUpdate({ stepsConfig: { ...cfg, ...patch } } as Partial<FormFieldDef>);
  return (
    <div className="ml-6 border border-border rounded-lg p-3 bg-surface-2/30 space-y-2">
      <span className="text-[10px] text-text-muted font-semibold uppercase">Steps config</span>
      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Initial count</label>
          <input type="number" min={1} max={50} value={cfg.defaultCount ?? 3}
            onChange={e => updateCfg({ defaultCount: Number(e.target.value) || 1 })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
        </div>
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Per row</label>
          <select value={cfg.perRow ?? 3}
            onChange={e => updateCfg({ perRow: Number(e.target.value) })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent">
            {[1, 2, 3, 4, 6].map(n => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Placeholder</label>
          <input type="text" value={cfg.itemPlaceholder ?? ""} placeholder="Step {n}"
            onChange={e => updateCfg({ itemPlaceholder: e.target.value })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
        </div>
      </div>
    </div>
  );
}

function OptionSourcePicker({ field, sources, onUpdate }: {
  field: FormFieldDef;
  sources: OptionSourceDTO[];
  onUpdate: (p: Partial<FormFieldDef>) => void;
}) {
  const companySlug = useCompanySlug();
  const params = useParams();
  const workspaceSlug = params?.workspaceSlug as string | undefined;
  const current = sources.find(s => s.id === field.optionSourceId);
  const TYPE_LABEL: Record<string, string> = { static: "List", base_table: "Table", entity_list: "Entities" };
  return (
    <div className="border border-border rounded-md bg-surface-2/40 px-2.5 py-2 space-y-1.5">
      <div className="flex items-center gap-2">
        <Database size={11} className="text-text-muted shrink-0" />
        <span className="text-[10px] uppercase tracking-wider text-text-muted">Option source</span>
        {workspaceSlug && (
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/forms/option-sources`}
            target="_blank"
            className="ml-auto text-[10px] text-accent hover:text-accent-hover"
          >
            Manage
          </Link>
        )}
      </div>
      <select
        value={field.optionSourceId ?? ""}
        onChange={(e) => onUpdate({ optionSourceId: e.target.value || undefined } as Partial<FormFieldDef>)}
        className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent"
      >
        <option value="">— Use static options below —</option>
        {sources.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name} ({TYPE_LABEL[s.type] ?? s.type}{s.type === "static" ? `, ${s.optionCount ?? 0}` : s.tableName ? `: ${s.tableName}` : ""})
          </option>
        ))}
      </select>
      {current && (
        <p className="text-[10px] text-text-muted">
          Bound to <span className="text-text">{current.name}</span>. Static options are ignored at render time.
        </p>
      )}
      {current?.extraColumns && current.extraColumns.length > 0 && (field.type === "select" || field.type === "multi_select") && (
        <div>
          <label className="text-[10px] uppercase tracking-wider text-text-muted block mb-1">
            Display label as
          </label>
          <select
            value={field.displayExtraColumn ?? ""}
            onChange={(e) => onUpdate({ displayExtraColumn: e.target.value || undefined } as Partial<FormFieldDef>)}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent"
          >
            <option value="">Primary label (default)</option>
            {current.extraColumns.map((c) => (
              <option key={c.alias} value={c.alias}>Extra: {c.alias}</option>
            ))}
          </select>
          <p className="text-[10px] text-text-muted mt-1">
            Dropdown will show <code className="font-mono">extra.{field.displayExtraColumn || "<alias>"}</code> from each option (falls back to the primary label when missing).
          </p>
        </div>
      )}
      {current?.extraColumns && current.extraColumns.length > 0 && (field.type === "select" || field.type === "multi_select") && (
        <div>
          <label className="text-[10px] uppercase tracking-wider text-text-muted block mb-1">
            Submit value as
          </label>
          <select
            value={field.returnExtraColumn ?? ""}
            onChange={(e) => onUpdate({ returnExtraColumn: e.target.value || undefined } as Partial<FormFieldDef>)}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent"
          >
            <option value="">Primary value (default)</option>
            {current.extraColumns.map((c) => (
              <option key={c.alias} value={c.alias}>Extra: {c.alias}</option>
            ))}
          </select>
          <p className="text-[10px] text-text-muted mt-1">
            The form will submit <code className="font-mono">extra.{field.returnExtraColumn || "<alias>"}</code> from the selected option. Display label and cascade filtering still use the primary value column.
          </p>
        </div>
      )}
      {sources.length === 0 && workspaceSlug && (
        <p className="text-[10px] text-text-muted">
          No option sources yet —{" "}
          <Link href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/forms/option-sources`} target="_blank" className="text-accent hover:underline">
            create one
          </Link>{" "}
          to share dropdown lists across forms.
        </p>
      )}
    </div>
  );
}

function ChecklistConfigEditor({ field, onUpdate }: { field: FormFieldDef; onUpdate: (p: Partial<FormFieldDef>) => void }) {
  const cfg = field.checklistConfig ?? { items: [], blockSubmitUntilComplete: true };
  const updateCfg = (patch: Record<string, unknown>) => onUpdate({ checklistConfig: { ...cfg, ...patch } } as any);
  const addItem = () => updateCfg({ items: [...cfg.items, { label: `Item ${cfg.items.length + 1}`, mandatory: true }] });
  const updateItem = (i: number, patch: Record<string, unknown>) => updateCfg({ items: cfg.items.map((item, j) => j === i ? { ...item, ...patch } : item) });
  const removeItem = (i: number) => updateCfg({ items: cfg.items.filter((_, j) => j !== i) });

  return (
    <div className="ml-6 border border-success/20 rounded-lg p-3 bg-success/5 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[10px] text-success font-semibold uppercase">Checklist Items</span>
        <label className="flex items-center gap-1 text-[10px] text-text-muted">
          <input type="checkbox" checked={cfg.blockSubmitUntilComplete} onChange={e => updateCfg({ blockSubmitUntilComplete: e.target.checked })} className="accent-success" />
          Block submit until all done
        </label>
      </div>
      {cfg.items.map((item: { label: string; mandatory: boolean; owner?: string; width?: string }, i: number) => (
        <div key={i} className="flex items-center gap-1.5 flex-wrap">
          <input type="text" value={item.label} placeholder="Checklist item"
            onChange={e => updateItem(i, { label: e.target.value })}
            className="flex-1 min-w-[140px] text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
          <input type="text" value={item.owner ?? ""} placeholder="Owner (role/user)"
            onChange={e => updateItem(i, { owner: e.target.value || undefined })}
            className="w-[120px] text-xs bg-bg border border-border rounded px-2 py-1 text-text-muted focus:outline-none focus:border-accent" />
          <select value={item.width ?? "full"}
            onChange={e => updateItem(i, { width: e.target.value })}
            className="text-xs bg-bg border border-border rounded px-1.5 py-1 text-text-muted focus:outline-none focus:border-accent w-[64px]"
            title="Item width within the checklist field">
            <option value="full">Full</option>
            <option value="1/2">1/2</option>
            <option value="1/3">1/3</option>
            <option value="1/4">1/4</option>
          </select>
          <label className="flex items-center gap-0.5 text-[9px] text-text-muted whitespace-nowrap">
            <input type="checkbox" checked={item.mandatory} onChange={e => updateItem(i, { mandatory: e.target.checked })} className="accent-success" /> Must
          </label>
          <button type="button" onClick={() => removeItem(i)} className="p-0.5 text-text-muted hover:text-danger"><Trash2 size={10} /></button>
        </div>
      ))}
      <button type="button" onClick={addItem} className="text-[10px] text-success flex items-center gap-0.5"><Plus size={9} /> Add item</button>
    </div>
  );
}

function LookupConfigEditor({ field, sources, allFields, onUpdate }: {
  field: FormFieldDef;
  sources: OptionSourceDTO[];
  allFields: FormFieldDef[];
  onUpdate: (p: Partial<FormFieldDef>) => void;
}) {
  const cfg = field.lookupConfig ?? { optionSourceId: "", keyFieldKey: "", column: "label" };
  const updateCfg = (patch: Record<string, unknown>) => onUpdate({ lookupConfig: { ...cfg, ...patch } } as Partial<FormFieldDef>);
  const source = sources.find(s => s.id === cfg.optionSourceId);
  const aliases = (source?.extraColumns ?? []).map(e => e.alias);
  const candidateKeys = allFields.filter(f => f.key !== field.key && (f.type === "select" || f.type === "multi_select" || f.type === "text" || f.type === "lookup" || f.type === "variable"));
  return (
    <div className="ml-6 border border-info/20 rounded-lg p-3 bg-info/5 space-y-2">
      <span className="text-[10px] text-info font-semibold uppercase">Lookup config</span>
      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Source</label>
          <select value={cfg.optionSourceId ?? ""} onChange={e => updateCfg({ optionSourceId: e.target.value, column: "label" })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent">
            <option value="">Select source...</option>
            {sources.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
          </select>
        </div>
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Key field</label>
          <select value={cfg.keyFieldKey ?? ""} onChange={e => updateCfg({ keyFieldKey: e.target.value })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent">
            <option value="">Select field...</option>
            {candidateKeys.map(f => <option key={f.key} value={f.key}>{f.label}</option>)}
          </select>
        </div>
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Read column</label>
          <select value={cfg.column ?? "label"} onChange={e => updateCfg({ column: e.target.value })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent">
            <option value="label">label (display)</option>
            <option value="value">value</option>
            {aliases.map(a => <option key={a} value={a}>extra: {a}</option>)}
          </select>
        </div>
      </div>
      {!source ? (
        <p className="text-[10px] text-text-muted">Pick an option source first.</p>
      ) : aliases.length === 0 && (cfg.column !== "label" && cfg.column !== "value") ? (
        <p className="text-[10px] text-warning">Source has no extra columns — only label/value are readable.</p>
      ) : (
        <p className="text-[10px] text-text-muted">
          When <code className="font-mono">{cfg.keyFieldKey || "<key>"}</code> matches a row's value, the chosen column is shown read-only and exposed as <code className="font-mono">{`{{${field.key}}}`}</code> for formulas.
        </p>
      )}
    </div>
  );
}

function FormulaConfigEditor({ field, allFields, onUpdate }: {
  field: FormFieldDef;
  allFields: FormFieldDef[];
  onUpdate: (p: Partial<FormFieldDef>) => void;
}) {
  const cfg = field.formulaConfig ?? { expression: "" };
  const updateCfg = (patch: Record<string, unknown>) => onUpdate({ formulaConfig: { ...cfg, ...patch } } as Partial<FormFieldDef>);
  const refs = allFields.filter(f => f.key !== field.key);
  return (
    <div className="ml-6 border border-accent/20 rounded-lg p-3 bg-accent/5 space-y-2">
      <span className="text-[10px] text-accent font-semibold uppercase">Formula</span>
      <input type="text" value={cfg.expression ?? ""} placeholder="{{segment_size}} * {{conversion_rate}} * {{avg_order_value}}"
        onChange={e => updateCfg({ expression: e.target.value })}
        className="w-full text-xs bg-bg border border-border rounded px-2 py-1.5 text-text font-mono focus:outline-none focus:border-accent" />
      <div className="grid grid-cols-3 gap-2">
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Decimals</label>
          <input type="number" value={cfg.decimals ?? 2} min={0} max={6}
            onChange={e => updateCfg({ decimals: e.target.value === "" ? undefined : Number(e.target.value) })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
        </div>
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Prefix</label>
          <input type="text" value={cfg.prefix ?? ""} placeholder="$ "
            onChange={e => updateCfg({ prefix: e.target.value })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
        </div>
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Suffix</label>
          <input type="text" value={cfg.suffix ?? ""} placeholder=" %"
            onChange={e => updateCfg({ suffix: e.target.value })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
        </div>
      </div>
      <p className="text-[10px] text-text-muted">
        Available refs:{" "}
        {refs.length === 0
          ? <em>No other fields yet.</em>
          : refs.map(f => <code key={f.key} className="font-mono mr-1.5 bg-surface-2/60 px-1 py-0.5 rounded">{`{{${f.key}}}`}</code>)}
      </p>
      <p className="text-[10px] text-text-muted">Operators: <code className="font-mono">+ - * / ( )</code>. Non-numeric inputs become 0.</p>
    </div>
  );
}

function VariableConfigEditor({ field, allFields, onUpdate }: {
  field: FormFieldDef;
  allFields: FormFieldDef[];
  onUpdate: (p: Partial<FormFieldDef>) => void;
}) {
  const cfg = field.variableConfig ?? { mode: "text" as const, value: "" };
  const updateCfg = (patch: Record<string, unknown>) => onUpdate({ variableConfig: { ...cfg, ...patch } } as Partial<FormFieldDef>);
  const refs = allFields.filter(f => f.key !== field.key);
  return (
    <div className="ml-6 border border-text-muted/30 rounded-lg p-3 bg-surface-2/40 space-y-2">
      <div className="flex items-center justify-between">
        <span className="text-[10px] text-text-muted font-semibold uppercase">Variable</span>
        <span className="text-[10px] text-text-muted italic">Hidden on the form. Available as <code className="font-mono">{`{{${field.key}}}`}</code></span>
      </div>
      <div className="flex items-center gap-2">
        <label className="text-[10px] text-text-muted">Mode</label>
        <select value={cfg.mode}
          onChange={e => updateCfg({ mode: e.target.value })}
          className="text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent">
          <option value="text">Text (literal)</option>
          <option value="formula">Formula (computed)</option>
        </select>
      </div>
      <input
        type="text"
        value={cfg.value}
        placeholder={cfg.mode === "formula" ? "{{segment_size}} * 0.05" : "any literal text or number"}
        onChange={e => updateCfg({ value: e.target.value })}
        className={`w-full text-xs bg-bg border border-border rounded px-2 py-1.5 text-text focus:outline-none focus:border-accent ${cfg.mode === "formula" ? "font-mono" : ""}`}
      />
      {cfg.mode === "formula" && (
        <p className="text-[10px] text-text-muted">
          Available refs:{" "}
          {refs.length === 0
            ? <em>No other fields yet.</em>
            : refs.map(f => <code key={f.key} className="font-mono mr-1.5 bg-surface-2/60 px-1 py-0.5 rounded">{`{{${f.key}}}`}</code>)}
        </p>
      )}
    </div>
  );
}

function ApprovalConfigEditor({ field, onUpdate }: { field: FormFieldDef; onUpdate: (p: Partial<FormFieldDef>) => void }) {
  const cfg = field.approvalConfig ?? { actions: ["approve", "reject"], ownerUserId: "" };
  const updateCfg = (patch: Record<string, unknown>) => onUpdate({ approvalConfig: { ...cfg, ...patch } } as any);

  return (
    <div className="ml-6 border border-warning/20 rounded-lg p-3 bg-warning/5 space-y-2">
      <span className="text-[10px] text-warning font-semibold uppercase">Approval Config</span>
      <div className="grid grid-cols-2 gap-2">
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Owner (user ID)</label>
          <input type="text" value={cfg.ownerUserId ?? ""} placeholder="User ID or leave empty"
            onChange={e => updateCfg({ ownerUserId: e.target.value })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
        </div>
        <div>
          <label className="text-[10px] text-text-muted block mb-0.5">Or role</label>
          <input type="text" value={cfg.ownerRole ?? ""} placeholder="Role name"
            onChange={e => updateCfg({ ownerRole: e.target.value })}
            className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
        </div>
      </div>
      <div>
        <label className="text-[10px] text-text-muted block mb-0.5">Lock section on approve</label>
        <input type="text" value={cfg.locksSection ?? ""} placeholder="Section slug"
          onChange={e => updateCfg({ locksSection: e.target.value })}
          className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
      </div>
      <div className="flex items-center gap-2">
        {(["approve", "reject", "request_changes"] as const).map(a => (
          <label key={a} className="flex items-center gap-1 text-[10px] text-text-muted">
            <input type="checkbox" checked={(cfg.actions ?? []).includes(a)}
              onChange={e => {
                const acts = cfg.actions ?? [];
                updateCfg({ actions: e.target.checked ? [...acts, a] : acts.filter((x: string) => x !== a) });
              }} className="accent-warning" />
            {a.replace("_", " ")}
          </label>
        ))}
      </div>
    </div>
  );
}

function TableGroupConfigEditor({ field, onUpdate }: { field: FormFieldDef; onUpdate: (p: Partial<FormFieldDef>) => void }) {
  const cfg = field.tableGroupConfig ?? { subFields: [], minRows: 1, maxRows: 5, defaultRows: 1, reorderable: true, allowAddRemove: true };

  const updateCfg = (patch: Record<string, unknown>) => {
    onUpdate({ tableGroupConfig: { ...cfg, ...patch } } as any);
  };

  const addSubField = () => {
    const n = cfg.subFields.length + 1;
    updateCfg({ subFields: [...cfg.subFields, { key: `sub_${n}_${Date.now()}`, type: "text", label: `Column ${n}`, required: false }] });
  };

  const updateSubField = (idx: number, patch: Partial<FormFieldDef>) => {
    updateCfg({ subFields: cfg.subFields.map((f, i) => i === idx ? { ...f, ...patch } : f) });
  };

  const removeSubField = (idx: number) => {
    updateCfg({ subFields: cfg.subFields.filter((_, i) => i !== idx) });
  };

  const subFieldTypes = FIELD_TYPES.filter(t => t.value !== "table_group");

  return (
    <div className="ml-6 border border-info/20 rounded-lg p-3 bg-info/5 space-y-3">
      <div className="text-[10px] text-info font-semibold uppercase">Table Group Config</div>

      {/* Row settings */}
      <div className="flex items-center gap-3 flex-wrap">
        <label className="flex items-center gap-1 text-[10px] text-text-muted">
          Min <input type="number" value={cfg.minRows} min={0} max={20}
            onChange={e => updateCfg({ minRows: Number(e.target.value) })}
            className="w-12 text-xs bg-bg border border-border rounded px-1 py-0.5 text-text text-center" />
        </label>
        <label className="flex items-center gap-1 text-[10px] text-text-muted">
          Max <input type="number" value={cfg.maxRows} min={1} max={50}
            onChange={e => updateCfg({ maxRows: Number(e.target.value) })}
            className="w-12 text-xs bg-bg border border-border rounded px-1 py-0.5 text-text text-center" />
        </label>
        <label className="flex items-center gap-1 text-[10px] text-text-muted">
          Default <input type="number" value={cfg.defaultRows} min={0} max={cfg.maxRows}
            onChange={e => updateCfg({ defaultRows: Number(e.target.value) })}
            className="w-12 text-xs bg-bg border border-border rounded px-1 py-0.5 text-text text-center" />
        </label>
        <label className="flex items-center gap-1 text-[10px] text-text-muted">
          <input type="checkbox" checked={cfg.reorderable} onChange={e => updateCfg({ reorderable: e.target.checked })} className="accent-accent" /> Reorder
        </label>
        <label className="flex items-center gap-1 text-[10px] text-text-muted">
          <input type="checkbox" checked={cfg.allowAddRemove} onChange={e => updateCfg({ allowAddRemove: e.target.checked })} className="accent-accent" /> +/- Rows
        </label>
      </div>

      {/* Row label template */}
      <div>
        <label className="text-[10px] text-text-muted block mb-0.5">Row label template</label>
        <input type="text" value={cfg.rowLabelTemplate ?? ""} placeholder="e.g. Button {{index}}"
          onChange={e => updateCfg({ rowLabelTemplate: e.target.value })}
          className="w-full text-xs bg-bg border border-border rounded px-2 py-1 text-text placeholder:text-text-muted focus:outline-none focus:border-accent" />
      </div>

      {/* Sub-fields */}
      <div>
        <div className="text-[10px] text-text-muted mb-1">Columns</div>
        <div className="space-y-1">
          {cfg.subFields.map((sf: FormFieldDef, i: number) => (
            <div key={i} className="flex items-center gap-1.5">
              <input type="text" value={sf.label} placeholder="Column name"
                onChange={e => updateSubField(i, { label: e.target.value })}
                className="flex-1 text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent" />
              <select value={sf.type} onChange={e => updateSubField(i, { type: e.target.value as FormFieldType })}
                className="text-xs bg-bg border border-border rounded px-1.5 py-1 text-text focus:outline-none focus:border-accent w-[90px]">
                {subFieldTypes.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
              <label className="flex items-center gap-0.5 text-[9px] text-text-muted">
                <input type="checkbox" checked={sf.required} onChange={e => updateSubField(i, { required: e.target.checked })} className="accent-accent" /> Req
              </label>
              <button type="button" onClick={() => removeSubField(i)} className="p-0.5 text-text-muted hover:text-danger"><Trash2 size={10} /></button>
            </div>
          ))}
        </div>
        <button type="button" onClick={addSubField}
          className="text-[10px] text-info hover:text-info flex items-center gap-0.5 mt-1"><Plus size={9} /> Add column</button>
      </div>
    </div>
  );
}
