"use client";

import { use } from "react";
import { Loader2, AlertTriangle } from "lucide-react";
import { useFormProcessInstance } from "../../../../../../src/hooks/useFormProcess";
import { InstanceStatusPage } from "../../../../../../src/components/form-process/InstanceStatusPage";
import { InstanceTabBar } from "../../../../../../src/components/form-process/instance/InstanceTabBar";

export default function ProcessInstancePage(props: { params: Promise<{ workspaceSlug: string; instanceId: string }> }) {
  const params = use(props.params);
  const { data: instance, isLoading, error } = useFormProcessInstance(params.instanceId);

  if (isLoading) {
    return (
      <div className="flex items-center justify-center h-full">
        <Loader2 size={24} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (error || !instance) {
    return (
      <div className="flex flex-col items-center justify-center h-full gap-2">
        <AlertTriangle size={24} className="text-danger" />
        <p className="text-sm text-text-muted">Process instance not found</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <InstanceTabBar
        workspaceSlug={params!.workspaceSlug}
        instanceId={params!.instanceId}
        active="status"
      />

      <div className="flex-1 overflow-auto">
        <InstanceStatusPage instance={instance as any} />
      </div>
    </div>
  );
}
