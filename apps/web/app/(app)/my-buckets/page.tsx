"use client";

import { useState, useEffect } from "react";
import { Tag, Settings2, X } from "lucide-react";
import { BucketGroupedView } from "../../../src/components/buckets/BucketGroupedView";
import { BucketManager } from "../../../src/components/buckets/BucketManager";
import { api } from "../../../src/lib/api-client";

type WorkspaceOption = {
  id: string;
  name: string;
  slug: string;
};

const ENTITY_TABS = [
  { key: "all", label: "All" },
  { key: "TASK", label: "Tasks" },
  { key: "PROJECT", label: "Projects" },
  { key: "ROUTINE", label: "Routines" },
] as const;

export default function MyBucketsPage() {
  const [workspaces, setWorkspaces] = useState<WorkspaceOption[]>([]);
  const [selectedWorkspaceId, setSelectedWorkspaceId] = useState<string>("");
  const [activeTab, setActiveTab] = useState<string>("all");
  const [showManager, setShowManager] = useState(false);

  // Fetch workspaces for the filter dropdown
  useEffect(() => {
    void (async () => {
      try {
        const data = await api.get<WorkspaceOption[]>("/workspaces");
        setWorkspaces(data);
      } catch {
        // ignore
      }
    })();
  }, []);

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <div className="px-6 py-4 border-b border-border">
        <div className="flex items-center justify-between mb-4">
          <div className="flex items-center gap-2">
            <Tag size={20} className="text-accent" />
            <h1 className="text-lg font-semibold text-text">My Buckets</h1>
          </div>
          <button
            onClick={() => setShowManager(!showManager)}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm font-medium text-text-muted hover:text-text border border-border rounded-md hover:bg-surface-2 transition-colors"
          >
            <Settings2 size={14} />
            Manage Buckets
          </button>
        </div>

        {/* Filter bar */}
        <div className="flex items-center gap-4">
          {/* Workspace dropdown */}
          <select
            value={selectedWorkspaceId}
            onChange={(e) => setSelectedWorkspaceId(e.target.value)}
            className="bg-surface border border-border rounded-md px-3 py-1.5 text-sm text-text outline-none focus:border-accent transition-colors"
          >
            <option value="">All workspaces</option>
            {workspaces.map((ws) => (
              <option key={ws.id} value={ws.id}>
                {ws.name}
              </option>
            ))}
          </select>

          {/* Entity type tabs */}
          <div className="flex items-center gap-1 bg-surface-2 rounded-md p-0.5">
            {ENTITY_TABS.map((tab) => (
              <button
                key={tab.key}
                onClick={() => setActiveTab(tab.key)}
                className={`px-3 py-1 text-sm rounded-md transition-colors ${
                  activeTab === tab.key
                    ? "bg-surface text-text font-medium shadow-sm"
                    : "text-text-muted hover:text-text"
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Content */}
      <div className="flex-1 overflow-y-auto">
        <div className="flex h-full">
          {/* Grouped view */}
          <div className="flex-1 p-6 overflow-y-auto">
            <BucketGroupedView
              workspaceId={selectedWorkspaceId || undefined}
              entityType={activeTab !== "all" ? activeTab : undefined}
            />
          </div>

          {/* Manager side panel */}
          {showManager && (
            <div className="w-[380px] border-l border-border bg-surface overflow-y-auto p-4">
              <div className="flex items-center justify-between mb-4">
                <span className="text-sm font-medium text-text">
                  Bucket Manager
                </span>
                <button
                  onClick={() => setShowManager(false)}
                  className="p-1 rounded-md text-text-muted hover:text-text hover:bg-surface-2 transition-colors"
                >
                  <X size={14} />
                </button>
              </div>
              <BucketManager />
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
