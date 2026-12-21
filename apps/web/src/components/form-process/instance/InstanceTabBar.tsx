"use client";

/**
 * InstanceTabBar — top navigation between the three views of an instance:
 *   Process   — multi-stage process surface (like the trigger view)
 *   Status    — interactive status page (default before feature 054)
 *   Document  — A4 review document (frozen on terminal)
 */

import Link from "next/link";
import { Workflow, Activity, FileText } from "lucide-react";
import { useCompanySlug } from "../../../hooks/useCompanySlug";

type Props = {
  workspaceSlug: string;
  instanceId: string;
  active: "process" | "status" | "document";
};

export function InstanceTabBar({ workspaceSlug, instanceId, active }: Props) {
  const companySlug = useCompanySlug();
  const tabs = [
    { key: "process" as const, label: "Process", icon: Workflow, href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/instances/${instanceId}/process` },
    { key: "status" as const, label: "Status", icon: Activity, href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/instances/${instanceId}` },
    { key: "document" as const, label: "Document", icon: FileText, href: `${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/processes/instances/${instanceId}/review` },
  ];

  return (
    <div className="border-b border-border bg-surface">
      <div className="max-w-6xl mx-auto px-4 flex items-center gap-1">
        {tabs.map((t) => {
          const Icon = t.icon;
          const isActive = t.key === active;
          return (
            <Link
              key={t.key}
              href={t.href}
              className={`inline-flex items-center gap-1.5 px-3 py-2 text-xs border-b-2 transition-colors ${
                isActive
                  ? "border-accent text-text font-medium"
                  : "border-transparent text-text-muted hover:text-text"
              }`}
            >
              <Icon size={12} />
              {t.label}
            </Link>
          );
        })}
      </div>
    </div>
  );
}
