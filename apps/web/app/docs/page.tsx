import type { Metadata } from "next";
import Link from "next/link";
import { Workflow, Boxes, ArrowRight, BookOpen, type LucideIcon } from "lucide-react";
import { DOC_SECTIONS } from "../../content/docs/manifest";
import { fillDocsText } from "../../src/lib/docs-text";

const ICONS: Record<string, LucideIcon> = { Workflow, Boxes, BookOpen };

export const metadata: Metadata = {
  description:
    "TellZM documentation — n8n nodes, MCP server, integrations, and reference.",
  alternates: {
    canonical: "/docs",
  },
};

export default function DocsIndex() {
  return (
    <div className="max-w-3xl">
      {/* Hero */}
      <div className="mb-12">
        <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-border bg-surface-2/40 text-[11px] font-medium text-text-muted mb-4">
          <span className="size-1.5 rounded-full bg-success" />
          Docs are live
        </div>
        <h1 className="text-4xl font-semibold tracking-tight text-text mb-3">
          TellZM documentation
        </h1>
        <p className="text-lg text-text-muted leading-relaxed">
          Reference for connecting TellZM to your other tools and AI assistants —
          n8n workflows, MCP-aware models, and custom HTTP clients.
        </p>
      </div>

      {/* Section cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {DOC_SECTIONS.map((section) => {
          const Icon = ICONS[section.icon] ?? BookOpen;
          const firstPage = section.pages[0];
          return (
            <Link
              key={section.slug}
              href={firstPage ? `/docs/${firstPage.slug}` : "/docs"}
              className="group relative flex flex-col p-5 rounded-xl border border-border bg-surface/40 hover:border-accent/50 hover:bg-surface-2/40 transition-all"
            >
              <div className="flex items-start justify-between mb-3">
                <div className="flex items-center justify-center size-9 rounded-lg bg-accent/10 text-accent">
                  <Icon size={18} />
                </div>
                <ArrowRight
                  size={16}
                  className="text-text-muted group-hover:text-accent group-hover:translate-x-0.5 transition-all"
                />
              </div>
              <h2 className="text-base font-semibold text-text mb-1.5">
                {section.title}
              </h2>
              {section.description && (
                <p className="text-sm text-text-muted leading-relaxed mb-3 flex-1">
                  {fillDocsText(section.description)}
                </p>
              )}
              <div className="flex items-center gap-1.5 text-[11px] text-text-muted">
                <span>
                  {section.pages.length} page{section.pages.length === 1 ? "" : "s"}
                </span>
                <span>·</span>
                <span>Start with {firstPage?.title ?? "Overview"}</span>
              </div>
            </Link>
          );
        })}
      </div>

      {/* Quick links */}
      <section className="mt-14">
        <h2 className="text-sm font-semibold uppercase tracking-wider text-text-muted mb-4">
          Quick links
        </h2>
        <ul className="grid grid-cols-1 sm:grid-cols-2 gap-2">
          {DOC_SECTIONS.flatMap((s) => s.pages).map((p) => (
            <li key={p.slug}>
              <Link
                href={`/docs/${p.slug}`}
                className="group flex items-center justify-between p-3 -mx-3 rounded-lg hover:bg-surface-2/40 transition-colors"
              >
                <div className="min-w-0">
                  <div className="text-sm text-text group-hover:text-accent transition-colors truncate">
                    {p.title}
                  </div>
                  {p.summary && (
                    <div className="text-[12px] text-text-muted truncate">{p.summary}</div>
                  )}
                </div>
                <ArrowRight
                  size={14}
                  className="text-text-muted shrink-0 ml-3 opacity-0 group-hover:opacity-100 group-hover:translate-x-0.5 transition-all"
                />
              </Link>
            </li>
          ))}
        </ul>
      </section>
    </div>
  );
}
