import type { Metadata } from "next";
import "highlight.js/styles/github-dark.css";
import { DocsTopBar } from "./_components/DocsTopBar";
import { DocsSidebar } from "./_components/DocsSidebar";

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
      <DocsTopBar />
      <div className="max-w-7xl mx-auto px-6 lg:px-8">
        <div className="flex gap-10 pt-10 pb-20">
          {/* Sidebar (lg+) */}
          <aside className="hidden lg:block w-56 shrink-0">
            <DocsSidebar />
          </aside>

          {/* Content */}
          <main className="flex-1 min-w-0">{children}</main>
        </div>
      </div>
    </div>
  );
}
