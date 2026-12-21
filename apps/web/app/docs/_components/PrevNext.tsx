import Link from "next/link";
import { ArrowLeft, ArrowRight } from "lucide-react";

type Sibling = { slug: string; title: string; sectionTitle?: string } | null;

export function PrevNext({ prev, next }: { prev: Sibling; next: Sibling }) {
  if (!prev && !next) return null;
  return (
    <nav
      aria-label="Page navigation"
      className="mt-16 pt-8 border-t border-border grid grid-cols-1 sm:grid-cols-2 gap-3"
    >
      {prev ? (
        <Link
          href={`/docs/${prev.slug}`}
          className="group flex flex-col p-4 rounded-lg border border-border hover:border-accent/50 hover:bg-surface-2/40 transition-colors"
        >
          <span className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-text-muted">
            <ArrowLeft size={11} />
            Previous
          </span>
          <span className="mt-1.5 font-medium text-text group-hover:text-accent transition-colors">
            {prev.title}
          </span>
          {prev.sectionTitle && (
            <span className="text-[11px] text-text-muted mt-0.5">{prev.sectionTitle}</span>
          )}
        </Link>
      ) : (
        <div />
      )}

      {next ? (
        <Link
          href={`/docs/${next.slug}`}
          className="group flex flex-col p-4 rounded-lg border border-border hover:border-accent/50 hover:bg-surface-2/40 transition-colors sm:text-right"
        >
          <span className="flex items-center gap-1.5 text-[11px] uppercase tracking-wider text-text-muted sm:justify-end">
            Next
            <ArrowRight size={11} />
          </span>
          <span className="mt-1.5 font-medium text-text group-hover:text-accent transition-colors">
            {next.title}
          </span>
          {next.sectionTitle && (
            <span className="text-[11px] text-text-muted mt-0.5">{next.sectionTitle}</span>
          )}
        </Link>
      ) : (
        <div />
      )}
    </nav>
  );
}
