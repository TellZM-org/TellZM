"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BookOpen,
  Lightbulb,
  ExternalLink,
  Plus,
  X,
  ChevronDown,
  ChevronRight,
  GitBranch,
} from "lucide-react";
import { useDebounce } from "../../hooks/useDebounce";
import { StoredLink } from "../ui/StoredLink";
import {
  useTaskGuidance,
  useUpdateTaskGuidance,
  type ProcessGuidance,
  type TemplateLink,
  type DecisionTree,
} from "../../hooks/useTaskGuidance";
import { useViewOnly } from "../access/ViewOnly";
import { TiptapEditor } from "../blocks/TiptapEditor";

type ChecklistItemMini = { id: string; title: string };

type ProcessGuidanceSectionProps = {
  taskId: string;
  checklistItems?: ChecklistItemMini[];
};

export function ProcessGuidanceSection({ taskId, checklistItems = [] }: ProcessGuidanceSectionProps) {
  const isViewOnly = useViewOnly();
  const { data: response, isLoading } = useTaskGuidance(taskId);
  const updateMutation = useUpdateTaskGuidance(taskId);
  const [expanded, setExpanded] = useState(false);
  const [localBranchPick, setLocalBranchPick] = useState<string | null>(null);

  const guidance: ProcessGuidance = response?.guidance ?? {};

  // Auto-expand once when there's content to show
  useEffect(() => {
    if (
      guidance.recipe ||
      guidance.quickNotes ||
      (guidance.templateLinks?.length ?? 0) > 0 ||
      (guidance.decisionTree?.branches?.length ?? 0) > 0
    ) {
      setExpanded(true);
    }
    // Only react to first load — afterwards user controls expand state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [response?.taskId]);

  const save = useCallback(
    (next: ProcessGuidance) => {
      updateMutation.mutate(next);
    },
    [updateMutation],
  );

  const debouncedSave = useDebounce(save, 2000);

  const update = useCallback(
    (patch: Partial<ProcessGuidance>) => {
      const next: ProcessGuidance = { ...guidance, ...patch };
      debouncedSave(next);
    },
    [guidance, debouncedSave],
  );

  const hasContent = useMemo(() => {
    return Boolean(
      guidance.recipe ||
        guidance.quickNotes ||
        (guidance.templateLinks?.length ?? 0) > 0 ||
        (guidance.decisionTree?.branches?.length ?? 0) > 0,
    );
  }, [guidance]);

  if (isLoading || (isViewOnly && !hasContent)) return null;

  return (
    <div className="px-4 py-3 border-b border-border">
      <button
        onClick={() => setExpanded((v) => !v)}
        className="flex items-center gap-2 mb-2 group w-full text-left"
      >
        {expanded ? (
          <ChevronDown size={14} className="text-text-muted" />
        ) : (
          <ChevronRight size={14} className="text-text-muted" />
        )}
        <BookOpen size={16} className="text-text-muted" />
        <span className="text-sm font-medium text-text">Process</span>
        {hasContent && (
          <span className="text-xs text-text-muted">
            {[
              guidance.recipe ? "recipe" : null,
              guidance.quickNotes ? "notes" : null,
              guidance.templateLinks?.length
                ? `${guidance.templateLinks.length} link${guidance.templateLinks.length === 1 ? "" : "s"}`
                : null,
              (guidance.decisionTree?.branches?.length ?? 0) > 0
                ? `${guidance.decisionTree!.branches.length}-branch tree`
                : null,
            ]
              .filter(Boolean)
              .join(" · ")}
          </span>
        )}
        {!hasContent && <span className="text-xs text-text-muted italic">empty</span>}
      </button>

      {expanded && (
        <div key={isViewOnly ? "view" : "edit"} className="space-y-4 mt-2">
          <FieldGroup icon={<BookOpen size={11} />} label="RECIPE">
            <div className="border border-border rounded bg-bg">
              <TiptapEditor
                content={guidance.recipe ?? null}
                onUpdate={(json) => update({ recipe: json })}
                editable={!isViewOnly}
                placeholder="Step-by-step instructions for this task..."
              />
            </div>
          </FieldGroup>

          <FieldGroup icon={<Lightbulb size={11} />} label="QUICK NOTES">
            <div className="border border-border rounded bg-bg">
              <TiptapEditor
                content={guidance.quickNotes ?? null}
                onUpdate={(json) => update({ quickNotes: json })}
                editable={!isViewOnly}
                placeholder="Why we do this · common mistakes · tips..."
              />
            </div>
          </FieldGroup>

          <TemplateLinksField
            links={guidance.templateLinks ?? []}
            onChange={(templateLinks) => update({ templateLinks })}
          />

          <DecisionTreeField
            tree={guidance.decisionTree ?? null}
            checklistItems={checklistItems}
            localBranchPick={localBranchPick}
            onPickBranch={setLocalBranchPick}
            onChange={(decisionTree) => update({ decisionTree })}
          />
        </div>
      )}
    </div>
  );
}

function FieldGroup({
  icon,
  label,
  children,
}: {
  icon: React.ReactNode;
  label: string;
  children: React.ReactNode;
}) {
  return (
    <div>
      <div className="flex items-center gap-1.5 text-xs font-medium text-text-muted mb-1">
        {icon} {label}
      </div>
      {children}
    </div>
  );
}

// ─── Template Links ─────────────────────────────────────────

export function TemplateLinksField({
  links,
  onChange,
}: {
  links: TemplateLink[];
  onChange: (next: TemplateLink[]) => void;
}) {
  const isViewOnly = useViewOnly();
  const [adding, setAdding] = useState(false);
  const [label, setLabel] = useState("");
  const [url, setUrl] = useState("");

  const add = () => {
    if (!label.trim() || !url.trim()) return;
    onChange([...links, { label: label.trim(), url: url.trim() }]);
    setLabel("");
    setUrl("");
    setAdding(false);
  };

  const remove = (index: number) => onChange(links.filter((_, i) => i !== index));

  return (
    <FieldGroup icon={<ExternalLink size={11} />} label="TEMPLATES">
      <div className="space-y-1">
        {links.map((link, i) => (
          <div key={i} className="flex items-center gap-2 group text-sm">
            <StoredLink
              href={link.url}
              className="flex-1 text-accent hover:underline truncate"
              textClassName="flex-1 text-text truncate"
            >
              {link.label}
            </StoredLink>
            {!isViewOnly && (
              <button
                onClick={() => remove(i)}
                className="opacity-0 group-hover:opacity-100 text-text-muted hover:text-danger"
              >
                <X size={12} />
              </button>
            )}
          </div>
        ))}
      </div>
      {isViewOnly ? null : adding ? (
        <div className="flex flex-col gap-1 mt-1.5">
          <input
            value={label}
            onChange={(e) => setLabel(e.target.value)}
            placeholder="Label (e.g. Welcome Email)"
            className="px-2 py-1 text-sm bg-surface border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://..."
            className="px-2 py-1 text-sm bg-surface border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
          <div className="flex gap-2">
            <button onClick={add} className="text-xs text-accent hover:text-accent-hover">
              Add
            </button>
            <button
              onClick={() => {
                setAdding(false);
                setLabel("");
                setUrl("");
              }}
              className="text-xs text-text-muted hover:text-text"
            >
              Cancel
            </button>
          </div>
        </div>
      ) : (
        <button
          onClick={() => setAdding(true)}
          className="flex items-center gap-1 mt-1 text-xs text-text-muted hover:text-text"
        >
          <Plus size={12} /> Add template link
        </button>
      )}
    </FieldGroup>
  );
}

// ─── Decision Tree (T028 + T029) ────────────────────────────

function DecisionTreeField({
  tree,
  checklistItems,
  localBranchPick,
  onPickBranch,
  onChange,
}: {
  tree: DecisionTree | null;
  checklistItems: ChecklistItemMini[];
  localBranchPick: string | null;
  onPickBranch: (id: string | null) => void;
  onChange: (next: DecisionTree | null) => void;
}) {
  const isViewOnly = useViewOnly();
  const [editing, setEditing] = useState(false);
  const branches = tree?.branches ?? [];

  const addBranch = () => {
    const next: DecisionTree = {
      branches: [
        ...branches,
        {
          id: `branch_${Math.random().toString(36).slice(2, 9)}`,
          label: "New branch",
          itemIds: [],
        },
      ],
    };
    onChange(next);
  };

  const updateBranch = (
    branchId: string,
    patch: Partial<{ label: string; itemIds: string[] }>,
  ) => {
    const next: DecisionTree = {
      branches: branches.map((b) => (b.id === branchId ? { ...b, ...patch } : b)),
    };
    onChange(next);
  };

  const removeBranch = (branchId: string) => {
    const next = branches.filter((b) => b.id !== branchId);
    onChange(next.length > 0 ? { branches: next } : null);
  };

  const toggleItemInBranch = (branchId: string, itemId: string) => {
    const branch = branches.find((b) => b.id === branchId);
    if (!branch) return;
    const itemIds = branch.itemIds.includes(itemId)
      ? branch.itemIds.filter((id) => id !== itemId)
      : [...branch.itemIds, itemId];
    updateBranch(branchId, { itemIds });
  };

  // Runner: which checklist items are revealed by the current branch pick
  const revealedItems = useMemo(() => {
    if (!localBranchPick) return null;
    const branch = branches.find((b) => b.id === localBranchPick);
    if (!branch) return null;
    return branch.itemIds
      .map((id) => checklistItems.find((i) => i.id === id))
      .filter(Boolean) as ChecklistItemMini[];
  }, [localBranchPick, branches, checklistItems]);

  if (isViewOnly && branches.length === 0) return null;

  return (
    <FieldGroup icon={<GitBranch size={11} />} label="DECISION TREE">
      {branches.length === 0 && !editing ? (
        <button
          onClick={() => {
            setEditing(true);
            addBranch();
          }}
          className="flex items-center gap-1 text-xs text-text-muted hover:text-text"
        >
          <Plus size={12} /> Add a decision branch
        </button>
      ) : (
        <div className="space-y-2">
          {/* Runner: branch picker */}
          {!editing && (
            <div className="flex flex-wrap gap-1.5">
              {branches.map((b) => (
                <button
                  key={b.id}
                  onClick={() =>
                    onPickBranch(localBranchPick === b.id ? null : b.id)
                  }
                  className={`px-2 py-1 text-xs rounded border transition-colors ${
                    localBranchPick === b.id
                      ? "border-accent bg-accent/10 text-accent"
                      : "border-border text-text-muted hover:text-text"
                  }`}
                >
                  {b.label}
                </button>
              ))}
              {!isViewOnly && (
                <button
                  onClick={() => setEditing(true)}
                  className="px-2 py-1 text-xs text-text-muted hover:text-text"
                >
                  Edit
                </button>
              )}
            </div>
          )}

          {/* Runner: revealed items */}
          {!editing && revealedItems && revealedItems.length > 0 && (
            <div className="px-2 py-1.5 rounded border border-accent/30 bg-accent/5 text-xs text-text">
              <div className="text-[10px] uppercase tracking-wide text-accent mb-1">
                Steps for this branch
              </div>
              <ul className="ml-3 list-disc space-y-0.5">
                {revealedItems.map((it) => (
                  <li key={it.id}>{it.title}</li>
                ))}
              </ul>
            </div>
          )}
          {!editing && revealedItems && revealedItems.length === 0 && (
            <div className="text-[11px] text-text-muted italic">
              No checklist items linked to this branch.
            </div>
          )}

          {/* Editor */}
          {editing && (
            <div className="space-y-2">
              {branches.map((b) => (
                <div
                  key={b.id}
                  className="border border-border rounded p-2 bg-bg space-y-1.5"
                >
                  <div className="flex items-center gap-2">
                    <input
                      value={b.label}
                      onChange={(e) => updateBranch(b.id, { label: e.target.value })}
                      className="flex-1 px-2 py-1 text-sm bg-surface border border-border rounded text-text focus:outline-none focus:border-accent"
                      placeholder="Branch label (e.g. Tier 1)"
                    />
                    <button
                      onClick={() => removeBranch(b.id)}
                      className="text-text-muted hover:text-danger"
                    >
                      <X size={14} />
                    </button>
                  </div>
                  {checklistItems.length === 0 ? (
                    <div className="text-[11px] text-text-muted italic">
                      Add checklist items to this task first, then come back to link them to
                      branches.
                    </div>
                  ) : (
                    <div className="space-y-0.5 max-h-40 overflow-y-auto">
                      {checklistItems.map((it) => (
                        <label
                          key={it.id}
                          className="flex items-center gap-2 text-xs text-text cursor-pointer hover:bg-surface-2 px-1 py-0.5 rounded"
                        >
                          <input
                            type="checkbox"
                            checked={b.itemIds.includes(it.id)}
                            onChange={() => toggleItemInBranch(b.id, it.id)}
                            className="rounded border-border accent-accent"
                          />
                          <span className="truncate">{it.title}</span>
                        </label>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              <div className="flex gap-2">
                <button
                  onClick={addBranch}
                  className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover"
                >
                  <Plus size={12} /> Add branch
                </button>
                <button
                  onClick={() => setEditing(false)}
                  className="text-xs text-text-muted hover:text-text"
                >
                  Done
                </button>
              </div>
            </div>
          )}
        </div>
      )}
    </FieldGroup>
  );
}
