"use client";

import { useState } from "react";
import { X, Plus, Check } from "lucide-react";

type ChecklistItem = { text: string; checked: boolean };

type Props = {
  value: ChecklistItem[];
  onChange: (val: ChecklistItem[]) => void;
  readOnly?: boolean;
};

const MAX_ITEMS = 100;

export function ChecklistField({ value, onChange, readOnly }: Props) {
  const [newText, setNewText] = useState("");
  const [editingIdx, setEditingIdx] = useState<number | null>(null);
  const [editText, setEditText] = useState("");

  const items = Array.isArray(value) ? value : [];
  const doneCount = items.filter((i) => i.checked).length;

  const toggle = (idx: number) => {
    const next = items.map((item, i) =>
      i === idx ? { ...item, checked: !item.checked } : item,
    );
    onChange(next);
  };

  const remove = (idx: number) => {
    onChange(items.filter((_, i) => i !== idx));
  };

  const add = () => {
    const text = newText.trim();
    if (!text || items.length >= MAX_ITEMS) return;
    onChange([...items, { text, checked: false }]);
    setNewText("");
  };

  const startEdit = (idx: number) => {
    if (readOnly) return;
    setEditingIdx(idx);
    setEditText(items[idx]!.text);
  };

  const commitEdit = () => {
    if (editingIdx === null) return;
    const text = editText.trim();
    if (!text) {
      remove(editingIdx);
    } else {
      const next = items.map((item, i) =>
        i === editingIdx ? { ...item, text } : item,
      );
      onChange(next);
    }
    setEditingIdx(null);
    setEditText("");
  };

  return (
    <div className="space-y-1">
      {/* Counter */}
      <div className="text-[11px] text-text-muted tabular-nums">
        {doneCount}/{items.length} done
      </div>

      {/* Items */}
      <div className="space-y-0.5">
        {items.map((item, idx) => (
          <div
            key={idx}
            className="flex items-center gap-2 group px-2 py-1 rounded-md bg-surface-2 hover:bg-surface-2/80"
          >
            <button
              type="button"
              onClick={() => toggle(idx)}
              disabled={readOnly}
              className={`flex-shrink-0 w-4 h-4 rounded border flex items-center justify-center transition-colors ${
                item.checked
                  ? "bg-success border-success"
                  : "border-border hover:border-text-muted"
              } ${readOnly ? "cursor-default" : "cursor-pointer"}`}
            >
              {item.checked && <Check size={10} className="text-bg" />}
            </button>

            {editingIdx === idx ? (
              <input
                type="text"
                value={editText}
                autoFocus
                onChange={(e) => setEditText(e.target.value)}
                onBlur={commitEdit}
                onKeyDown={(e) => {
                  if (e.key === "Enter") commitEdit();
                  if (e.key === "Escape") {
                    setEditingIdx(null);
                    setEditText("");
                  }
                }}
                className="flex-1 bg-bg border border-border rounded px-1.5 py-0.5 text-sm text-text outline-none focus:border-accent"
              />
            ) : (
              <span
                onClick={() => startEdit(idx)}
                className={`flex-1 text-sm truncate ${
                  item.checked ? "line-through text-text-muted" : "text-text"
                } ${readOnly ? "" : "cursor-text"}`}
              >
                {item.text}
              </span>
            )}

            {!readOnly && (
              <button
                type="button"
                onClick={() => remove(idx)}
                className="flex-shrink-0 opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger transition-opacity"
              >
                <X size={12} />
              </button>
            )}
          </div>
        ))}
      </div>

      {/* Add item */}
      {!readOnly && items.length < MAX_ITEMS && (
        <div className="flex items-center gap-1.5 px-2 py-1">
          <Plus size={12} className="text-text-muted flex-shrink-0" />
          <input
            type="text"
            value={newText}
            placeholder="Add item..."
            onChange={(e) => setNewText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
            }}
            className="flex-1 bg-transparent border-none outline-none text-sm text-text placeholder:text-text-muted"
          />
        </div>
      )}
    </div>
  );
}

/**
 * Compact summary for table cells -- shows "3/5 done" badge.
 */
export function ChecklistSummary({
  value,
  onClick,
}: {
  value: ChecklistItem[];
  onClick?: () => void;
}) {
  const items = Array.isArray(value) ? value : [];
  if (items.length === 0) {
    return <span className="text-text-muted text-xs italic px-2 py-1">empty</span>;
  }
  const done = items.filter((i) => i.checked).length;
  const allDone = done === items.length;
  return (
    <button
      type="button"
      onClick={onClick}
      className={`text-xs px-2 py-1 rounded ${
        allDone
          ? "text-success bg-success/10"
          : "text-text-muted bg-surface-2"
      }`}
    >
      {done}/{items.length} done
    </button>
  );
}
