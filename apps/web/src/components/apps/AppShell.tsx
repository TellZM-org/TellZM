"use client";

import Link from "next/link";
import { ArrowLeft, Settings } from "lucide-react";
import type { App } from "@axon/shared-types";
import { useCompanySlug } from "../../hooks/useCompanySlug";

/**
 * Chrome shared by every app page. Renders a breadcrumb header
 * "← Back to apps  /  <App name>  /  <subtitle>" plus optional toolbar slot.
 */
export function AppShell({
  workspaceSlug,
  app,
  subtitle,
  toolbar,
  children,
}: {
  workspaceSlug: string;
  app: Pick<App, "id" | "slug" | "name" | "color" | "icon">;
  subtitle?: string;
  toolbar?: React.ReactNode;
  children: React.ReactNode;
}) {
  const companySlug = useCompanySlug();
  return (
    <div className="flex flex-col h-full bg-[var(--color-bg)] text-[var(--color-text)]">
      <header className="flex items-center gap-3 px-4 py-3 border-b border-[var(--color-border)]">
        <Link
          href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/apps`}
          className="flex items-center gap-1 text-sm text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
        >
          <ArrowLeft size={14} />
          Apps
        </Link>
        <span className="text-[var(--color-text-muted)]">/</span>
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="inline-block w-3 h-3 rounded shrink-0"
            style={{ backgroundColor: app.color }}
          />
          <Link
            href={`${companySlug ? `/${companySlug}` : ""}/${workspaceSlug}/apps/${app.slug}`}
            className="font-medium truncate hover:underline"
          >
            {app.name}
          </Link>
        </div>
        {subtitle && (
          <>
            <span className="text-[var(--color-text-muted)]">/</span>
            <span className="text-sm text-[var(--color-text-muted)] truncate">{subtitle}</span>
          </>
        )}
        <div className="ml-auto flex items-center gap-2">{toolbar}</div>
      </header>
      <div className="flex-1 min-h-0 overflow-hidden">{children}</div>
    </div>
  );
}
