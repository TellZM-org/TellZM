"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { Workflow, Boxes, Sparkles, BookOpen, type LucideIcon } from "lucide-react";
import { DOC_SECTIONS } from "../../../content/docs/manifest";

const ICONS: Record<string, LucideIcon> = {
  Workflow,
  Boxes,
  Sparkles,
  BookOpen,
};

export function DocsSidebar() {
  const pathname = usePathname();
  const activeSlug = pathname?.replace(/^\/docs\/?/, "") || "";

  return (
    <nav
      aria-label="Docs navigation"
      className="space-y-7 sticky top-20 max-h-[calc(100vh-6rem)] overflow-y-auto pr-2"
    >
      <Link
        href="/docs"
        className={`flex items-center gap-2 text-sm font-medium transition-colors ${
          activeSlug === ""
            ? "text-accent"
            : "text-text hover:text-accent"
        }`}
      >
        <BookOpen size={14} />
        Overview
      </Link>

      {DOC_SECTIONS.map((section) => {
        const Icon = ICONS[section.icon] ?? Sparkles;
        return (
          <div key={section.slug}>
            <div className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-wider text-text-muted mb-2.5">
              <Icon size={12} />
              {section.title}
            </div>
            <ul className="space-y-0.5 -ml-2">
              {section.pages.map((page) => {
                const isActive = activeSlug === page.slug;
                return (
                  <li key={page.slug}>
                    <Link
                      href={`/docs/${page.slug}`}
                      className={`group flex items-center justify-between gap-2 px-2 py-1.5 rounded-md text-sm transition-colors ${
                        isActive
                          ? "bg-accent/10 text-accent font-medium"
                          : "text-text-muted hover:text-text hover:bg-surface-2/60"
                      }`}
                    >
                      <span className="truncate">{page.title}</span>
                      {isActive && (
                        <span className="size-1.5 rounded-full bg-accent shrink-0" />
                      )}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        );
      })}
    </nav>
  );
}
