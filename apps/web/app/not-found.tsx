import Link from "next/link";
import { SiteShell } from "../src/components/site/SiteShell";

export default function NotFound() {
  return (
    <SiteShell className="flex flex-col">
      <section className="flex-1 flex items-center justify-center px-6 py-20">
        <div className="max-w-lg w-full text-center">
          <p className="font-mono text-xs uppercase tracking-[0.25em] text-accent mb-4">
            404 · Not found
          </p>
          <h1 className="font-mono text-4xl md:text-5xl font-medium tracking-tight text-text mb-4">
            Page not found<span className="text-accent">.</span>
          </h1>
          <p className="text-base text-text-muted leading-relaxed mb-8">
            The address you opened does not exist, or the page may have been
            moved or removed.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-3">
            <Link
              href="/"
              className="inline-flex items-center justify-center px-5 py-2.5 rounded-lg bg-accent hover:bg-accent-hover text-white text-sm font-medium no-underline transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Back to home
            </Link>
            <Link
              href="/docs"
              className="inline-flex items-center justify-center px-5 py-2.5 rounded-lg border border-border bg-surface hover:bg-surface-2 text-text text-sm font-medium no-underline transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              Read docs
            </Link>
          </div>
        </div>
      </section>
    </SiteShell>
  );
}
