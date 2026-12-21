"use client";

import { useEffect, useState } from "react";
import * as Dialog from "@radix-ui/react-dialog";
import { X, Plus, Trash2, Edit3 } from "lucide-react";
import type { BaseField } from "@axon/shared-types";
import { api } from "../../lib/api-client";

type Trigger = "created" | "updated" | "deleted";
type Op = "equals" | "not_equals" | "is_empty" | "is_not_empty" | "contains" | "gt" | "lt";
type Condition = { fieldId: string; op: Op; value?: unknown };
type Action = { type: "set"; fieldId: string; value: unknown } | { type: "soft_delete" };

type Rule = {
  id: string;
  name: string;
  trigger: Trigger;
  conditions: Condition[];
  actions: Action[];
  isActive: boolean;
};

type Props = {
  tableId: string;
  fields: BaseField[];
  onClose: () => void;
};

export function TableRulesDialog({ tableId, fields, onClose }: Props) {
  const [rules, setRules] = useState<Rule[]>([]);
  const [editing, setEditing] = useState<Rule | null>(null);
  const [creating, setCreating] = useState(false);

  const refresh = async () => {
    const data = await api.get<Rule[]>(`/base-tables/${tableId}/rules`);
    setRules(data);
  };

  useEffect(() => {
    void refresh();
  }, [tableId]);

  const handleCreate = async (rule: Omit<Rule, "id" | "isActive">) => {
    await api.post(`/base-tables/${tableId}/rules`, rule);
    setCreating(false);
    await refresh();
  };
  const handleUpdate = async (id: string, patch: Partial<Rule>) => {
    await api.patch(`/base-table-rules/${id}`, patch);
    setEditing(null);
    await refresh();
  };
  const handleDelete = async (id: string) => {
    if (!confirm("Delete this rule?")) return;
    await api.delete(`/base-table-rules/${id}`);
    await refresh();
  };

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 bg-black/60 z-50" />
        <Dialog.Content className="fixed top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-full max-w-2xl max-h-[85vh] bg-surface border border-border rounded-lg shadow-2xl z-50 flex flex-col">
          <div className="px-4 py-3 border-b border-border flex items-center justify-between">
            <Dialog.Title className="text-sm font-semibold text-text">Automation rules</Dialog.Title>
            <button onClick={onClose} className="text-text-muted hover:text-text">
              <X size={16} />
            </button>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-3">
            {creating && (
              <RuleEditor
                fields={fields}
                onCancel={() => setCreating(false)}
                onSave={(rule) => void handleCreate(rule)}
              />
            )}
            {editing && !creating && (
              <RuleEditor
                fields={fields}
                rule={editing}
                onCancel={() => setEditing(null)}
                onSave={(rule) => void handleUpdate(editing.id, rule)}
              />
            )}

            {rules.length === 0 && !creating && !editing && (
              <p className="text-center text-sm text-text-muted py-8">
                No rules yet. Create one to automate field updates or auto-delete records.
              </p>
            )}

            {rules.map((r) => (
              <div
                key={r.id}
                className="flex items-start gap-3 p-3 rounded-md border border-border bg-bg"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-sm font-medium text-text">{r.name}</span>
                    <span className="text-xs px-1.5 py-0.5 rounded bg-surface-2 text-text-muted">
                      on {r.trigger}
                    </span>
                    {!r.isActive && (
                      <span className="text-xs px-1.5 py-0.5 rounded bg-warning/10 text-warning">
                        Paused
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-text-muted mt-1">
                    {r.conditions.length === 0
                      ? "No conditions (always fires)"
                      : `${r.conditions.length} condition${r.conditions.length === 1 ? "" : "s"}`}
                    {" · "}
                    {r.actions.length} action{r.actions.length === 1 ? "" : "s"}
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() =>
                    void handleUpdate(r.id, { isActive: !r.isActive })
                  }
                  className="text-xs text-text-muted hover:text-text px-2"
                >
                  {r.isActive ? "Pause" : "Resume"}
                </button>
                <button
                  type="button"
                  onClick={() => setEditing(r)}
                  className="text-text-muted hover:text-text"
                  title="Edit"
                >
                  <Edit3 size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => void handleDelete(r.id)}
                  className="text-text-muted hover:text-danger"
                  title="Delete"
                >
                  <Trash2 size={14} />
                </button>
              </div>
            ))}
          </div>

          <div className="px-4 py-3 border-t border-border flex justify-between">
            <button
              type="button"
              onClick={() => {
                setCreating(true);
                setEditing(null);
              }}
              disabled={creating}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded bg-accent text-white text-xs hover:bg-accent-hover disabled:opacity-50"
            >
              <Plus size={14} /> New rule
            </button>
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 text-xs rounded text-text-muted hover:text-text hover:bg-surface-2"
            >
              Close
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

function RuleEditor({
  fields,
  rule,
  onCancel,
  onSave,
}: {
  fields: BaseField[];
  rule?: Rule;
  onCancel: () => void;
  onSave: (rule: Omit<Rule, "id" | "isActive">) => void;
}) {
  const [name, setName] = useState(rule?.name ?? "");
  const [trigger, setTrigger] = useState<Trigger>(rule?.trigger ?? "updated");
  const [conditions, setConditions] = useState<Condition[]>(rule?.conditions ?? []);
  const [actions, setActions] = useState<Action[]>(
    rule?.actions ?? [{ type: "set", fieldId: fields[0]?.id ?? "", value: "" }],
  );

  const canSave =
    name.trim() !== "" && actions.length > 0 && actions.every((a) =>
      a.type === "soft_delete" ? true : !!a.fieldId,
    );

  return (
    <div className="p-3 rounded-md border border-accent/40 bg-accent/5 space-y-3">
      <input
        autoFocus
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        placeholder="Rule name (e.g. Auto-tag VIPs)"
        className="w-full px-2 py-1.5 text-sm bg-bg border border-border rounded text-text"
      />

      <div className="flex items-center gap-2 text-xs text-text-muted">
        <span>When record is</span>
        <select
          value={trigger}
          onChange={(e) => setTrigger(e.target.value as Trigger)}
          className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
        >
          <option value="created">created</option>
          <option value="updated">updated</option>
          <option value="deleted">deleted</option>
        </select>
      </div>

      <div>
        <div className="text-[10px] uppercase tracking-wide text-text-muted mb-1">If…</div>
        {conditions.map((c, i) => (
          <div key={i} className="flex items-center gap-1.5 mb-1">
            <select
              value={c.fieldId}
              onChange={(e) => {
                const next = [...conditions];
                next[i] = { ...next[i]!, fieldId: e.target.value };
                setConditions(next);
              }}
              className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
            >
              <option value="">field…</option>
              {fields.map((f) => (
                <option key={f.id} value={f.id}>{f.name}</option>
              ))}
            </select>
            <select
              value={c.op}
              onChange={(e) => {
                const next = [...conditions];
                next[i] = { ...next[i]!, op: e.target.value as Op };
                setConditions(next);
              }}
              className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
            >
              <option value="equals">=</option>
              <option value="not_equals">≠</option>
              <option value="contains">contains</option>
              <option value="is_empty">is empty</option>
              <option value="is_not_empty">is not empty</option>
              <option value="gt">&gt;</option>
              <option value="lt">&lt;</option>
            </select>
            {c.op !== "is_empty" && c.op !== "is_not_empty" && (
              <input
                type="text"
                value={(c.value as string) ?? ""}
                onChange={(e) => {
                  const next = [...conditions];
                  next[i] = { ...next[i]!, value: e.target.value };
                  setConditions(next);
                }}
                className="flex-1 px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                placeholder="value"
              />
            )}
            <button
              type="button"
              onClick={() => setConditions(conditions.filter((_, idx) => idx !== i))}
              className="text-text-muted hover:text-danger"
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() =>
            setConditions([...conditions, { fieldId: fields[0]?.id ?? "", op: "equals", value: "" }])
          }
          className="text-xs text-accent hover:underline"
        >
          + add condition
        </button>
      </div>

      <div>
        <div className="text-[10px] uppercase tracking-wide text-text-muted mb-1">Then…</div>
        {actions.map((a, i) => (
          <div key={i} className="flex items-center gap-1.5 mb-1">
            <select
              value={a.type}
              onChange={(e) => {
                const next = [...actions];
                if (e.target.value === "soft_delete") {
                  next[i] = { type: "soft_delete" };
                } else {
                  next[i] = { type: "set", fieldId: fields[0]?.id ?? "", value: "" };
                }
                setActions(next);
              }}
              className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
            >
              <option value="set">Set field</option>
              <option value="soft_delete">Delete record</option>
            </select>
            {a.type === "set" && (
              <>
                <select
                  value={a.fieldId}
                  onChange={(e) => {
                    const next = [...actions];
                    next[i] = { ...a, fieldId: e.target.value };
                    setActions(next);
                  }}
                  className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                >
                  <option value="">field…</option>
                  {fields.map((f) => (
                    <option key={f.id} value={f.id}>{f.name}</option>
                  ))}
                </select>
                <input
                  type="text"
                  value={(a.value as string) ?? ""}
                  onChange={(e) => {
                    const next = [...actions];
                    next[i] = { ...a, value: e.target.value };
                    setActions(next);
                  }}
                  className="flex-1 px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                  placeholder="value"
                />
              </>
            )}
            <button
              type="button"
              onClick={() => setActions(actions.filter((_, idx) => idx !== i))}
              className="text-text-muted hover:text-danger"
            >
              <Trash2 size={12} />
            </button>
          </div>
        ))}
        <button
          type="button"
          onClick={() =>
            setActions([...actions, { type: "set", fieldId: fields[0]?.id ?? "", value: "" }])
          }
          className="text-xs text-accent hover:underline"
        >
          + add action
        </button>
      </div>

      <div className="flex justify-end gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="px-3 py-1.5 text-xs rounded text-text-muted hover:text-text hover:bg-surface-2"
        >
          Cancel
        </button>
        <button
          type="button"
          disabled={!canSave}
          onClick={() =>
            onSave({
              name: name.trim(),
              trigger,
              conditions: conditions.filter((c) => c.fieldId),
              actions: actions.filter((a) =>
                a.type === "soft_delete" ? true : a.fieldId,
              ),
            })
          }
          className="px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
        >
          Save
        </button>
      </div>
    </div>
  );
}
