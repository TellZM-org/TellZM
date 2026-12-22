"use client";

import { use } from "react";
import { Loader2 } from "lucide-react";
import { useWorkspaces } from "../../../../../../src/hooks/useWorkspace";
import { useApps } from "../../../../../../src/hooks/useApps";
import { AppShell } from "../../../../../../src/components/apps/AppShell";
import { AppInstancePage } from "../../../../../../src/components/apps/AppInstancePage";

export default function AppInstanceRoute(props: { params: Promise<{ workspaceSlug: string; appSlug: string; instanceId: string }> }) {
  const params = use(props.params);
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const { data: apps } = useApps(workspace?.id ?? "");
  const app = apps?.find((a) => a.slug === params.appSlug);

  if (!workspace || !apps) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={20} className="animate-spin text-[var(--color-text-muted)]" />
      </div>
    );
  }
  if (!app) {
    return <div className="flex items-center justify-center h-full text-sm text-[var(--color-text-muted)]">App not found.</div>;
  }

  return (
    <AppShell workspaceSlug={params.workspaceSlug} app={app} subtitle="Instance">
      <AppInstancePage workspaceSlug={params.workspaceSlug} app={app} instanceId={params.instanceId} />
    </AppShell>
  );
}
