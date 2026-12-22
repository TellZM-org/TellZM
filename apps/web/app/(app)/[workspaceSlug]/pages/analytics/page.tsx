"use client";

import { use } from "react";
import { Loader2, Eye, AlertTriangle, MessageSquare, BarChart3 } from "lucide-react";
import { useWorkspaceBySlug } from "../../../../../src/hooks/useWorkspace";
import { useWorkspacePageStats } from "../../../../../src/hooks/usePageAnalytics";

type PageStat = {
  id: string;
  title: string;
  value: number;
};

type WorkspacePageStats = {
  mostViewed: PageStat[];
  stalest: PageStat[];
  mostCommented: PageStat[];
};

function StatCard({
  title,
  icon: Icon,
  items,
  valueLabel,
  valueColor,
}: {
  title: string;
  icon: typeof Eye;
  items: PageStat[];
  valueLabel: string;
  valueColor: string;
}) {
  return (
    <div className="border border-border rounded-xl p-5">
      <div className="flex items-center gap-2 mb-4">
        <Icon size={16} className="text-accent" />
        <h2 className="text-sm font-semibold text-text">{title}</h2>
      </div>
      {items.length === 0 ? (
        <p className="text-sm text-text-muted py-4 text-center">No data yet</p>
      ) : (
        <div className="space-y-2">
          {items.map((item, idx) => (
            <div
              key={item.id}
              className="flex items-center gap-3 py-1.5 px-2 rounded-lg hover:bg-surface-2 transition-colors"
            >
              <span className="text-xs text-text-muted w-5 text-right">{idx + 1}.</span>
              <span className="text-sm text-text flex-1 truncate">{item.title || "Untitled"}</span>
              <span className={`text-xs font-medium ${valueColor}`}>
                {item.value} {valueLabel}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export default function PageAnalyticsPage(props: { params: Promise<{ workspaceSlug: string }> }) {
  const params = use(props.params);
  const { data: workspace } = useWorkspaceBySlug(params.workspaceSlug);
  const { data: stats, isLoading } = useWorkspacePageStats(workspace?.id) as {
    data: WorkspacePageStats | undefined;
    isLoading: boolean;
  };

  return (
    <div className="flex flex-col h-full">
      <div className="flex items-center justify-between px-6 py-4 border-b border-border">
        <div className="flex items-center gap-3">
          <BarChart3 size={20} className="text-accent" />
          <h1 className="text-lg font-semibold text-text">Page Analytics</h1>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-6">
        {isLoading ? (
          <div className="flex items-center justify-center py-20">
            <Loader2 size={24} className="animate-spin text-text-muted" />
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            <StatCard
              title="Most Viewed"
              icon={Eye}
              items={stats?.mostViewed ?? []}
              valueLabel="views"
              valueColor="text-info"
            />
            <StatCard
              title="Stalest Pages"
              icon={AlertTriangle}
              items={stats?.stalest ?? []}
              valueLabel="days"
              valueColor="text-warning"
            />
            <StatCard
              title="Most Commented"
              icon={MessageSquare}
              items={stats?.mostCommented ?? []}
              valueLabel="comments"
              valueColor="text-accent"
            />
          </div>
        )}
      </div>
    </div>
  );
}
