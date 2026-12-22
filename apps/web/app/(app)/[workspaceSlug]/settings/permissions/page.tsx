"use client";

import { useState, use } from "react";
import { useWorkspaces } from "../../../../../src/hooks/useWorkspace";
import PermissionMatrix from "../../../../../src/components/permissions/PermissionMatrix";
import PermissionAuditLog from "../../../../../src/components/permissions/PermissionAuditLog";
import { Shield, FileText } from "lucide-react";

type Tab = "matrix" | "audit";

export default function PermissionsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const { data: workspaces } = useWorkspaces();
  const workspace = workspaces?.find((w) => w.slug === params.workspaceSlug);
  const workspaceId = workspace?.id ?? "";
  const [activeTab, setActiveTab] = useState<Tab>("matrix");

  if (!workspace) {
    return null;
  }

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-2">
          <Shield size={20} className="text-accent" />
          <h1 className="text-lg font-semibold text-text">Permissions</h1>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-1 px-6 pt-4">
        <button
          onClick={() => setActiveTab("matrix")}
          className={`flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
            activeTab === "matrix"
              ? "bg-accent/10 text-accent"
              : "text-text-muted hover:text-text hover:bg-surface-2"
          }`}
        >
          <Shield size={14} />
          Matrix
        </button>
        <button
          onClick={() => setActiveTab("audit")}
          className={`flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium rounded-md transition-colors ${
            activeTab === "audit"
              ? "bg-accent/10 text-accent"
              : "text-text-muted hover:text-text hover:bg-surface-2"
          }`}
        >
          <FileText size={14} />
          Audit Log
        </button>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto p-6">
        {activeTab === "matrix" ? (
          <PermissionMatrix workspaceId={workspaceId} />
        ) : (
          <PermissionAuditLog workspaceId={workspaceId} />
        )}
      </div>
    </div>
  );
}
