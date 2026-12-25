"use client";

import { useEffect, useState, type ReactNode } from "react";

export type GridItem = { i: string; x: number; y: number; w: number; h: number };

type Props<T extends GridItem> = {
  items: T[];
  renderItem: (item: T, isMobile: boolean) => ReactNode;
  onSelect?: (id: string) => void;
};

/** The places of a report's tiles: a grid of 12 columns, one below the other on a small screen. */
export function ReportGrid<T extends GridItem>({ items, renderItem, onSelect }: Props<T>) {
  const [isMobile, setIsMobile] = useState(false);
  useEffect(() => {
    const mql = window.matchMedia("(max-width: 767px)");
    const handler = (e: MediaQueryListEvent | MediaQueryList) => setIsMobile(e.matches);
    handler(mql);
    mql.addEventListener("change", handler);
    return () => mql.removeEventListener("change", handler);
  }, []);

  // Mobile: stack full-width
  if (isMobile) {
    const sorted = [...items].sort((a, b) => a.y - b.y || a.x - b.x);
    return (
      <div className="flex-1 overflow-auto p-3">
        <div className="space-y-3">
          {sorted.map((item) => (
            <div key={item.i}
              className="bg-surface border border-border rounded-lg overflow-hidden relative"
              style={{ minHeight: Math.max(item.h * 50, 180) }}
              onClick={() => onSelect?.(item.i)}
            >
              {renderItem(item, true)}
            </div>
          ))}
        </div>
      </div>
    );
  }

  // Desktop: CSS grid
  return (
    <div className="flex-1 overflow-auto p-4">
      <div className="grid gap-3" style={{ gridTemplateColumns: "repeat(12, 1fr)", gridAutoRows: "60px" }}>
        {items.map((item) => (
          <div key={item.i}
            className="bg-surface border border-border rounded-lg overflow-hidden relative group"
            style={{ gridColumn: `${item.x + 1} / span ${item.w}`, gridRow: `${item.y + 1} / span ${item.h}` }}
            onClick={() => onSelect?.(item.i)}
          >
            {renderItem(item, false)}
          </div>
        ))}
      </div>
    </div>
  );
}
