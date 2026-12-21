"use client";

import { useState } from "react";
import { Plus, Trash2, Zap, X } from "lucide-react";
import { AUTOMATION_TRIGGER_TYPES, AUTOMATION_ACTION_TYPES } from "@axon/shared-types";
import type { AutomationActionDef, AutomationTriggerType } from "@axon/shared-types";

type Props = {
  initialName?: string;
  initialTriggerType?: AutomationTriggerType;
  initialTriggerConfig?: Record<string, unknown>;
  initialActions?: AutomationActionDef[];
  onSave: (data: { name: string; triggerType: string; triggerConfig: Record<string, unknown>; actions: AutomationActionDef[] }) => void;
  onCancel: () => void;
  isSaving?: boolean;
};

const triggerLabels: Record<string, string> = {
  "page.created": "Page Created",
  "page.updated": "Page Updated",
  "page.property_changed": "Property Changed",
  "page.status_changed": "Status Changed",
  "page.published": "Page Published",
  "button.clicked": "Button Clicked",
  "form.submitted": "Form Submitted",
  "schedule.fired": "Schedule Fired",
};

const actionLabels: Record<string, string> = {
  create_task: "Create Task",
  update_record: "Update Record",
  send_notification: "Send Notification",
  move_page: "Move Page",
  change_status: "Change Status",
  call_webhook: "Call Webhook",
  instantiate_template: "Create Page from Template",
  create_project: "Create Project",
  create_base_record: "Create Record",
  schedule_routine: "Schedule Routine",
  send_email: "Send Email",
  post_to_space: "Post to Space",
};

export default function AutomationEditor({ initialName, initialTriggerType, initialTriggerConfig, initialActions, onSave, onCancel, isSaving }: Props) {
  const [name, setName] = useState(initialName ?? "");
  const [triggerType, setTriggerType] = useState<string>(initialTriggerType ?? "page.status_changed");
  const [triggerConfig, setTriggerConfig] = useState<Record<string, unknown>>(initialTriggerConfig ?? {});
  const [actions, setActions] = useState<AutomationActionDef[]>(initialActions ?? []);

  const addAction = () => {
    setActions(prev => [...prev, { type: "send_notification", config: {}, order: prev.length }]);
  };

  const updateAction = (i: number, field: Partial<AutomationActionDef>) => {
    setActions(prev => prev.map((a, idx) => idx === i ? { ...a, ...field } : a));
  };

  const removeAction = (i: number) => {
    setActions(prev => prev.filter((_, idx) => idx !== i).map((a, idx) => ({ ...a, order: idx })));
  };

  const inputClass = "w-full px-3 py-1.5 text-sm bg-bg border border-border rounded-lg text-text focus:outline-none focus:border-accent";

  return (
    <div className="border border-border rounded-xl p-5 bg-surface space-y-4">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Zap size={16} className="text-accent" />
          <h3 className="text-sm font-medium text-text">Automation</h3>
        </div>
        <button type="button" onClick={onCancel} className="p-1 rounded hover:bg-surface-2 text-text-muted"><X size={14} /></button>
      </div>

      <div>
        <label className="block text-xs text-text-muted mb-1">Name</label>
        <input type="text" value={name} onChange={e => setName(e.target.value)} className={inputClass} placeholder="e.g. Notify on publish" />
      </div>

      <div>
        <label className="block text-xs text-text-muted mb-1">Trigger</label>
        <select value={triggerType} onChange={e => setTriggerType(e.target.value)} className={inputClass}>
          {AUTOMATION_TRIGGER_TYPES.map(t => <option key={t} value={t}>{triggerLabels[t] ?? t}</option>)}
        </select>
      </div>

      {triggerType === "page.status_changed" && (
        <div>
          <label className="block text-xs text-text-muted mb-1">When status becomes</label>
          <input type="text" value={(triggerConfig.status as string) ?? ""} onChange={e => setTriggerConfig({ ...triggerConfig, status: e.target.value })} className={inputClass} placeholder="e.g. published" />
        </div>
      )}

      <div>
        <label className="block text-xs text-text-muted mb-2">Actions</label>
        <div className="space-y-2">
          {actions.map((action, i) => (
            <div key={i} className="flex items-center gap-2 p-3 bg-surface-2 rounded-lg border border-border">
              <select value={action.type} onChange={e => updateAction(i, { type: e.target.value as AutomationActionDef["type"], config: {} })} className={`${inputClass} max-w-[180px]`}>
                {AUTOMATION_ACTION_TYPES.map(t => <option key={t} value={t}>{actionLabels[t] ?? t}</option>)}
              </select>
              {action.type === "create_task" && (
                <input type="text" value={(action.config.title as string) ?? ""} onChange={e => updateAction(i, { config: { ...action.config, title: e.target.value } })} className={`${inputClass} flex-1`} placeholder="Task title" />
              )}
              {action.type === "send_notification" && (
                <input type="text" value={(action.config.message as string) ?? ""} onChange={e => updateAction(i, { config: { ...action.config, message: e.target.value } })} className={`${inputClass} flex-1`} placeholder="Message" />
              )}
              <button type="button" onClick={() => removeAction(i)} className="p-1 text-text-muted hover:text-danger"><Trash2 size={14} /></button>
            </div>
          ))}
          <button type="button" onClick={addAction} className="flex items-center gap-2 px-3 py-2 text-xs text-text-muted hover:text-text border border-dashed border-border rounded-lg hover:border-accent w-full justify-center">
            <Plus size={12} />
            Add Action
          </button>
        </div>
      </div>

      <div className="flex justify-end gap-2 pt-2">
        <button type="button" onClick={onCancel} className="px-4 py-2 text-sm text-text-muted hover:text-text rounded-lg hover:bg-surface-2">Cancel</button>
        <button type="button" onClick={() => onSave({ name, triggerType, triggerConfig, actions })} disabled={isSaving || !name} className="px-4 py-2 text-sm bg-accent text-white rounded-lg hover:bg-accent-hover disabled:opacity-50">
          {isSaving ? "Saving..." : "Save"}
        </button>
      </div>
    </div>
  );
}
