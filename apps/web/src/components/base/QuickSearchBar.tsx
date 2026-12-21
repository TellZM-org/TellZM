"use client";

// 058 US 2 — header search input. Debounced 200ms, Cmd+/ shortcut, clears on view switch.
import { useEffect, useRef, useState } from "react";
import { Search, X } from "lucide-react";

type Props = {
  value: string;
  onChange: (next: string) => void;
  placeholder?: string;
};

export function QuickSearchBar({ value, onChange, placeholder = "Search records…" }: Props) {
  const [local, setLocal] = useState(value);
  const ref = useRef<HTMLInputElement | null>(null);

  // Sync external resets (e.g. view switch in parent).
  useEffect(() => {
    setLocal(value);
  }, [value]);

  // Debounce input → onChange.
  useEffect(() => {
    if (local === value) return;
    const t = setTimeout(() => onChange(local), 200);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [local]);

  // Cmd+/ shortcut to focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "/") {
        e.preventDefault();
        ref.current?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <div className="relative inline-flex items-center">
      <Search size={12} className="absolute left-2 text-text-muted" />
      <input
        ref={ref}
        type="text"
        value={local}
        onChange={(e) => setLocal(e.target.value)}
        placeholder={placeholder}
        className="pl-7 pr-7 py-1.5 text-xs bg-surface-2 border border-border rounded-md text-text placeholder:text-text-muted focus:outline-none focus:border-accent w-[220px]"
      />
      {local && (
        <button
          type="button"
          onClick={() => {
            setLocal("");
            onChange("");
          }}
          className="absolute right-1.5 text-text-muted hover:text-text"
          title="Clear search"
        >
          <X size={11} />
        </button>
      )}
    </div>
  );
}
