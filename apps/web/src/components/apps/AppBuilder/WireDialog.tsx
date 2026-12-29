"use client";

import { useEffect, useState } from "react";
import type { AppComponent, AppWire, CreateWireInput } from "@axon/shared-types";
import { useCreateWire, useUpdateWire } from "../../../hooks/useAppBuilder";
import { componentText } from "../../../lib/closed-app-parts";
import { isWorkflowPartShown } from "../../../lib/hidden-features";

const TRIGGERS: Array<{ value: string; label: string; group: string }> = [
  { value: "form.submitted", label: "Form submitted", group: "Forms" },
  { value: "form_process.instance_completed", label: "Process instance completed", group: "Processes" },
  { value: "form_process.node_entered", label: "Process node entered", group: "Processes" },
  { value: "form_process.node_completed", label: "Process node completed", group: "Processes" },
  { value: "calendar.event_created", label: "Calendar event created", group: "Calendar" },
  { value: "page.published", label: "Page published", group: "Pages" },
  { value: "task.created", label: "Task created", group: "Tasks" },
  { value: "task.completed", label: "Task completed", group: "Tasks" },
  { value: "task.status_changed", label: "Task status changed", group: "Tasks" },
];

const ACTIONS: Array<{ value: string; label: string; pointerField?: string }> = [
  { value: "project.create_from_template", label: "Create project from template", pointerField: "projectId" },
  { value: "form_process.start", label: "Start a process", pointerField: "processInstanceId" },
  { value: "calendar.create_event", label: "Create a calendar event", pointerField: "calendarEventIds" },
  { value: "page.create", label: "Create a page", pointerField: "pageId" },
  { value: "task.create", label: "Create a task" },
  { value: "task.set_status", label: "Set task status" },
  { value: "notification.send", label: "Send a notification" },
];

const SHOWN_ACTIONS = ACTIONS.filter((action) => isWorkflowPartShown(action.value));
const FIRST_ACTION = SHOWN_ACTIONS[0];

export function WireDialog({
  appId,
  components,
  open,
  existing,
  hasPrimaryAlready,
  onClose,
}: {
  appId: string;
  components: AppComponent[];
  open: boolean;
  existing: AppWire | null;
  /** True if SOMEONE ELSE on this app already has isPrimaryActionWire=true */
  hasPrimaryAlready: boolean;
  onClose: () => void;
}) {
  const [sourceComponentId, setSourceComponentId] = useState<string>("");
  const [sourceEvent, setSourceEvent] = useState<string>("form.submitted");
  const [targetComponentId, setTargetComponentId] = useState<string>("");
  const [targetAction, setTargetAction] = useState<string>(FIRST_ACTION?.value ?? "");
  const [actionConfigText, setActionConfigText] = useState<string>("{}");
  const [populatesPointer, setPopulatesPointer] = useState(false);
  const [pointerField, setPointerField] = useState<string>("projectId");
  const [isPrimary, setIsPrimary] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const createWire = useCreateWire(appId);
  const updateWire = useUpdateWire(appId);

  useEffect(() => {
    if (!open) return;
    setError(null);
    if (existing) {
      setSourceComponentId(existing.sourceComponentId ?? "");
      setSourceEvent(existing.sourceEvent);
      setTargetComponentId(existing.targetComponentId ?? "");
      setTargetAction(existing.targetAction);
      setActionConfigText(JSON.stringify(existing.actionConfig ?? {}, null, 2));
      setPopulatesPointer(existing.populatesInstancePointer);
      setPointerField(existing.instancePointerField ?? "projectId");
      setIsPrimary(existing.isPrimaryActionWire);
    } else {
      setSourceComponentId("");
      setSourceEvent("form.submitted");
      setTargetComponentId("");
      setTargetAction(FIRST_ACTION?.value ?? "");
      setActionConfigText("{}");
      setPopulatesPointer(true);
      setPointerField(FIRST_ACTION?.pointerField ?? "projectId");
      setIsPrimary(false);
    }
  }, [open, existing]);

  // Auto-set pointerField when action changes
  useEffect(() => {
    const a = ACTIONS.find((x) => x.value === targetAction);
    if (a?.pointerField) {
      setPointerField(a.pointerField);
    } else {
      setPopulatesPointer(false);
    }
  }, [targetAction]);

  if (!open) return null;

  const submit = async () => {
    setError(null);
    let actionConfig: Record<string, unknown> = {};
    if (actionConfigText.trim()) {
      try {
        actionConfig = JSON.parse(actionConfigText);
      } catch {
        setError("actionConfig is not valid JSON");
        return;
      }
    }

    const input: CreateWireInput = {
      sourceComponentId: sourceComponentId || undefined,
      sourceEvent,
      targetComponentId: targetComponentId || undefined,
      targetAction,
      actionConfig,
      populatesInstancePointer: populatesPointer,
      instancePointerField: populatesPointer ? pointerField : undefined,
      isPrimaryActionWire: isPrimary,
    };

    try {
      if (existing) {
        await updateWire.mutateAsync({ id: existing.id, input });
      } else {
        await createWire.mutateAsync(input);
      }
      onClose();
    } catch (e) {
      const errMsg = (e as Error).message ?? "Save failed";
      // Try to extract cycle info from API error response
      const match = errMsg.match(/cycle/i);
      if (match) {
        setError("Saving this wire would create a cycle (e.g., A→B→A). Remove or change the conflicting wire first.");
      } else {
        setError(errMsg);
      }
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50" onClick={onClose}>
      <div
        className="bg-[var(--color-surface)] border border-[var(--color-border)] rounded-lg shadow-xl w-full max-w-2xl p-6 max-h-[90vh] overflow-auto"
        onClick={(e) => e.stopPropagation()}
      >
        <h3 className="text-lg font-semibold mb-4">{existing ? "Edit wire" : "New wire"}</h3>

        <div className="grid grid-cols-2 gap-4">
          {/* Source */}
          <div>
            <h4 className="text-xs uppercase tracking-wide text-[var(--color-text-muted)] mb-2">When this happens</h4>
            <label className="text-xs text-[var(--color-text-muted)]">From component (optional)</label>
            <select
              value={sourceComponentId}
              onChange={(e) => setSourceComponentId(e.target.value)}
              className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
            >
              <option value="">Everything in the workspace that the app&apos;s creator may see</option>
              {components.map((c) => (
                <option key={c.id} value={c.id} disabled={c.closed}>{componentText(c)}</option>
              ))}
            </select>

            <label className="text-xs text-[var(--color-text-muted)] mt-3 block">Event</label>
            <select
              value={sourceEvent}
              onChange={(e) => setSourceEvent(e.target.value)}
              className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
            >
              {TRIGGERS.filter((t) => isWorkflowPartShown(t.value)).map((t) => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>

          {/* Target */}
          <div>
            <h4 className="text-xs uppercase tracking-wide text-[var(--color-text-muted)] mb-2">Then do this</h4>
            <label className="text-xs text-[var(--color-text-muted)]">On component (optional)</label>
            <select
              value={targetComponentId}
              onChange={(e) => setTargetComponentId(e.target.value)}
              className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
            >
              <option value="">No target component</option>
              {components.map((c) => (
                <option key={c.id} value={c.id} disabled={c.closed}>{componentText(c)}</option>
              ))}
            </select>

            <label className="text-xs text-[var(--color-text-muted)] mt-3 block">Action</label>
            <select
              value={targetAction}
              onChange={(e) => setTargetAction(e.target.value)}
              className="w-full mt-1 px-3 py-2 text-sm bg-[var(--color-bg)] border border-[var(--color-border)] rounded"
            >
              {SHOWN_ACTIONS.map((a) => (
                <option key={a.value} value={a.value}>{a.label}</option>
              ))}
            </select>
          </div>
        </div>

        <div className="mt-4">
          <label className="text-xs text-[var(--color-text-muted)]">Action config (JSON)</label>
          <textarea
            value={actionConfigText}
            onChange={(e) => setActionConfigText(e.target.value)}
            rows={4}
            className="w-full mt-1 px-3 py-2 text-xs font-mono bg-[var(--color-bg)] border border-[var(--color-border)] rounded resize-y"
            spellCheck={false}
          />
          <div className="text-[10px] text-[var(--color-text-muted)] mt-1">
            Pass parameters to the action. e.g. for <code>{FIRST_ACTION?.value}</code>: <code>{`{"name": "Q3 Campaign"}`}</code>. Leave as <code>{`{}`}</code> if the action has no required config.
          </div>
        </div>

        <div className="mt-4 flex flex-col gap-2 border-t border-[var(--color-border)] pt-3">
          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={populatesPointer}
              onChange={(e) => setPopulatesPointer(e.target.checked)}
              className="mt-0.5"
            />
            <div>
              <div className="text-sm">Populate instance pointer</div>
              <div className="text-xs text-[var(--color-text-muted)]">
                Write the new record's id back to the AppInstanceRecord's <code>{pointerField}</code> field. Lets the instance page show all artefacts of one campaign together.
              </div>
            </div>
          </label>
          {populatesPointer && (
            <select
              value={pointerField}
              onChange={(e) => setPointerField(e.target.value)}
              className="ml-6 px-2 py-1 text-xs bg-[var(--color-bg)] border border-[var(--color-border)] rounded w-fit"
            >
              <option value="formSubmissionId">formSubmissionId</option>
              <option value="projectId">projectId</option>
              <option value="processInstanceId">processInstanceId</option>
              <option value="calendarEventIds">calendarEventIds (array)</option>
              <option value="pageId">pageId</option>
            </select>
          )}

          <label className="flex items-start gap-2 cursor-pointer">
            <input
              type="checkbox"
              checked={isPrimary}
              onChange={(e) => setIsPrimary(e.target.checked)}
              disabled={hasPrimaryAlready && !existing?.isPrimaryActionWire}
              className="mt-0.5"
            />
            <div>
              <div className="text-sm">Primary action wire</div>
              <div className="text-xs text-[var(--color-text-muted)]">
                When this wire fires, create a new AppInstanceRecord. Only one wire per app can be primary.
                {hasPrimaryAlready && !existing?.isPrimaryActionWire && " Another wire is already primary; remove that flag first."}
              </div>
            </div>
          </label>
        </div>

        {error && <div className="text-sm text-[var(--color-danger)] mt-3">{error}</div>}

        <div className="flex justify-end gap-2 mt-6">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-sm rounded border border-[var(--color-border)] hover:bg-[var(--color-surface-2)]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={submit}
            disabled={createWire.isPending || updateWire.isPending}
            className="px-4 py-2 text-sm bg-[var(--color-accent)] text-white rounded hover:bg-[var(--color-accent-hover)] disabled:opacity-50"
          >
            {existing ? "Save" : "Create wire"}
          </button>
        </div>
      </div>
    </div>
  );
}
