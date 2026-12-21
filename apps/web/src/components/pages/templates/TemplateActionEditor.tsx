"use client";

import { Plus, Trash2, GripVertical } from "lucide-react";
import { TEMPLATE_ACTION_TYPES } from "@axon/shared-types";
import type { TemplateActionDef } from "@axon/shared-types";

type Props = {
  actions: TemplateActionDef[];
  onChange: (actions: TemplateActionDef[]) => void;
};

export default function TemplateActionEditor({ actions, onChange }: Props) {
  const handleAdd = () => {
    onChange([...actions, { type: "create_project" as const, config: {}, order: actions.length }]);
  };

  const handleUpdate = (index: number, field: Partial<TemplateActionDef>) => {
    const updated = [...actions];
    updated[index] = { ...updated[index]!, ...field } as TemplateActionDef;
    onChange(updated);
  };

  const handleRemove = (index: number) => {
    onChange(actions.filter((_, i) => i !== index).map((a, i) => ({ ...a, order: i })));
  };

  const inputClass = "w-full px-3 py-1.5 text-sm bg-bg border border-border rounded-lg text-text focus:outline-none focus:border-accent";

  const actionLabels: Record<string, string> = {
    create_project: "Create Project",
    create_records: "Create Records",
    create_tasks: "Create Tasks",
    create_table: "Create Data Table",
    create_routine: "Create Routine",
    bind_embeds: "Bind Embeds",
    schedule_routine: "Schedule Routine",
    add_members: "Add Members",
  };

  return (
    <div className="space-y-3">
      {actions.map((action, i) => (
        <div key={i} className="border border-border rounded-lg p-4 bg-surface-2">
          <div className="flex items-start gap-3">
            <GripVertical size={14} className="text-text-muted mt-2 cursor-grab flex-shrink-0" />
            <div className="flex-1 space-y-3">
              <div className="flex items-center gap-3">
                <select value={action.type} onChange={e => handleUpdate(i, { type: e.target.value as TemplateActionDef["type"], config: {} })} className={`${inputClass} max-w-[200px]`}>
                  {TEMPLATE_ACTION_TYPES.map(t => <option key={t} value={t}>{actionLabels[t] ?? t}</option>)}
                </select>
                <span className="text-xs text-text-muted">#{i + 1}</span>
              </div>

              {action.type === "create_project" && (
                <div className="space-y-2">
                  <input type="text" value={(action.config.name as string) ?? ""} onChange={e => handleUpdate(i, { config: { ...action.config, name: e.target.value } })} className={inputClass} placeholder="Project name (use {{variable}})" />
                  <input type="text" value={((action.config.sections as string[]) ?? []).join(", ")} onChange={e => handleUpdate(i, { config: { ...action.config, sections: e.target.value.split(",").map(s => s.trim()).filter(Boolean) } })} className={inputClass} placeholder="Sections (comma-separated)" />
                </div>
              )}

              {action.type === "create_records" && (
                <div className="space-y-2">
                  <input type="text" value={(action.config.tableId as string) ?? ""} onChange={e => handleUpdate(i, { config: { ...action.config, tableId: e.target.value } })} className={inputClass} placeholder="Target Base Table ID" />
                  <p className="text-xs text-text-muted">Records will be created with resolved variable values.</p>
                </div>
              )}

              {action.type === "create_tasks" && (
                <input type="text" value={(action.config.projectId as string) ?? ""} onChange={e => handleUpdate(i, { config: { ...action.config, projectId: e.target.value } })} className={inputClass} placeholder="Target Project ID" />
              )}

              {action.type === "schedule_routine" && (
                <div className="grid grid-cols-2 gap-2">
                  <input type="text" value={(action.config.name as string) ?? ""} onChange={e => handleUpdate(i, { config: { ...action.config, name: e.target.value } })} className={inputClass} placeholder="Routine name" />
                  <input type="text" value={(action.config.cadence as string) ?? ""} onChange={e => handleUpdate(i, { config: { ...action.config, cadence: e.target.value } })} className={inputClass} placeholder="Cadence (e.g. weekly)" />
                </div>
              )}

              {action.type === "create_table" && (
                <div className="space-y-2">
                  <input type="text" value={(action.config.name as string) ?? ""} onChange={e => handleUpdate(i, { config: { ...action.config, name: e.target.value } })} className={inputClass} placeholder="Table name (use {{variable}})" />
                  <input type="text" value={(action.config.outputKey as string) ?? ""} onChange={e => handleUpdate(i, { config: { ...action.config }, outputKey: e.target.value } as Partial<TemplateActionDef>)} className={inputClass} placeholder="Output key (e.g. table_1)" />
                  <p className="text-[10px] text-text-muted">Add fields as JSON array: [{'"'}name{'"'}: {'"'}Field{'"'}, {'"'}type{'"'}: {'"'}text{'"'}]</p>
                </div>
              )}

              {action.type === "create_routine" && (
                <div className="space-y-2">
                  <input type="text" value={(action.config.name as string) ?? ""} onChange={e => handleUpdate(i, { config: { ...action.config, name: e.target.value } })} className={inputClass} placeholder="Routine name (use {{variable}})" />
                  <select value={(action.config.frequency as string) ?? "WEEKLY"} onChange={e => handleUpdate(i, { config: { ...action.config, frequency: e.target.value } })} className={inputClass}>
                    <option value="DAILY">Daily</option>
                    <option value="WEEKLY">Weekly</option>
                    <option value="BIWEEKLY">Biweekly</option>
                    <option value="MONTHLY">Monthly</option>
                    <option value="QUARTERLY">Quarterly</option>
                  </select>
                  <input type="text" value={(action.config.outputKey as string) ?? ""} onChange={e => handleUpdate(i, { config: { ...action.config }, outputKey: e.target.value } as Partial<TemplateActionDef>)} className={inputClass} placeholder="Output key (e.g. routine_1)" />
                </div>
              )}

              {action.type === "bind_embeds" && (
                <p className="text-xs text-text-muted">Binds embed blocks to entities created by earlier actions. Configure bindings as JSON: [{'"'}blockPosition{'"'}: 3, {'"'}sourceKey{'"'}: {'"'}project_1{'"'}]</p>
              )}

              {action.type === "add_members" && (
                <input type="text" value={((action.config.userIds as string[]) ?? []).join(", ")} onChange={e => handleUpdate(i, { config: { ...action.config, userIds: e.target.value.split(",").map(s => s.trim()).filter(Boolean) } })} className={inputClass} placeholder="User IDs (comma-separated)" />
              )}
            </div>
            <button type="button" onClick={() => handleRemove(i)} className="p-1 text-text-muted hover:text-danger rounded hover:bg-surface flex-shrink-0">
              <Trash2 size={14} />
            </button>
          </div>
        </div>
      ))}

      <button type="button" onClick={handleAdd} className="flex items-center gap-2 px-4 py-2 text-sm text-text-muted hover:text-text border border-dashed border-border rounded-lg hover:border-accent w-full justify-center">
        <Plus size={14} />
        Add Action
      </button>
    </div>
  );
}
