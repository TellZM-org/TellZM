"use client";

import { useCallback, useMemo } from "react";
import { Shield, Plus, Trash2 } from "lucide-react";

type GateItem = { label: string; checked: boolean; mandatory: boolean };
type Content = { title: string; items: GateItem[] };

type Props = {
  block: { content: unknown; props: Record<string, unknown> };
  readOnly?: boolean;
  onUpdate: (content: unknown, props?: Record<string, unknown>) => void;
};

export function GateBlock({ block, readOnly, onUpdate }: Props) {
  const content = block.content as Content;
  const data: Content = {
    title: content?.title ?? "Gate Check",
    items: content?.items ?? [],
  };

  const passed = useMemo(
    () => data.items.filter((it) => it.mandatory).every((it) => it.checked),
    [data.items],
  );

  const update = useCallback(
    (patch: Partial<Content>) => onUpdate({ ...data, ...patch }),
    [data, onUpdate],
  );

  const toggleItem = useCallback(
    (idx: number) => {
      if (readOnly) return;
      const items = data.items.map((it, i) => (i === idx ? { ...it, checked: !it.checked } : it));
      update({ items });
    },
    [data.items, readOnly, update],
  );

  const addItem = useCallback(() => {
    update({ items: [...data.items, { label: "New requirement", checked: false, mandatory: true }] });
  }, [data.items, update]);

  const removeItem = useCallback(
    (idx: number) => update({ items: data.items.filter((_, i) => i !== idx) }),
    [data.items, update],
  );

  const borderColor = passed ? "border-success/40" : "border-danger/40";
  const badgeCls = passed
    ? "bg-success/20 text-success"
    : "bg-danger/20 text-danger";

  return (
    <div className={`rounded-lg border ${borderColor} bg-surface overflow-hidden`}>
      <div className="flex items-center justify-between px-4 py-2 border-b border-border bg-surface-2">
        <div className="flex items-center gap-2">
          <Shield className={`w-4 h-4 ${passed ? "text-success" : "text-danger"}`} />
          {readOnly ? (
            <h4 className="text-sm font-medium text-text">{data.title}</h4>
          ) : (
            <input
              value={data.title}
              onChange={(e) => update({ title: e.target.value })}
              className="text-sm font-medium bg-transparent outline-none text-text"
            />
          )}
        </div>
        <span className={`text-xs font-semibold px-2 py-0.5 rounded-full ${badgeCls}`}>
          {passed ? "GATE PASSED" : "GATE BLOCKED"}
        </span>
      </div>

      <div className="p-3 space-y-1.5">
        {data.items.map((item, i) => (
          <div key={i} className="flex items-center gap-2 group">
            <input
              type="checkbox"
              checked={item.checked}
              onChange={() => toggleItem(i)}
              disabled={readOnly}
              className="rounded border-border accent-accent disabled:cursor-default"
            />
            {readOnly ? (
              <span className={`text-sm ${item.mandatory ? "font-semibold text-text" : "text-text"}`}>
                {item.mandatory && <span className="text-danger mr-0.5">*</span>}
                {item.label}
              </span>
            ) : (
              <div className="flex items-center gap-1 flex-1">
                {item.mandatory && <span className="text-danger text-sm">*</span>}
                <input
                  value={item.label}
                  onChange={(e) => {
                    const items = data.items.map((it, j) =>
                      j === i ? { ...it, label: e.target.value } : it,
                    );
                    update({ items });
                  }}
                  className={`flex-1 text-sm bg-transparent outline-none ${item.mandatory ? "font-semibold text-text" : "text-text"}`}
                />
                <button type="button" onClick={() => removeItem(i)}
                  className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </div>
            )}
          </div>
        ))}
        {!readOnly && (
          <button type="button" onClick={addItem}
            className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover mt-2">
            <Plus className="w-3.5 h-3.5" /> Add requirement
          </button>
        )}
      </div>

      {!passed && (
        <div className="px-4 py-2 bg-danger/5 border-t border-danger/20">
          <p className="text-xs text-danger">
            All mandatory items must be completed before proceeding
          </p>
        </div>
      )}
    </div>
  );
}
