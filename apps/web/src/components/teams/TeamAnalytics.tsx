"use client";

import { useState } from "react";
import { Loader2, ArrowUpDown } from "lucide-react";
import { useTeamAnalytics } from "../../hooks/useTeamDashboard";

type TeamAnalyticsProps = {
  teamId: string;
};

type SortKey = "tasksCompleted" | "tasksCreated" | "commentsCount";
type SortDir = "asc" | "desc";

const RANGES = ["7d", "30d", "90d", "12w"] as const;

export function TeamAnalytics({ teamId }: TeamAnalyticsProps) {
  const [range, setRange] = useState<string>("30d");
  const [sortKey, setSortKey] = useState<SortKey>("tasksCompleted");
  const [sortDir, setSortDir] = useState<SortDir>("desc");

  const { data, isLoading, error } = useTeamAnalytics(teamId, range);

  const handleSort = (key: SortKey) => {
    if (sortKey === key) {
      setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    } else {
      setSortKey(key);
      setSortDir("desc");
    }
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <Loader2 size={20} className="animate-spin text-text-muted" />
      </div>
    );
  }

  if (error || !data) {
    return (
      <div className="text-center py-12">
        <p className="text-sm text-text-muted">Failed to load analytics</p>
      </div>
    );
  }

  const maxWeeklyCount = Math.max(...data.weeklyCompleted.map((w) => w.count), 1);
  const sortedMembers = [...data.memberContributions].sort((a, b) => {
    const diff = a[sortKey] - b[sortKey];
    return sortDir === "desc" ? -diff : diff;
  });

  return (
    <div className="space-y-6">
      {/* Range selector */}
      <div className="flex items-center gap-2">
        <span className="text-xs text-text-muted">Range:</span>
        {RANGES.map((r) => (
          <button
            key={r}
            type="button"
            onClick={() => setRange(r)}
            className={`px-3 py-1 text-xs rounded-md transition-colors ${
              range === r
                ? "bg-accent text-white"
                : "bg-surface-2 text-text-muted hover:text-text hover:bg-surface-2/80"
            }`}
          >
            {r}
          </button>
        ))}
      </div>

      {/* Average completion time */}
      <div className="rounded-lg border border-border bg-surface p-4">
        <p className="text-xs text-text-muted mb-1">Avg. Completion Time</p>
        <span className="text-2xl font-semibold text-text">
          {data.averageCompletionDays != null
            ? `${data.averageCompletionDays.toFixed(1)} days`
            : "--"}
        </span>
      </div>

      {/* Weekly completed bar chart */}
      <div className="rounded-lg border border-border bg-surface p-4">
        <h3 className="text-sm font-medium text-text mb-4">Weekly Completed</h3>
        {data.weeklyCompleted.length === 0 ? (
          <p className="text-sm text-text-muted text-center py-4">No data</p>
        ) : (
          <div className="flex items-end gap-2" style={{ height: 160 }}>
            {data.weeklyCompleted.map((week) => {
              const barHeight = Math.max(
                Math.round((week.count / maxWeeklyCount) * 140),
                4
              );
              return (
                <div key={week.week} className="flex-1 flex flex-col items-center gap-1">
                  <span className="text-xs text-text-muted">{week.count}</span>
                  <div
                    className="w-full rounded-t bg-accent transition-all duration-300"
                    style={{ height: barHeight }}
                  />
                  <span className="text-[10px] text-text-muted truncate w-full text-center">
                    {week.week}
                  </span>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Member contributions table */}
      <div className="rounded-lg border border-border bg-surface overflow-hidden">
        <h3 className="text-sm font-medium text-text p-4 pb-2">Member Contributions</h3>
        {sortedMembers.length === 0 ? (
          <p className="text-sm text-text-muted text-center py-4">No data</p>
        ) : (
          <table className="w-full">
            <thead>
              <tr className="border-b border-border">
                <th className="text-left text-xs text-text-muted font-medium px-4 py-2">
                  Member
                </th>
                <SortableHeader
                  label="Completed"
                  sortKey="tasksCompleted"
                  currentKey={sortKey}
                  sortDir={sortDir}
                  onSort={handleSort}
                />
                <SortableHeader
                  label="Created"
                  sortKey="tasksCreated"
                  currentKey={sortKey}
                  sortDir={sortDir}
                  onSort={handleSort}
                />
                <SortableHeader
                  label="Comments"
                  sortKey="commentsCount"
                  currentKey={sortKey}
                  sortDir={sortDir}
                  onSort={handleSort}
                />
              </tr>
            </thead>
            <tbody>
              {sortedMembers.map((member) => (
                <tr key={member.userId} className="border-b border-border last:border-0 hover:bg-surface-2 transition-colors">
                  <td className="px-4 py-2.5">
                    <div className="flex items-center gap-2">
                      <MemberAvatar name={member.name} />
                      <span className="text-sm text-text truncate">
                        {member.name ?? "Unknown"}
                      </span>
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-sm text-text text-right">{member.tasksCompleted}</td>
                  <td className="px-4 py-2.5 text-sm text-text text-right">{member.tasksCreated}</td>
                  <td className="px-4 py-2.5 text-sm text-text text-right">{member.commentsCount}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

function SortableHeader({
  label,
  sortKey,
  currentKey,
  sortDir,
  onSort,
}: {
  label: string;
  sortKey: SortKey;
  currentKey: SortKey;
  sortDir: SortDir;
  onSort: (key: SortKey) => void;
}) {
  const isActive = currentKey === sortKey;
  return (
    <th className="text-right text-xs font-medium px-4 py-2">
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={`inline-flex items-center gap-1 ${
          isActive ? "text-accent" : "text-text-muted hover:text-text"
        } transition-colors`}
      >
        {label}
        <ArrowUpDown size={12} className={isActive && sortDir === "asc" ? "rotate-180" : ""} />
      </button>
    </th>
  );
}

function MemberAvatar({ name }: { name: string | null }) {
  const initial = name ? name.charAt(0).toUpperCase() : "?";
  const str = name ?? "unknown";
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = str.charCodeAt(i) + ((hash << 5) - hash);
  }
  const hue = Math.abs(hash) % 360;

  return (
    <div
      className="w-6 h-6 rounded-full flex items-center justify-center text-[10px] font-medium text-white flex-shrink-0"
      style={{ backgroundColor: `hsl(${hue}, 50%, 45%)` }}
    >
      {initial}
    </div>
  );
}
