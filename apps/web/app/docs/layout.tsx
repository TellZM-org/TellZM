import type { Metadata } from "next";
import "highlight.js/styles/github-dark.css";
import { SiteFooter } from "../../src/components/site/SiteFooter";
import { SiteHeader } from "../../src/components/site/SiteHeader";
import { DocsSidebar } from "./_components/DocsSidebar";
import { MobileNav } from "./_components/MobileNav";

export const metadata: Metadata = {
  title: {
    default: "Docs",
    template: "%s — TellZM docs",
  },
  description:
    "Documentation for the TellZM platform — n8n nodes, MCP server, integrations, and reference.",
};

export default function DocsLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="min-h-screen bg-bg text-text antialiased">
      <SiteHeader />
      <div className="max-w-[1200px] mx-auto px-6">
        <div className="flex gap-10 pt-10 pb-20">
          {/* Sidebar (lg+) */}
          <aside className="hidden lg:block w-56 shrink-0">
            <DocsSidebar />
          </aside>

          {/* Content */}
          <main id="content" className="flex-1 min-w-0">
            <MobileNav />
            {children}
          </main>
        </div>
      </div>
      <SiteFooter />
    </div>
  );
}
