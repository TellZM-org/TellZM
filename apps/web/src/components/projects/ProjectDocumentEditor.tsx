"use client";

import { useEffect, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  GripVertical,
  Plus,
  Save,
  Trash2,
  Loader2,
  RotateCcw,
} from "lucide-react";
import { api } from "../../lib/api-client";
import { MarkdownField } from "../ui/MarkdownField";

export type DocSection = {
  key: string;
  title: string;
  content: string;
};

type Props = {
  projectId: string;
};

export function ProjectDocumentEditor({ projectId }: Props) {
  const [sections, setSections] = useState<DocSection[] | null>(null);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    try {
      const data = await api.get<{ sections: DocSection[] }>(`/projects/${projectId}/document`);
      setSections(data.sections);
      // Default: expand sections with content; collapse empty ones.
      const initOpen: Record<string, boolean> = {};
      for (const s of data.sections) initOpen[s.key] = s.content.trim().length > 0;
      setOpen(initOpen);
      setDirty(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, [projectId]);

  const updateSection = (idx: number, patch: Partial<DocSection>) => {
    setSections((prev) => {
      if (!prev) return prev;
      const next = [...prev];
      next[idx] = { ...next[idx]!, ...patch };
      return next;
    });
    setDirty(true);
  };

  const removeSection = (idx: number) => {
    if (!sections) return;
    if (!confirm(`Remove "${sections[idx]!.title}" from this project document?`)) return;
    setSections(sections.filter((_, i) => i !== idx));
    setDirty(true);
  };

  const moveSection = (idx: number, dir: -1 | 1) => {
    setSections((prev) => {
      if (!prev) return prev;
      const next = [...prev];
      const target = idx + dir;
      if (target < 0 || target >= next.length) return prev;
      [next[idx], next[target]] = [next[target]!, next[idx]!];
      return next;
    });
    setDirty(true);
  };

  const addSection = () => {
    const title = prompt("Section title?")?.trim();
    if (!title) return;
    const key = `custom_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setSections((prev) => [...(prev ?? []), { key, title, content: "" }]);
    setOpen((o) => ({ ...o, [key]: true }));
    setDirty(true);
  };

  const save = async () => {
    if (!sections) return;
    setSaving(true);
    setError(null);
    try {
      await api.patch(`/projects/${projectId}/document`, { sections });
      setDirty(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Save failed");
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center p-8 text-sm text-text-muted">
        <Loader2 className="animate-spin mr-2" size={14} /> Loading project document…
      </div>
    );
  }
  if (!sections) {
    return <div className="text-xs text-danger">Failed to load document.</div>;
  }

  return (
    <div className="space-y-3">
      {error && (
        <div className="text-xs text-danger bg-danger/10 border border-danger/30 rounded p-2">{error}</div>
      )}
      <p className="text-xs text-text-muted">
        Default sections follow PMO structure. Content supports{" "}
        <strong className="text-text">Markdown</strong> — headings, lists, tables, links, code,
        bold/italic. Click <em>Preview</em> on any section to see the rendered output.
      </p>

      <div className="space-y-2">
        {sections.map((s, idx) => {
          const isOpen = !!open[s.key];
          return (
            <div key={s.key} className="border border-border rounded-md bg-surface">
              <div className="flex items-center gap-1 px-2 py-1.5">
                <button
                  type="button"
                  className="text-text-muted hover:text-text"
                  onClick={() => setOpen((o) => ({ ...o, [s.key]: !isOpen }))}
                  title={isOpen ? "Collapse" : "Expand"}
                >
                  {isOpen ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                </button>
                <input
                  type="text"
                  value={s.title}
                  onChange={(e) => updateSection(idx, { title: e.target.value })}
                  className="flex-1 px-2 py-1 text-sm bg-transparent border border-transparent rounded text-text hover:bg-bg focus:bg-bg focus:border-border focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => moveSection(idx, -1)}
                  disabled={idx === 0}
                  className="text-text-muted hover:text-text disabled:opacity-30"
                  title="Move up"
                >
                  <GripVertical size={14} className="rotate-90" />
                </button>
                <button
                  type="button"
                  onClick={() => moveSection(idx, 1)}
                  disabled={idx === sections.length - 1}
                  className="text-text-muted hover:text-text disabled:opacity-30"
                  title="Move down"
                >
                  <GripVertical size={14} className="-rotate-90" />
                </button>
                <button
                  type="button"
                  onClick={() => removeSection(idx)}
                  className="text-text-muted hover:text-danger"
                  title="Remove section"
                >
                  <Trash2 size={14} />
                </button>
              </div>
              {isOpen && (
                <div className="px-3 pb-3">
                  <MarkdownField
                    value={s.content}
                    onChange={(content) => updateSection(idx, { content })}
                    placeholder={`Write the ${s.title.toLowerCase()} for this project — Markdown supported (#, **bold**, lists, links, tables …)`}
                  />
                </div>
              )}
            </div>
          );
        })}
      </div>

      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={addSection}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded border border-border text-text-muted hover:text-text hover:bg-surface-2"
        >
          <Plus size={12} /> Add section
        </button>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void load()}
            disabled={!dirty || saving}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded text-text-muted hover:text-text hover:bg-surface-2 disabled:opacity-40"
          >
            <RotateCcw size={12} /> Discard
          </button>
          <button
            type="button"
            onClick={() => void save()}
            disabled={!dirty || saving}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs rounded bg-accent text-white hover:bg-accent-hover disabled:opacity-50"
          >
            {saving ? <Loader2 size={12} className="animate-spin" /> : <Save size={12} />}
            {dirty ? "Save document" : "Saved"}
          </button>
        </div>
      </div>
    </div>
  );
}

