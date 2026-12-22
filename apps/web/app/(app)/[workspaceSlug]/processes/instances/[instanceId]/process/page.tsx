"use client";

import { use } from "react";
import { Loader2 } from "lucide-react";
import { useFormProcessInstance } from "../../../../../../../src/hooks/useFormProcess";
import { useMe } from "../../../../../../../src/hooks/useWorkspace";
import { InstanceProcessView } from "../../../../../../../src/components/form-process/instance/InstanceProcessView";
import { InstanceTabBar } from "../../../../../../../src/components/form-process/instance/InstanceTabBar";

export default function ProcessInstanceWholeProcessPage(props: { params: Promise<{ workspaceSlug: string; instanceId: string }> }) {
  const params = use(props.params);
  const { data: instance, isLoading, error } = useFormProcessInstance(params.instanceId);
  const { data: me } = useMe();

  return (
    <div className="bg-bg min-h-screen">
      <InstanceTabBar
        workspaceSlug={params.workspaceSlug}
        instanceId={params.instanceId}
        active="process"
      />
      {isLoading && (
        <div className="flex items-center justify-center p-12 text-text-muted">
          <Loader2 size={20} className="animate-spin" />
          <span className="ml-2 text-sm">Loading process…</span>
        </div>
      )}
      {error && (
        <div className="max-w-2xl mx-auto p-6 my-8 border border-danger/30 bg-danger/5 rounded">
          <h2 className="text-lg font-semibold mb-2 text-text">Failed to load instance</h2>
          <p className="text-sm text-text-muted">{(error as Error)?.message ?? "Unknown error"}</p>
        </div>
      )}
      {!!instance && !!me && (
        <InstanceProcessView
          instance={instance as any}
          currentUserId={(me as { id: string }).id}
        />
      )}
    </div>
  );
}
