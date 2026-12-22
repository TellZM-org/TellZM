"use client";

import { useEffect, useMemo, useState, use } from "react";
import Link from "next/link";
import {
  ArrowLeft,
  Plus,
  Trash2,
  ChevronRight,
  Save,
  Loader2,
  ArrowRightLeft,
  Clock,
} from "lucide-react";
import { useMe, useWorkspaceBySlug, useWorkspaceMembers } from "../../../../../src/hooks/useWorkspace";
import { useMyCapabilities } from "../../../../../src/hooks/useCapabilities";
import { ApiError } from "../../../../../src/lib/api-client";
import {
  useChecklistTemplate,
  useUpdateChecklistTemplate,
  useChecklistRuns,
  type ItemInput,
} from "../../../../../src/hooks/useProcessChecklists";
import { useCompanySlug } from "../../../../../src/hooks/useCompanySlug";

type EditorItem = ItemInput & { clientId: string };

function newClientId(): string {
  return `i_${Math.random().toString(36).slice(2, 10)}`;
}

export default function EditChecklistPage(props: { params: Promise<{ workspaceSlug: string; templateId: string }> }) {
  const params = use(props.params);
  const companySlug = useCompanySlug();
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const workspaceId = workspace?.id;
  const { data: template, isLoading } = useChecklistTemplate(params.templateId);
  const { data: members } = useWorkspaceMembers(workspaceId);
  const update = useUpdateChecklistTemplate(params.templateId);
  // The server lets a workspace owner or admin with the right change a checklist; others view it.
  const { hasCapability } = useMyCapabilities(workspaceId);
  const { data: me } = useMe();
  const myRole = members?.find((m) => m.userId === me?.id)?.role;
  const mayManage = hasCapability("edit_processes") && (myRole === "OWNER" || myRole === "ADMIN");
  const { data: runs } = useChecklistRuns(workspaceId, params.templateId);

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [items, setItems] = useState<EditorItem[]>([]);
  const [dirty, setDirty] = useState(false);
  const [showDepPickerForId, setShowDepPickerForId] = useState<string | null>(null);

  // Initial sync from server. The server returns real ids; the editor uses
  // those as clientIds so dependsOn references in unchanged items stay stable.
  useEffect(() => {
    if (!template) return;
    setName(template.name);
    setDescription(template.description ?? "");
    setItems(
      template.items
        .sort((a, b) => a.position - b.position)
        .map((it) => ({
          clientId: it.id,
          parentClientId: it.parentId,
          position: it.position,
          title: it.title,
          description: it.description,
          assigneeId: it.assigneeId,
          durationHours: it.durationHours,
          dependsOn: it.outgoingDeps.map((d) => d.dependsOnId),
        })),
    );
    setDirty(false);
  }, [template]);

  // Build a sorted DFS so we can render a tree linearly with indent depth.
  const orderedWithDepth = useMemo(() => {
    const byParent = new Map<string | null | undefined, EditorItem[]>();
    for (const it of items) {
      const key = it.parentClientId ?? null;
      const arr = byParent.get(key) ?? [];
      arr.push(it);
      byParent.set(key, arr);
    }
    for (const arr of byParent.values()) arr.sort((a, b) => (a.position ?? 0) - (b.position ?? 0));
    const result: { item: EditorItem; depth: number }[] = [];
    const walk = (parent: string | null, depth: number) => {
      const kids = byParent.get(parent) ?? [];
      for (const k of kids) {
        result.push({ item: k, depth });
        walk(k.clientId, depth + 1);
      }
    };
    walk(null, 0);
    return result;
  }, [items]);

  const itemsById = useMemo(() => {
    const m = new Map<string, EditorItem>();
    for (const it of items) m.set(it.clientId, it);
    return m;
  }, [items]);

  const updateItem = (clientId: string, patch: Partial<EditorItem>) => {
    setItems((prev) => prev.map((it) => (it.clientId === clientId ? { ...it, ...patch } : it)));
    setDirty(true);
  };

  const addRoot = () => {
    setItems((p) => [
      ...p,
      { clientId: newClientId(), parentClientId: null, position: p.length, title: "" },
    ]);
    setDirty(true);
  };

  const addChild = (parentId: string) => {
    setItems((p) => [
      ...p,
      { clientId: newClientId(), parentClientId: parentId, position: p.length, title: "" },
    ]);
    setDirty(true);
  };

  const removeItem = (clientId: string) => {
    if (!confirm("Remove this item and all its children?")) return;
    setItems((prev) => {
      // Remove this item + its descendants
      const toRemove = new Set<string>([clientId]);
      let changed = true;
      while (changed) {
        changed = false;
        for (const it of prev) {
          if (it.parentClientId && toRemove.has(it.parentClientId) && !toRemove.has(it.clientId)) {
            toRemove.add(it.clientId);
            changed = true;
          }
        }
      }
      // Also strip any dependsOn references to removed ids.
      return prev
        .filter((it) => !toRemove.has(it.clientId))
        .map((it) => ({
          ...it,
          dependsOn: (it.dependsOn ?? []).filter((d) => !toRemove.has(d)),
        }));
    });
    setDirty(true);
  };

  const toggleDep = (itemId: string, depId: string) => {
    if (depId === itemId) return;
    setItems((prev) =>
      prev.map((it) => {
        if (it.clientId !== itemId) return it;
        const cur = new Set(it.dependsOn ?? []);
        if (cur.has(depId)) cur.delete(depId);
        else cur.add(depId);
        return { ...it, dependsOn: [...cur] };
      }),
    );
    setDirty(true);
  };

  const save = async () => {
    // Reposition by current order so dragging/sorting persists.
    const positionedItems = orderedWithDepth.map((row, idx) => ({
      ...row.item,
      position: idx,
    }));
    try {
      await update.mutateAsync({
        name: name.trim() || "(untitled)",
        description: description.trim() || null,
        items: positionedItems,
      });
      setDirty(false);
    } catch {
      // Shown below from update.error; the changes stay on screen to try again.
    }
  };

  if (isLoading || !template) {
    return (
      <div className="flex items-center justify-center h-full text-sm text-text-muted">
        <Loader2 className="animate-spin mr-2" size={14} /> Loading…
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="max-w-4xl mx-auto px-6 py-8 space-y-6">
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/process-checklists`}
          className="inline-flex items-center gap-1 text-xs text-text-muted hover:text-text"
        >
          <ArrowLeft size={12} /> All checklists
        </Link>

        {!mayManage && members && (
          <p className="text-xs text-text-muted border border-border rounded-md px-3 py-2 bg-surface-2">
            You can view this checklist. A workspace owner or admin changes it.
          </p>
        )}
        <fieldset disabled={!mayManage} className="min-w-0 border-0 p-0 m-0 space-y-6 disabled:opacity-60">
        <div className="space-y-3">
          <input
            type="text"
            value={name}
            onChange={(e) => {
              setName(e.target.value);
              setDirty(true);
            }}
            placeholder="Checklist name"
            className="w-full px-3 py-2 text-2xl font-semibold bg-transparent border-b border-border text-text focus:outline-none focus:border-accent"
          />
          <textarea
            value={description}
            onChange={(e) => {
              setDescription(e.target.value);
              setDirty(true);
            }}
            placeholder="Optional description…"
            rows={2}
            className="w-full px-3 py-2 text-sm bg-bg border border-border rounded text-text placeholder:text-text-muted focus:outline-none focus:border-accent"
          />
        </div>

        <div className="space-y-1">
          {orderedWithDepth.length === 0 && (
            <p className="text-sm text-text-muted py-4 text-center">No items yet.</p>
          )}
          {orderedWithDepth.map(({ item, depth }) => (
            <div
              key={item.clientId}
              className="flex items-start gap-2 p-2 border border-border rounded bg-surface"
              style={{ marginLeft: depth * 24 }}
            >
              {depth > 0 && <ChevronRight size={12} className="text-text-muted mt-2.5" />}
              <div className="flex-1 min-w-0 space-y-1">
                <input
                  type="text"
                  value={item.title}
                  onChange={(e) => updateItem(item.clientId, { title: e.target.value })}
                  placeholder="Task title"
                  className="w-full px-2 py-1 text-sm bg-transparent border border-transparent rounded text-text hover:bg-bg focus:bg-bg focus:border-border focus:outline-none"
                />
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <select
                    value={item.assigneeId ?? ""}
                    onChange={(e) => updateItem(item.clientId, { assigneeId: e.target.value || null })}
                    className="px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                  >
                    <option value="">No assignee</option>
                    {members?.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.user.name ?? m.user.email}
                      </option>
                    ))}
                  </select>
                  <label className="inline-flex items-center gap-1 text-text-muted">
                    <Clock size={11} />
                    <input
                      type="number"
                      min={0}
                      value={item.durationHours ?? ""}
                      onChange={(e) =>
                        updateItem(item.clientId, {
                          durationHours: e.target.value ? Number(e.target.value) : null,
                        })
                      }
                      placeholder="hours"
                      className="w-16 px-1.5 py-1 text-xs bg-bg border border-border rounded text-text"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      setShowDepPickerForId(showDepPickerForId === item.clientId ? null : item.clientId)
                    }
                    className="inline-flex items-center gap-1 px-1.5 py-1 text-xs text-text-muted hover:text-text border border-border rounded"
                  >
                    <ArrowRightLeft size={11} />
                    {(item.dependsOn ?? []).length} dep{(item.dependsOn ?? []).length === 1 ? "" : "s"}
                  </button>
                  <button
                    type="button"
                    onClick={() => addChild(item.clientId)}
                    className="text-text-muted hover:text-text"
                    title="Add child"
                  >
                    <Plus size={12} />
                  </button>
                  <button
                    type="button"
                    onClick={() => removeItem(item.clientId)}
                    className="text-text-muted hover:text-danger ml-auto"
                  >
                    <Trash2 size={12} />
                  </button>
                </div>
                {showDepPickerForId === item.clientId && (
                  <div className="border border-border rounded p-2 bg-bg space-y-1 mt-1">
                    <div className="text-[10px] uppercase tracking-wide text-text-muted">
                      This item depends on…
                    </div>
                    {items
                      .filter((other) => other.clientId !== item.clientId)
                      .map((other) => (
                        <label
                          key={other.clientId}
                          className="flex items-center gap-2 text-xs text-text cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={(item.dependsOn ?? []).includes(other.clientId)}
                            onChange={() => toggleDep(item.clientId, other.clientId)}
                          />
                          <span className="truncate">{other.title || "(untitled)"}</span>
                        </label>
                      ))}
                  </div>
                )}
              </div>
            </div>
          ))}
          <button
            onClick={addRoot}
            className="inline-flex items-center gap-1 mt-2 px-3 py-1.5 text-xs rounded border border-border text-text-muted hover:text-text hover:bg-surface-2"
          >
            <Plus size={12} /> Add item
          </button>
        </div>
        </fieldset>

        <section className="border border-border rounded-lg bg-surface p-4 space-y-3">
          <h2 className="text-sm font-semibold text-text">Runs</h2>
          {!runs?.length ? (
            <p className="text-xs text-text-muted italic">No runs yet.</p>
          ) : (
            <div className="border border-border rounded divide-y divide-border overflow-hidden">
              {runs.map((run) => (
                <Link
                  key={run.id}
                  href={`${companySlug ? `/${companySlug}` : ""}/${params.workspaceSlug}/process-checklist-runs/${run.id}`}
                  className="flex flex-wrap items-center gap-3 px-3 py-2 text-xs hover:bg-surface-2"
                >
                  <span className="font-medium text-text">{new Date(run.startedAt).toLocaleString()}</span>
                  <span className="text-text-muted">started by {run.startedBy.name ?? run.startedBy.email}</span>
                  <span className="px-1.5 py-0.5 rounded bg-surface-2 text-text-muted capitalize">
                    {run.status.toLowerCase()}
                  </span>
                  <span className="tabular-nums text-text-muted ml-auto">
                    {run.progress.done} of {run.progress.total} done
                  </span>
                  <ChevronRight size={12} className="text-text-muted" />
                </Link>
              ))}
            </div>
          )}
        </section>

        {update.isError && (
          <p role="alert" className="text-sm text-danger">
            {update.error instanceof ApiError ? update.error.message : "The changes could not be saved. Try again."}
          </p>
        )}
        {mayManage && <div className="sticky bottom-4 flex justify-end">
          <button
            onClick={() => void save()}
            disabled={!dirty || update.isPending}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-accent text-white text-sm hover:bg-accent-hover disabled:opacity-50"
          >
            {update.isPending ? <Loader2 className="animate-spin" size={14} /> : <Save size={14} />}
            {dirty ? "Save changes" : "Saved"}
          </button>
        </div>}
      </div>
    </div>
  );
}
