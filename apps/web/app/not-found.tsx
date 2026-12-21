import Link from "next/link";
import { notFoundFooterLinks, notFoundNavLinks } from "@edition/site";

export default function NotFound() {
  return (
    <main className="min-h-screen bg-bg text-text flex flex-col">
      <header className="border-b border-border bg-bg/80 backdrop-blur-sm">
        <div className="max-w-[960px] mx-auto px-6 h-14 flex items-center justify-between font-mono text-[11px] uppercase tracking-[0.2em] text-text-muted">
          <div className="flex items-center gap-3">
            <Link
              href="/"
              className="h-1.5 w-1.5 rounded-full bg-accent hover:bg-accent-hover transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
              aria-label="TellZM home"
            />
            <Link
              href="/"
              className="hover:text-text transition-colors no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded"
            >
              tellzm
            </Link>
            <span className="text-border">/</span>
            <span className="text-text">404</span>
          </div>
          <nav aria-label="Primary" className="flex items-center gap-5 text-[11px]">
            <Link
              href="/docs"
              className="hover:text-text transition-colors no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded"
            >
              Docs
            </Link>
            {notFoundNavLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="hover:text-text transition-colors no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded"
              >
                {link.label}
              </Link>
            ))}
          </nav>
        </div>
      </header>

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
              className="inline-flex items-center justify-center px-5 py-2.5 rounded-lg bg-accent hover:bg-accent-hover text-text text-sm font-medium no-underline transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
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

      <footer className="border-t border-border">
        <div className="max-w-[960px] mx-auto px-6 py-6 flex flex-wrap items-center justify-between gap-4 font-mono text-[11px] text-text-muted">
          <span>tellzm</span>
          <div className="flex items-center gap-6">
            {notFoundFooterLinks.map((link) => (
              <Link
                key={link.href}
                href={link.href}
                className="hover:text-text transition-colors no-underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent rounded"
              >
                {link.label}
              </Link>
            ))}
          </div>
        </div>
      </footer>
    </main>
  );
}
