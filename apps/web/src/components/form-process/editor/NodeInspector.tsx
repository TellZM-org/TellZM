"use client";

/**
 * NodeInspector — right-side property panel for the selected node.
 *
 * Edits: label / labelAr, owner_resolver (user|role|field), join_behaviour,
 * is_terminal, slaHours, on_complete_actions (clone_project_process only for now).
 *
 * Validation issues for this node are listed at the top in red so the author
 * knows exactly what to fix without scanning the whole canvas.
 */

import { Trash2, AlertTriangle, Star, Plus, X } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { personName } from "../../../lib/person-name";
import { useWorkspaceMembers } from "../../../hooks/useWorkspace";
import { useRoles } from "../../../hooks/useRoles";
import { useProcessTemplates } from "../../../hooks/useProcessTemplates";
import type { SpecNode } from "./FormProcessEditor";

type ValidationIssue = { path: string; code: string; message: string; severity: "error" | "warning" };

type Props = {
  node: SpecNode;
  issues: ValidationIssue[];
  isTriggerNode: boolean;
  allNodes: SpecNode[];
  workspaceId: string | undefined;
  formsById: Map<string, { id: string; name: string }>;
  processTemplatesById?: Map<string, { id: string; name: string }>;
  checklistsById?: Map<string, { id: string; name: string }>;
  forwardTargetRefs?: string[];
  onLinkToNext?: (toRef: string) => void;
  onUpdate: (patch: Partial<SpecNode>) => void;
  onMakeTrigger: () => void;
  onDelete: () => void;
};

const inp = "text-xs bg-bg border border-border rounded px-2 py-1 text-text focus:outline-none focus:border-accent w-full";
const lab = "text-[10px] uppercase tracking-wide text-text-muted block mb-1";

export function NodeInspector({
  node,
  issues,
  isTriggerNode,
  allNodes,
  workspaceId,
  formsById,
  processTemplatesById,
  checklistsById,
  forwardTargetRefs = [],
  onLinkToNext,
  onUpdate,
  onMakeTrigger,
  onDelete,
}: Props) {
  const isProjectStep = node.nodeType === "project_step";
  const isChecklist = node.nodeType === "checklist";
  const formName = (isProjectStep || isChecklist) ? "" : (formsById.get(node.formId)?.name ?? `(missing form)`);
  const projectName = isProjectStep
    ? processTemplatesById?.get(node.processTemplateId ?? "")?.name ?? "(missing process template)"
    : "";
  const checklistName = isChecklist
    ? checklistsById?.get(node.processChecklistId ?? "")?.name ?? "(missing checklist)"
    : "";
  const errorCount = issues.filter(i => i.severity === "error").length;

  return (
    <div className="p-4 space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-text">Stage</h3>
        <div className="flex gap-1">
          {!isTriggerNode && (
            <button
              type="button"
              onClick={onMakeTrigger}
              className="text-[10px] px-1.5 py-1 rounded border border-border text-text-muted hover:bg-surface-2 inline-flex items-center gap-1"
              title="Set this node as the trigger"
            >
              <Star size={10} /> Trigger
            </button>
          )}
          <button
            type="button"
            onClick={onDelete}
            className="text-[10px] px-1.5 py-1 rounded border border-danger/30 text-danger hover:bg-danger/10 inline-flex items-center gap-1"
          >
            <Trash2 size={10} /> Delete
          </button>
        </div>
      </div>

      {issues.length > 0 && (
        <div className="border border-danger/30 bg-danger/5 rounded-md p-2 space-y-1">
          {issues.map((i, idx) => (
            <div key={idx} className="text-[11px] text-danger flex items-start gap-1.5">
              <AlertTriangle size={11} className="shrink-0 mt-px" />
              <span>{i.message}</span>
            </div>
          ))}
        </div>
      )}

      <div>
        <span className={lab}>Label</span>
        <input type="text" value={node.label} onChange={e => onUpdate({ label: e.target.value })} className={inp} />
      </div>

      <div>
        <span className={lab}>Label (Arabic)</span>
        <input type="text" value={node.labelAr ?? ""} onChange={e => onUpdate({ labelAr: e.target.value })} className={inp} dir="rtl" />
      </div>

      {!isProjectStep && !isChecklist ? (
        <div>
          <span className={lab}>Bound form</span>
          <div className="text-xs text-text-muted bg-surface-2 border border-border rounded px-2 py-1 truncate" title={node.formId}>
            {formName}
          </div>
          <p className="text-[10px] text-text-muted mt-0.5">Form binding is set when you drag from the palette and is fixed for the life of the node — delete and re-drop to rebind.</p>
        </div>
      ) : isProjectStep ? (
        <div>
          <span className={lab}>Process template (project to spawn)</span>
          {processTemplatesById && processTemplatesById.size > 0 ? (
            <select
              value={node.processTemplateId ?? ""}
              onChange={(e) => onUpdate({ processTemplateId: e.target.value })}
              className={inp}
            >
              <option value="">— select process template —</option>
              {[...processTemplatesById.values()].map((pt) => (
                <option key={pt.id} value={pt.id}>{pt.name}</option>
              ))}
            </select>
          ) : (
            <div className="text-xs text-text-muted bg-surface-2 border border-border rounded px-2 py-1 truncate" title={node.processTemplateId ?? ""}>
              {projectName}
            </div>
          )}
          <p className="text-[10px] text-text-muted mt-0.5">When this stage activates, a project is cloned from this template. The stage completes automatically when that project's tasks are all done.</p>
        </div>
      ) : (
        <div>
          <span className={lab}>Checklist template (tasks tree to spawn)</span>
          {checklistsById && checklistsById.size > 0 ? (
            <select
              value={node.processChecklistId ?? ""}
              onChange={(e) => onUpdate({ processChecklistId: e.target.value })}
              className={inp}
            >
              <option value="">— select checklist —</option>
              {[...checklistsById.values()].map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          ) : (
            <div className="text-xs text-text-muted bg-surface-2 border border-border rounded px-2 py-1 truncate" title={node.processChecklistId ?? ""}>
              {checklistName}
            </div>
          )}
          <p className="text-[10px] text-text-muted mt-0.5">When this stage activates, a checklist run is started. Each item's assignee gets notified when its dependencies complete. The stage completes when every item is done.</p>
        </div>
      )}

      {/* Owner resolver */}
      <OwnerResolverEditor node={node} allNodes={allNodes} workspaceId={workspaceId} onUpdate={onUpdate} />

      <div>
        <span className={lab}>Join behaviour (when this node has &gt;1 incoming edge)</span>
        <select
          value={node.joinBehaviour ?? "wait_all"}
          onChange={e => onUpdate({ joinBehaviour: e.target.value as SpecNode["joinBehaviour"] })}
          className={inp}
        >
          <option value="wait_all">wait_all — all incoming sources must complete</option>
          <option value="wait_any">wait_any — first incoming completion activates</option>
          <option value="fire_on_first">fire_on_first — alias of wait_any</option>
        </select>
      </div>

      <div>
        <span className={lab}>End of process</span>
        <p className="text-xs text-text">
          {node.isTerminal
            ? "No stage follows this one: the process ends here."
            : "Another stage follows this one."}
        </p>
      </div>

      {onLinkToNext && (
        <label className="block">
          <span className={lab}>Add a next stage</span>
          <select value="" onChange={(e) => onLinkToNext(e.target.value)} className={inp}>
            <option value="" disabled>Choose a stage</option>
            {allNodes
              .filter((n) => n.ref !== node.ref && !forwardTargetRefs.includes(n.ref))
              .map((n) => <option key={n.ref} value={n.ref}>{n.label || n.ref}</option>)}
          </select>
          <span className="block text-[10px] text-text-muted mt-0.5">
            {forwardTargetRefs.length > 0 && `Leads to: ${forwardTargetRefs.map((ref) => allNodes.find((n) => n.ref === ref)?.label || ref).join(", ")}. `}
            You can also drag from the dot on the right of a stage to the next one.
          </span>
        </label>
      )}

      <div>
        <span className={lab}>Stage SLA (hours, optional)</span>
        <input
          type="number" min={0} step={1}
          value={node.slaHours ?? ""}
          onChange={e => {
            const v = e.target.value === "" ? undefined : Number(e.target.value);
            onUpdate({ slaHours: v });
          }}
          className={inp}
          placeholder="leave blank to use template SLA only"
        />
        <p className="text-[10px] text-text-muted mt-0.5">If set, this stage gets its own SLA window (must be ≤ template.slaHours).</p>
      </div>

      {node.isTerminal && (
        <OnCompleteActionsEditor node={node} workspaceId={workspaceId} onUpdate={onUpdate} />
      )}
    </div>
  );
}

// ─── Owner resolver picker ──────────────────────────────────

function OwnerResolverEditor({ node, allNodes, workspaceId, onUpdate }: {
  node: SpecNode;
  allNodes: SpecNode[];
  workspaceId: string | undefined;
  onUpdate: (patch: Partial<SpecNode>) => void;
}) {
  const or = node.ownerResolver;

  // For "field" resolver: only earlier nodes are valid sources (you can't ask
  // for a field on a node that hasn't run yet). Approximate ordering by index
  // in the spec — proper topological sort would be nicer but the spec is
  // typically small enough that index-order is close.
  const earlierNodes = (() => {
    const idx = allNodes.findIndex(n => n.ref === node.ref);
    return idx > 0 ? allNodes.slice(0, idx) : [];
  })();

  return (
    <div className="space-y-2">
      <div>
        <span className={lab}>Owner resolver</span>
        <select
          value={or.type}
          onChange={e => {
            const t = e.target.value as "user" | "role" | "field" | "submitter";
            if (t === "user") onUpdate({ ownerResolver: { type: "user", userId: "" } });
            else if (t === "role") onUpdate({ ownerResolver: { type: "role", roleKey: "" } });
            else if (t === "submitter") {
              const firstFormStage = earlierNodes.find(n => !n.nodeType || n.nodeType === "form");
              onUpdate({ ownerResolver: { type: "submitter", nodeRef: firstFormStage?.ref ?? "" } });
            }
            else onUpdate({ ownerResolver: { type: "field", nodeRef: earlierNodes[0]?.ref ?? "", fieldKey: "" } });
          }}
          className={inp}
        >
          <option value="user">Specific user</option>
          <option value="role">Workspace role</option>
          <option value="field">Resolved from a prior stage's submission field</option>
          <option value="submitter">Activity submitter (who filled a prior stage)</option>
        </select>
      </div>

      {or.type === "user" && (
        <div>
          <span className={lab}>User</span>
          <UserPicker
            workspaceId={workspaceId}
            value={or.userId}
            onChange={(userId) => onUpdate({ ownerResolver: { type: "user", userId } })}
          />
          <p className="text-[10px] text-text-muted mt-0.5">Searchable picker over the workspace's members. Inactive members are greyed but still selectable.</p>
        </div>
      )}

      {or.type === "role" && (
        <div>
          <span className={lab}>Workspace role</span>
          <RolePicker
            workspaceId={workspaceId}
            value={or.roleKey}
            onChange={(roleKey) => onUpdate({ ownerResolver: { type: "role", roleKey } })}
          />
          <p className="text-[10px] text-text-muted mt-0.5">Pick a role from this workspace. If the role is missing, saving or publishing the template will tell you.</p>
        </div>
      )}

      {or.type === "field" && (
        <div className="space-y-1.5">
          <div>
            <span className={lab}>Source stage</span>
            <select
              value={or.nodeRef}
              onChange={e => onUpdate({ ownerResolver: { type: "field", nodeRef: e.target.value, fieldKey: or.fieldKey } })}
              className={inp}
            >
              {earlierNodes.length === 0 && <option value="">(no earlier stages)</option>}
              {earlierNodes.map(n => <option key={n.ref} value={n.ref}>{n.label || n.ref}</option>)}
            </select>
          </div>
          <div>
            <span className={lab}>Field key (must be a user-typed field on that form)</span>
            <input
              type="text"
              value={or.fieldKey}
              onChange={e => onUpdate({ ownerResolver: { type: "field", nodeRef: or.nodeRef, fieldKey: e.target.value } })}
              className={inp}
              placeholder="e.g. tech_lead"
            />
          </div>
        </div>
      )}

      {or.type === "submitter" && (
        <div className="space-y-1.5">
          <div>
            <span className={lab}>Source stage (submitter of that stage becomes this stage's owner)</span>
            <select
              value={or.nodeRef}
              onChange={e => onUpdate({ ownerResolver: { type: "submitter", nodeRef: e.target.value } })}
              className={inp}
            >
              {earlierNodes.length === 0 && <option value="">(no earlier stages)</option>}
              {earlierNodes
                .filter(n => !n.nodeType || n.nodeType === "form")
                .map(n => <option key={n.ref} value={n.ref}>{n.label || n.ref}</option>)}
            </select>
            <p className="text-[10px] text-text-muted mt-0.5">Only form-fill stages are eligible — project_step and checklist stages don't have a single submitter.</p>
          </div>
        </div>
      )}
    </div>
  );
}

// ─── on_complete actions (terminal nodes only) ──────────────

function OnCompleteActionsEditor({ node, workspaceId, onUpdate }: { node: SpecNode; workspaceId: string | undefined; onUpdate: (patch: Partial<SpecNode>) => void }) {
  const actions = node.onCompleteActions ?? [];

  const addAction = () => {
    onUpdate({
      onCompleteActions: [
        ...actions,
        {
          type: "clone_project_process",
          config: { process_template_id: "", field_mappings: { name: "$master.name" } },
        },
      ],
    });
  };
  const updateAction = (idx: number, patch: Partial<{ type: string; config: Record<string, unknown> }>) => {
    onUpdate({
      onCompleteActions: actions.map((a, i) => i === idx ? { ...a, ...patch } : a),
    });
  };
  const deleteAction = (idx: number) => {
    onUpdate({ onCompleteActions: actions.filter((_, i) => i !== idx) });
  };

  return (
    <div className="border-t border-border pt-3">
      <div className="flex items-center justify-between mb-2">
        <span className={lab}>On-complete actions</span>
        <button type="button" onClick={addAction} className="text-[10px] inline-flex items-center gap-1 text-accent hover:underline">
          <Plus size={10} /> Add
        </button>
      </div>
      {actions.length === 0 && (
        <p className="text-[10px] text-text-muted">Fired when this terminal node completes. Currently supports <code>clone_project_process</code>.</p>
      )}
      {actions.map((a, idx) => (
        <div key={idx} className="border border-border rounded-md p-2 mb-2 space-y-1.5 bg-surface-2">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-mono text-text">{a.type}</span>
            <button type="button" onClick={() => deleteAction(idx)} className="text-[10px] text-danger hover:underline inline-flex items-center gap-0.5">
              <X size={10} /> remove
            </button>
          </div>
          {a.type === "clone_project_process" && (
            <CloneProjectActionEditor
              workspaceId={workspaceId}
              config={a.config}
              onChange={(cfg) => updateAction(idx, { config: cfg })}
            />
          )}
        </div>
      ))}
    </div>
  );
}

// ─── Searchable pickers (user / role) ──────────────────────

type ComboboxProps<T> = {
  value: string;
  onChange: (next: string, item: T | null) => void;
  items: T[];
  getKey: (item: T) => string;
  getLabel: (item: T) => string;
  getSubLabel?: (item: T) => string | null;
  getAvatar?: (item: T) => string | null;
  placeholder?: string;
  disabledMatch?: (item: T) => boolean;
  emptyMessage?: string;
  className?: string;
};

function Combobox<T>({
  value,
  onChange,
  items,
  getKey,
  getLabel,
  getSubLabel,
  getAvatar,
  placeholder,
  disabledMatch,
  emptyMessage,
  className,
}: ComboboxProps<T>) {
  const selected = useMemo(
    () => (value ? items.find((it) => getKey(it) === value) ?? null : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [value, items],
  );
  const selectedLabel = selected ? getLabel(selected) : "";

  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  // The text shown in the input: while open we show the user's query;
  // when closed we show the selected label (or empty for "no selection").
  const displayValue = open ? query : selectedLabel;

  // Filter items by query (case-insensitive substring on label + sublabel).
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((it) => {
      const l = getLabel(it).toLowerCase();
      const s = getSubLabel ? (getSubLabel(it) ?? "").toLowerCase() : "";
      return l.includes(q) || s.includes(q);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, query]);

  // Click outside closes
  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (!wrapRef.current) return;
      if (!wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  // Reset active index when filter shrinks
  useEffect(() => {
    setActiveIdx((idx) => (idx >= filtered.length ? 0 : idx));
  }, [filtered.length]);

  const selectItem = (item: T) => {
    onChange(getKey(item), item);
    setOpen(false);
    setQuery("");
    inputRef.current?.blur();
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      if (!open) setOpen(true);
      setActiveIdx((i) => Math.min(filtered.length - 1, i + 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => Math.max(0, i - 1));
    } else if (e.key === "Enter") {
      if (open && filtered[activeIdx]) {
        e.preventDefault();
        selectItem(filtered[activeIdx]);
      }
    } else if (e.key === "Escape") {
      setOpen(false);
      setQuery("");
      inputRef.current?.blur();
    }
  };

  const clear = () => {
    onChange("", null);
    setQuery("");
    setOpen(false);
  };

  return (
    <div ref={wrapRef} className={"relative " + (className ?? "")}>
      <div className="relative">
        <input
          ref={inputRef}
          type="text"
          value={displayValue}
          placeholder={placeholder}
          onFocus={() => {
            setOpen(true);
            setQuery("");
            setActiveIdx(0);
          }}
          onBlur={() => {
            // If user cleared the field (open with empty query) and there's
            // currently a selection, treat it as a clear-on-blur.
            // We use setTimeout so click-on-row still wins.
            window.setTimeout(() => {
              if (!wrapRef.current) return;
              const stillFocused = wrapRef.current.contains(document.activeElement);
              if (stillFocused) return;
              if (open && query === "" && value) {
                onChange("", null);
              }
              setOpen(false);
              setQuery("");
            }, 120);
          }}
          onChange={(e) => {
            if (!open) setOpen(true);
            setQuery(e.target.value);
            setActiveIdx(0);
          }}
          onKeyDown={handleKeyDown}
          className={inp + (value ? " pr-6" : "")}
        />
        {value && !open && (
          <button
            type="button"
            tabIndex={-1}
            onMouseDown={(e) => {
              // mousedown to fire before blur
              e.preventDefault();
              clear();
            }}
            className="absolute right-1 top-1/2 -translate-y-1/2 text-text-muted hover:text-text p-0.5"
            aria-label="Clear"
            title="Clear"
          >
            <X size={12} />
          </button>
        )}
      </div>

      {open && (
        <div className="absolute left-0 right-0 mt-1 z-50 bg-surface border border-border rounded-md shadow-lg max-h-60 overflow-y-auto">
          {filtered.length === 0 ? (
            <div className="px-2 py-1.5 text-[11px] text-text-muted">
              {emptyMessage ?? "No matches"}
            </div>
          ) : (
            filtered.map((it, i) => {
              const key = getKey(it);
              const label = getLabel(it);
              const sub = getSubLabel?.(it) ?? null;
              const avatar = getAvatar?.(it) ?? null;
              const disabled = disabledMatch?.(it) ?? false;
              const isActive = i === activeIdx;
              const isSelected = key === value;
              return (
                <button
                  key={key + ":" + i}
                  type="button"
                  onMouseDown={(e) => {
                    e.preventDefault();
                    selectItem(it);
                  }}
                  onMouseEnter={() => setActiveIdx(i)}
                  className={
                    "w-full text-left px-2 py-1.5 flex items-center gap-2 text-xs " +
                    (isActive ? "bg-surface-2 " : "") +
                    (isSelected ? "text-accent " : "text-text ") +
                    (disabled ? "opacity-50 " : "")
                  }
                >
                  {avatar ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img
                      src={avatar}
                      alt=""
                      className="w-5 h-5 rounded-full object-cover shrink-0"
                    />
                  ) : (
                    <div className="w-5 h-5 rounded-full bg-surface-2 border border-border shrink-0 flex items-center justify-center text-[9px] text-text-muted">
                      {label.charAt(0).toUpperCase() || "?"}
                    </div>
                  )}
                  <div className="min-w-0 flex-1">
                    <div className="truncate">{label}</div>
                    {sub && (
                      <div className="text-[10px] text-text-muted truncate">{sub}</div>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      )}
    </div>
  );
}

function UserPicker({
  workspaceId,
  value,
  onChange,
}: {
  workspaceId: string | undefined;
  value: string;
  onChange: (userId: string) => void;
}) {
  const { data: members } = useWorkspaceMembers(workspaceId);
  type M = NonNullable<typeof members>[number];
  const items = members ?? [];
  return (
    <Combobox<M>
      value={value}
      onChange={(next) => onChange(next)}
      items={items}
      getKey={(m) => m.userId}
      getLabel={(m) => personName(m.user)}
      getSubLabel={(m) => (m.user.name ? m.user.email : null)}
      getAvatar={(m) => m.user.avatarUrl}
      disabledMatch={(m) => !m.isActive}
      placeholder="Search members…"
      emptyMessage="No members in this workspace."
    />
  );
}

function RolePicker({
  workspaceId,
  value,
  onChange,
}: {
  workspaceId: string | undefined;
  value: string;
  onChange: (roleKey: string) => void;
}) {
  const { data: roles } = useRoles(workspaceId);
  type R = NonNullable<typeof roles>[number];
  const items = roles ?? [];
  return (
    <Combobox<R>
      value={value}
      onChange={(next) => onChange(next)}
      items={items}
      getKey={(r) => r.name}
      getLabel={(r) => r.name}
      getSubLabel={(r) =>
        r.description ?? `${r.memberCount} member${r.memberCount === 1 ? "" : "s"}`
      }
      placeholder="Search roles…"
      emptyMessage="No roles in this workspace."
    />
  );
}

function CloneProjectActionEditor({ workspaceId, config, onChange }: {
  workspaceId: string | undefined;
  config: Record<string, unknown>;
  onChange: (cfg: Record<string, unknown>) => void;
}) {
  const fieldMappings = (config.field_mappings ?? {}) as Record<string, string>;
  const { data: processTemplates } = useProcessTemplates(workspaceId);
  const templates = (processTemplates ?? []).map((t) => ({
    id: t.id,
    name: t.project?.name ?? t.id,
  }));
  return (
    <>
      <div>
        <span className={lab}>Project process to start</span>
        <select
          value={(config.process_template_id as string) ?? ""}
          onChange={(e) => onChange({ ...config, process_template_id: e.target.value })}
          className={inp}
        >
          <option value="">— choose —</option>
          {templates.map((t) => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </select>
      </div>
      <div>
        <span className={lab}>Field mappings</span>
        <p className="text-[10px] text-text-muted mt-0.5 mb-1">
          Map a project column → a master-form value. Use{" "}
          <code className="px-1 rounded bg-surface-2">$master.field</code> for a single value, or
          combine multiple with{" "}
          <code className="px-1 rounded bg-surface-2">{"{{master.field}}"}</code> placeholders to
          author a formula. Example:{" "}
          <code className="px-1 rounded bg-surface-2">{"{{master.activity}} — {{master.project_name}}"}</code>.
        </p>
        <div className="space-y-1">
          {Object.entries(fieldMappings).map(([projectField, valueRef], i) => (
            <div key={i} className="flex gap-1">
              <input
                type="text"
                value={projectField}
                onChange={e => {
                  const newKey = e.target.value;
                  const next = { ...fieldMappings };
                  delete next[projectField];
                  next[newKey] = valueRef;
                  onChange({ ...config, field_mappings: next });
                }}
                className={inp + " flex-1"}
                placeholder="name | description | metadata.foo"
              />
              <input
                type="text"
                value={valueRef}
                onChange={e => onChange({ ...config, field_mappings: { ...fieldMappings, [projectField]: e.target.value } })}
                className={inp + " flex-1"}
                placeholder="{{master.activity}} — {{master.project_name}}"
              />
              <button
                type="button"
                onClick={() => {
                  const next = { ...fieldMappings };
                  delete next[projectField];
                  onChange({ ...config, field_mappings: next });
                }}
                className="text-[10px] text-danger px-1 hover:underline"
              ><X size={10} /></button>
            </div>
          ))}
          <button
            type="button"
            onClick={() => onChange({ ...config, field_mappings: { ...fieldMappings, "": "{{master.}}" } })}
            className="text-[10px] inline-flex items-center gap-1 text-accent hover:underline"
          >
            <Plus size={10} /> Add mapping
          </button>
        </div>
      </div>
    </>
  );
}
