"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { BarChart3, List } from "lucide-react";

const TABS = [
  { label: "Stats", href: "/admin/mcp/stats", icon: BarChart3 },
  { label: "Audit log", href: "/admin/mcp/audit", icon: List },
];

export default function McpLayout({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();

  return (
    <div className="flex flex-col h-full">
      <div className="border-b border-border bg-surface">
        <nav className="flex items-center gap-1 px-8 pt-4">
          {TABS.map((tab) => {
            const isActive = pathname.startsWith(tab.href);
            return (
              <Link
                key={tab.href}
                href={tab.href}
                className={`flex items-center gap-1.5 px-3 py-2 text-sm rounded-t-md border-b-2 no-underline transition-colors ${
                  isActive
                    ? "border-accent text-text font-medium"
                    : "border-transparent text-text-muted hover:text-text"
                }`}
              >
                <tab.icon size={14} />
                {tab.label}
              </Link>
            );
          })}
        </nav>
      </div>
      <div className="flex-1 overflow-auto">{children}</div>
    </div>
  );
}
