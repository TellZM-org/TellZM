"use client";

import Link from "next/link";
import { Radio, LayoutDashboard, LayoutGrid, Layers } from "lucide-react";

type TabKey = "radar" | "dashboard" | "grid" | "all-work";

const TABS: Array<{ key: TabKey; label: string; icon: typeof Radio; href: (slug: string) => string }> = [
  { key: "radar", label: "Radar", icon: Radio, href: (s) => `/${s}/radar` },
  { key: "dashboard", label: "Dashboard", icon: LayoutDashboard, href: (s) => `/${s}` },
  { key: "grid", label: "Grid", icon: LayoutGrid, href: (s) => `/${s}/grid` },
  { key: "all-work", label: "All Projects", icon: Layers, href: (s) => `/${s}/all` },
];

type Props = {
  workspaceSlug: string;
  activeTab: TabKey;
};

export function WorkspaceTabBar({ workspaceSlug, activeTab }: Props) {
  return (
    <div className="flex items-center gap-1 px-6 pt-4 border-b border-border">
      {TABS.map((tab) => {
        const isActive = activeTab === tab.key;
        const Icon = tab.icon;
        return isActive ? (
          <span
            key={tab.key}
            className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-text border-b-2 border-accent -mb-px"
          >
            <Icon size={14} />
            {tab.label}
          </span>
        ) : (
          <Link
            key={tab.key}
            href={tab.href(workspaceSlug)}
            className="flex items-center gap-1.5 px-4 py-2 text-sm font-medium text-text-muted hover:text-text border-b-2 border-transparent -mb-px transition-colors no-underline"
          >
            <Icon size={14} />
            {tab.label}
          </Link>
        );
      })}
    </div>
  );
}
