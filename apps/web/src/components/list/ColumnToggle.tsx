'use client';

import { useState, useRef, useEffect } from 'react';
import { Columns3, Check, ChevronDown } from 'lucide-react';

export type ColumnDef = {
  key: string;
  label: string;
};

type ColumnToggleProps = {
  columns: ColumnDef[];
  visible: Set<string>;
  onChange: (next: Set<string>) => void;
};

export function ColumnToggle({ columns, visible, onChange }: ColumnToggleProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  const toggle = (key: string) => {
    const next = new Set(visible);
    if (next.has(key)) {
      next.delete(key);
    } else {
      next.add(key);
    }
    onChange(next);
  };

  return (
    <div ref={ref} className="relative">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        className="flex items-center gap-1.5 px-2.5 py-1.5 text-xs bg-surface border border-border rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
      >
        <Columns3 size={12} />
        Columns
        <ChevronDown size={12} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>

      {open && (
        <div className="absolute top-full right-0 mt-1 min-w-[180px] bg-surface border border-border rounded-lg shadow-lg z-50 py-1 max-h-64 overflow-y-auto">
          {columns.map((col) => {
            const isVisible = visible.has(col.key);
            return (
              <button
                key={col.key}
                type="button"
                onClick={() => toggle(col.key)}
                className="flex items-center gap-2 w-full px-3 py-1.5 text-xs text-left text-text hover:bg-surface-2 transition-colors"
              >
                <span
                  className={`flex items-center justify-center h-3.5 w-3.5 rounded border ${
                    isVisible ? 'bg-accent border-accent' : 'border-border'
                  }`}
                >
                  {isVisible && <Check size={10} className="text-white" />}
                </span>
                <span className="truncate">{col.label}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
