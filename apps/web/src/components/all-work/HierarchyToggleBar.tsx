"use client";

import { useAllWorkStore } from "../../stores/all-work.store";

const TOGGLES = [
  { key: "showSections", label: "Sections" },
  { key: "showSubSections", label: "Sub-sections" },
  { key: "showTasks", label: "Tasks" },
] as const;

export function HierarchyToggleBar() {
  const store = useAllWorkStore();
  const toggleFns: Record<string, () => void> = {
    showSections: store.toggleSections,
    showSubSections: store.toggleSubSections,
    showTasks: store.toggleTasks,
  };

  return (
    <div className="flex items-center gap-1.5">
      <span className="text-[10px] text-text-muted uppercase tracking-wide">Hierarchy</span>
      {TOGGLES.map(({ key, label }) => {
        const active = store[key];
        return (
          <button
            key={key}
            onClick={() => toggleFns[key]?.()}
            className={`px-2 py-0.5 text-xs rounded-full border transition-colors ${
              active
                ? "border-accent text-accent bg-accent/10"
                : "border-border text-text-muted hover:text-text"
            }`}
          >
            {label}
          </button>
        );
      })}
    </div>
  );
}
