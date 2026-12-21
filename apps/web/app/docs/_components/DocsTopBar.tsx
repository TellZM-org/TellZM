import Link from "next/link";
import { Github, Package, ExternalLink } from "lucide-react";
import { TellzmLogo } from "./TellzmLogo";

export function DocsTopBar() {
  return (
    <header className="sticky top-0 z-30 h-14 border-b border-border bg-bg/80 backdrop-blur-md">
      <div className="max-w-7xl mx-auto h-full flex items-center justify-between px-6">
        <div className="flex items-center gap-2">
          <Link
            href="/"
            className="flex items-center gap-2 text-text hover:opacity-80 transition-opacity"
            aria-label="TellZM home"
          >
            <TellzmLogo className="h-5 w-auto" />
          </Link>
          <span className="text-text-muted">/</span>
          <Link
            href="/docs"
            className="font-medium text-sm text-text hover:text-accent transition-colors"
          >
            Docs
          </Link>
        </div>

        <nav className="flex items-center gap-1">
          <Link
            href="https://www.npmjs.com/package/n8n-nodes-tellzm"
            target="_blank"
            rel="noopener"
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-md text-sm text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
          >
            <Package size={14} />
            <span className="hidden sm:inline">npm</span>
            <ExternalLink size={11} className="opacity-50" />
          </Link>
          <Link
            href="/"
            className="ml-2 px-3 py-1.5 rounded-md text-sm font-medium bg-accent text-white hover:bg-accent-hover transition-colors"
          >
            Open app
          </Link>
        </nav>
      </div>
    </header>
  );
}
