"use client";

import { useState, useCallback } from "react";
import { Loader2, Plus, Trash2, ChevronDown } from "lucide-react";
import { useExecuteButton } from "../../../hooks/usePages";

type Block = {
  /** Undefined for an island nested in a column or a toggle: it has no row of its own. */
  id?: string;
  type: string;
  content: unknown;
  props: Record<string, unknown>;
  direction: string;
  pageId?: string;
};

type ButtonAction = {
  type: string;
  config: Record<string, unknown>;
};

type Props = {
  block: Block;
  readOnly?: boolean;
  onUpdate: (content: unknown, props?: Record<string, unknown>) => void;
  /**
   * The block's settings are not yet stored (spec 079 T095). A click runs the
   * stored row's actions, so the button waits, labelled "Saving…", until the
   * save that carries them has answered.
   */
  unsaved?: boolean;
};

const ACTION_TYPES = [
  { value: "create_record", label: "Create Record" },
  { value: "update_field", label: "Update Field" },
  { value: "send_notification", label: "Send Notification" },
  { value: "navigate", label: "Navigate to URL" },
  { value: "run_workflow", label: "Run Workflow" },
] as const;

const BUTTON_COLORS: Record<string, string> = {
  accent: "bg-accent hover:bg-accent-hover text-white",
  success: "bg-success hover:bg-success/90 text-white",
  danger: "bg-danger hover:bg-danger/90 text-white",
  warning: "bg-warning hover:bg-warning/90 text-bg",
  neutral: "bg-surface-2 hover:bg-border text-text",
};

export function ButtonBlock({ block, readOnly, onUpdate, unsaved = false }: Props) {
  const [showConfig, setShowConfig] = useState(false);
  const [executing, setExecuting] = useState(false);

  const label = (block.props.label as string) ?? "Button";
  const color = (block.props.color as string) ?? "accent";
  const icon = (block.props.icon as string) ?? "";
  const actions = (block.props.actions as ButtonAction[]) ?? [];
  // The page the block is shown on. A stored `props.pageId` (nothing writes one) is
  // ignored: a block's own settings must never choose the route a click calls.
  const pageId = block.pageId ?? "";

  const executeButton = useExecuteButton(pageId, block.id ?? "");

  const handleClick = useCallback(async () => {
    // A nested button has no row of its own, so there is nothing on the server to execute.
    if (readOnly || executing || unsaved || block.id === undefined || pageId === "") return;
    setExecuting(true);
    try {
      await executeButton.mutateAsync();
    } catch {
      // Error handling via React Query
    } finally {
      setExecuting(false);
    }
  }, [readOnly, executing, unsaved, executeButton, block.id, pageId]);

  const handleLabelChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      onUpdate(block.content, { ...block.props, label: e.target.value });
    },
    [onUpdate, block.content, block.props],
  );

  const handleColorChange = useCallback(
    (newColor: string) => {
      onUpdate(block.content, { ...block.props, color: newColor });
    },
    [onUpdate, block.content, block.props],
  );

  const handleAddAction = useCallback(() => {
    const newActions = [...actions, { type: "create_record", config: {} }];
    onUpdate(block.content, { ...block.props, actions: newActions });
  }, [onUpdate, block.content, block.props, actions]);

  const handleRemoveAction = useCallback(
    (index: number) => {
      const newActions = actions.filter((_, i) => i !== index);
      onUpdate(block.content, { ...block.props, actions: newActions });
    },
    [onUpdate, block.content, block.props, actions],
  );

  const handleActionTypeChange = useCallback(
    (index: number, type: string) => {
      const newActions = actions.map((a, i) => (i === index ? { ...a, type } : a));
      onUpdate(block.content, { ...block.props, actions: newActions });
    },
    [onUpdate, block.content, block.props, actions],
  );

  const colorCls = BUTTON_COLORS[color] ?? BUTTON_COLORS.accent;

  return (
    <div>
      {/* Button */}
      <button
        type="button"
        onClick={handleClick}
        disabled={unsaved}
        className={`inline-flex items-center gap-2 px-4 py-2 text-sm font-medium rounded-md transition-colors ${colorCls} ${
          executing ? "opacity-70 cursor-wait" : ""
        }`}
      >
        {executing ? (
          <Loader2 size={14} className="animate-spin" />
        ) : icon ? (
          <span>{icon}</span>
        ) : null}
        {unsaved ? "Saving…" : label}
      </button>

      {/* Config panel (editor mode) */}
      {!readOnly && (
        <div className="mt-2">
          <button
            type="button"
            onClick={() => setShowConfig(!showConfig)}
            className="flex items-center gap-1 text-xs text-text-muted hover:text-text"
          >
            <ChevronDown
              size={12}
              className={`transition-transform ${showConfig ? "rotate-180" : ""}`}
            />
            Configure
          </button>

          {showConfig && (
            <div className="mt-2 p-3 rounded-lg border border-border bg-surface space-y-3">
              {/* Label */}
              <div className="space-y-1">
                <label className="text-xs text-text-muted">Label</label>
                <input
                  type="text"
                  value={label}
                  onChange={handleLabelChange}
                  className="w-full text-sm bg-surface-2 text-text outline-none px-2 py-1.5 rounded border border-border"
                />
              </div>

              {/* Color */}
              <div className="space-y-1">
                <label className="text-xs text-text-muted">Color</label>
                <div className="flex gap-2">
                  {Object.keys(BUTTON_COLORS).map((c) => (
                    <button
                      key={c}
                      type="button"
                      onClick={() => handleColorChange(c)}
                      className={`w-6 h-6 rounded-full border-2 transition-colors ${
                        color === c ? "border-text" : "border-transparent"
                      }`}
                    >
                      <span
                        className={`block w-full h-full rounded-full ${
                          c === "accent"
                            ? "bg-accent"
                            : c === "success"
                              ? "bg-success"
                              : c === "danger"
                                ? "bg-danger"
                                : c === "warning"
                                  ? "bg-warning"
                                  : "bg-surface-2"
                        }`}
                      />
                    </button>
                  ))}
                </div>
              </div>

              {/* Actions */}
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <label className="text-xs text-text-muted">Actions</label>
                  <button
                    type="button"
                    onClick={handleAddAction}
                    className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover"
                  >
                    <Plus size={12} />
                    Add
                  </button>
                </div>

                {actions.length === 0 && (
                  <p className="text-xs text-text-muted">No actions configured</p>
                )}

                {actions.map((action, idx) => (
                  <div
                    key={idx}
                    className="flex items-center gap-2 p-2 rounded bg-surface-2 border border-border"
                  >
                    <select
                      value={action.type}
                      onChange={(e) => handleActionTypeChange(idx, e.target.value)}
                      className="flex-1 text-xs bg-surface text-text outline-none px-2 py-1 rounded border border-border"
                    >
                      {ACTION_TYPES.map((at) => (
                        <option key={at.value} value={at.value}>
                          {at.label}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => handleRemoveAction(idx)}
                      className="p-1 text-text-muted hover:text-danger"
                    >
                      <Trash2 size={12} />
                    </button>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
