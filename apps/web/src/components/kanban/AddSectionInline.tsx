"use client";

import { useState, useRef, useEffect } from "react";

const SECTION_COLORS = [
  "#888884",
  "#60A5FA",
  "#34D399",
  "#FBBF24",
  "#F87171",
  "#FB923C",
  "#A78BFA",
  "#F472B6",
  "#2DD4BF",
  "#7C6FF7",
];

type AddSectionInlineProps = {
  onClose: () => void;
  onAdd: (name: string, color?: string) => void;
};

export function AddSectionInline({ onClose, onAdd }: AddSectionInlineProps) {
  const [name, setName] = useState("");
  const [color, setColor] = useState(SECTION_COLORS[0]);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const handleSubmit = () => {
    const trimmed = name.trim();
    if (!trimmed) return;
    onAdd(trimmed, color);
    setName("");
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter") {
      e.preventDefault();
      handleSubmit();
    } else if (e.key === "Escape") {
      onClose();
    }
  };

  return (
    <div className="w-72 shrink-0 p-2 bg-surface border border-border rounded-lg">
      <input
        ref={inputRef}
        type="text"
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={() => {
          if (!name.trim()) onClose();
        }}
        placeholder="Section name..."
        className="w-full px-3 py-2 text-sm bg-surface-2 border border-border rounded-lg text-text placeholder:text-text-muted focus:outline-none focus:border-accent mb-2"
      />

      <div className="flex gap-1.5 mb-3 flex-wrap">
        {SECTION_COLORS.map((c) => (
          <button
            key={c}
            onClick={() => setColor(c)}
            className={`w-5 h-5 rounded-full transition-transform ${
              color === c ? "scale-125 ring-2 ring-offset-1 ring-offset-surface" : ""
            }`}
            style={{ backgroundColor: c, outlineColor: color === c ? c : undefined }}
          />
        ))}
      </div>

      <div className="flex gap-2">
        <button
          onClick={handleSubmit}
          disabled={!name.trim()}
          className="flex-1 px-3 py-1.5 text-xs font-medium bg-accent text-white rounded-lg hover:bg-accent-hover transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
        >
          Add section
        </button>
        <button
          onClick={onClose}
          className="px-3 py-1.5 text-xs text-text-muted bg-surface-2 rounded-lg hover:bg-surface-2/80 transition-colors"
        >
          Cancel
        </button>
      </div>
    </div>
  );
}
