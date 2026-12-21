"use client";

import { useEffect, useState } from "react";

type Heading = { id: string; text: string; level: 2 | 3 };

/**
 * Right-rail table of contents. Auto-built from the rendered <h2>/<h3>
 * elements after mount; tracks the currently visible section via
 * IntersectionObserver. Hidden on screens narrower than xl.
 */
export function DocsTOC() {
  const [headings, setHeadings] = useState<Heading[]>([]);
  const [activeId, setActiveId] = useState<string>("");

  useEffect(() => {
    // Run after content has rendered. Scope to the .docs-content container
    // so we don't pick up h2s in the sidebar or topbar.
    const root = document.querySelector(".docs-content");
    if (!root) return;
    const nodes = Array.from(root.querySelectorAll<HTMLElement>("h2[id], h3[id]"));
    setHeadings(
      nodes.map((n) => ({
        id: n.id,
        text: n.textContent ?? "",
        level: n.tagName === "H2" ? 2 : 3,
      })),
    );

    if (nodes.length === 0) return;

    // IntersectionObserver: highlight the topmost heading currently above the
    // 30%-from-top mark. Simple, no scroll-event spam.
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
        if (visible[0]) setActiveId(visible[0].target.id);
      },
      { rootMargin: "-80px 0px -70% 0px", threshold: 0 },
    );
    nodes.forEach((n) => observer.observe(n));
    return () => observer.disconnect();
  }, []);

  if (headings.length === 0) return null;

  return (
    <nav
      aria-label="On this page"
      className="sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto"
    >
      <div className="text-[11px] font-semibold uppercase tracking-wider text-text-muted mb-3">
        On this page
      </div>
      <ul className="space-y-1.5 border-l border-border">
        {headings.map((h) => {
          const isActive = activeId === h.id;
          return (
            <li key={h.id}>
              <a
                href={`#${h.id}`}
                className={`block -ml-px pl-3 py-0.5 text-[13px] border-l transition-colors ${
                  h.level === 3 ? "pl-5" : ""
                } ${
                  isActive
                    ? "border-accent text-accent"
                    : "border-transparent text-text-muted hover:text-text"
                }`}
              >
                {h.text}
              </a>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
