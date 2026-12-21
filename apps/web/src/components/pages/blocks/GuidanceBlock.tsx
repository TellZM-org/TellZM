"use client";

import { useState, useCallback } from "react";
import { BookOpen, AlertTriangle, GitBranch, Link2, Plus, X } from "lucide-react";
import { StoredLink } from "../../ui/StoredLink";

type LinkItem = { label: string; url: string };
type Content = {
  recipe: string;
  quickNotes: string;
  decisionTree: string;
  links: LinkItem[];
};

type Props = {
  block: { content: unknown; props: Record<string, unknown> };
  readOnly?: boolean;
  onUpdate: (content: unknown, props?: Record<string, unknown>) => void;
};

const TABS = [
  { key: "recipe", label: "Recipe", icon: BookOpen },
  { key: "quickNotes", label: "Quick Notes", icon: AlertTriangle },
  { key: "decisionTree", label: "Decision Tree", icon: GitBranch },
  { key: "links", label: "Links", icon: Link2 },
] as const;

type TabKey = (typeof TABS)[number]["key"];

export function GuidanceBlock({ block, readOnly, onUpdate }: Props) {
  const content = block.content as Content;
  const data: Content = {
    recipe: content?.recipe ?? "",
    quickNotes: content?.quickNotes ?? "",
    decisionTree: content?.decisionTree ?? "",
    links: content?.links ?? [],
  };
  const [activeTab, setActiveTab] = useState<TabKey>("recipe");

  const updateField = useCallback(
    (key: string, value: unknown) => onUpdate({ ...data, [key]: value }),
    [data, onUpdate],
  );

  const addLink = useCallback(() => {
    updateField("links", [...data.links, { label: "", url: "" }]);
  }, [data.links, updateField]);

  const removeLink = useCallback(
    (idx: number) => {
      updateField("links", data.links.filter((_, i) => i !== idx));
    },
    [data.links, updateField],
  );

  const updateLink = useCallback(
    (idx: number, field: keyof LinkItem, value: string) => {
      const updated = data.links.map((l, i) => (i === idx ? { ...l, [field]: value } : l));
      updateField("links", updated);
    },
    [data.links, updateField],
  );

  const textKey = activeTab as keyof Pick<Content, "recipe" | "quickNotes" | "decisionTree">;

  return (
    <div className="rounded-lg border border-border bg-surface overflow-hidden">
      <div className="flex gap-0 bg-accent/5 border-b border-border">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`flex items-center gap-1.5 px-3 py-2 text-xs font-medium transition-colors ${
                activeTab === tab.key
                  ? "text-accent border-b-2 border-accent bg-accent/10"
                  : "text-text-muted hover:text-text"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="p-3 min-h-[80px]">
        {activeTab !== "links" ? (
          readOnly ? (
            <p className="text-sm text-text whitespace-pre-wrap">
              {data[textKey] || <span className="text-text-muted italic">No content yet</span>}
            </p>
          ) : (
            <textarea
              value={data[textKey] as string}
              onChange={(e) => updateField(activeTab, e.target.value)}
              placeholder={`Enter ${TABS.find((t) => t.key === activeTab)?.label?.toLowerCase()}...`}
              rows={4}
              className="w-full text-sm bg-transparent outline-none text-text resize-none"
            />
          )
        ) : (
          <div className="space-y-2">
            {data.links.map((link, i) => (
              <div key={i} className="flex items-center gap-2">
                {readOnly ? (
                  <StoredLink href={link.url} className="text-sm text-accent hover:underline" textClassName="text-sm text-text">
                    {link.label || link.url}
                  </StoredLink>
                ) : (
                  <>
                    <input
                      value={link.label}
                      onChange={(e) => updateLink(i, "label", e.target.value)}
                      placeholder="Label"
                      className="flex-1 text-sm bg-surface-2 rounded px-2 py-1 text-text outline-none border border-border"
                    />
                    <input
                      value={link.url}
                      onChange={(e) => updateLink(i, "url", e.target.value)}
                      placeholder="https://..."
                      className="flex-1 text-sm bg-surface-2 rounded px-2 py-1 text-text outline-none border border-border"
                    />
                    <button type="button" onClick={() => removeLink(i)} className="text-text-muted hover:text-danger">
                      <X className="w-4 h-4" />
                    </button>
                  </>
                )}
              </div>
            ))}
            {!readOnly && (
              <button
                type="button"
                onClick={addLink}
                className="flex items-center gap-1 text-xs text-accent hover:text-accent-hover"
              >
                <Plus className="w-3.5 h-3.5" /> Add link
              </button>
            )}
            {readOnly && data.links.length === 0 && (
              <p className="text-sm text-text-muted italic">No links yet</p>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
