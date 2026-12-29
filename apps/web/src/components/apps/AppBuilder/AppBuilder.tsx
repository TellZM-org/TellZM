"use client";

import { Loader2 } from "lucide-react";
import { useAppBuilder } from "../../../hooks/useAppBuilder";
import { AppShell } from "../AppShell";
import { ComponentPanel } from "./ComponentPanel";
import { WireEditor } from "./WireEditor";
import { AppSettingsPanel } from "./AppSettingsPanel";

export function AppBuilder({
  appId,
  workspaceSlug,
  workspaceId,
}: {
  appId: string;
  workspaceSlug: string;
  workspaceId: string;
}) {
  const { data, isLoading, error } = useAppBuilder(appId);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={20} className="animate-spin text-[var(--color-text-muted)]" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="flex items-center justify-center h-full text-[var(--color-danger)] text-sm">
        Failed to load app: {error instanceof Error ? error.message : "unknown error"}
      </div>
    );
  }

  return (
    <AppShell
      workspaceSlug={workspaceSlug}
      app={data.app}
      subtitle="Builder"
      toolbar={
        !data.canEdit && (
          <span className="text-xs px-2 py-0.5 rounded bg-[var(--color-warning)]/15 text-[var(--color-warning)]">
            Read-only — you don't have edit permission
          </span>
        )
      }
    >
      {/* 3-column layout: components | wires | settings */}
      <div className="grid grid-cols-[300px_1fr_320px] h-full">
        <div className="border-r border-[var(--color-border)] overflow-hidden">
          <ComponentPanel
            appId={appId}
            workspaceId={workspaceId}
            components={data.components}
            primaryActionComponentId={data.app.primaryActionComponentId}
            canEdit={data.canEdit}
          />
        </div>
        <div className="overflow-hidden">
          <WireEditor
            appId={appId}
            components={data.components}
            wires={data.wires}
            canEdit={data.canEdit}
          />
        </div>
        <div className="border-l border-[var(--color-border)] overflow-hidden">
          <AppSettingsPanel
            app={data.app}
            components={data.components}
            workspaceSlug={workspaceSlug}
            canEdit={data.canEdit}
          />
        </div>
      </div>
    </AppShell>
  );
}
