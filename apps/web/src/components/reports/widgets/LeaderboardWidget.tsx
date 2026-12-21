"use client";

type LeaderboardEntry = {
  rank: number;
  userId: string;
  name: string;
  value: number;
};

type LeaderboardWidgetProps = {
  entries: LeaderboardEntry[];
};

function medal(rank: number): string {
  if (rank === 1) return "\u{1F947}";
  if (rank === 2) return "\u{1F948}";
  if (rank === 3) return "\u{1F949}";
  return String(rank);
}

export function LeaderboardWidget({ entries }: LeaderboardWidgetProps) {
  if (entries.length === 0) {
    return (
      <div className="h-[200px] flex items-center justify-center text-xs text-text-muted">
        No data.
      </div>
    );
  }

  const maxValue = Math.max(...entries.map((e) => e.value), 1);

  return (
    <div className="border border-border rounded-lg bg-surface overflow-hidden">
      <table className="w-full text-sm">
        <thead>
          <tr className="border-b border-border text-text-muted text-[11px]">
            <th className="px-4 py-2 text-left font-medium w-12">Rank</th>
            <th className="px-4 py-2 text-left font-medium">Name</th>
            <th className="px-4 py-2 text-right font-medium w-24">Value</th>
          </tr>
        </thead>
        <tbody>
          {entries.map((entry) => {
            const barWidth = (entry.value / maxValue) * 100;
            return (
              <tr
                key={entry.userId}
                className="border-b border-border last:border-b-0 relative"
              >
                <td className="px-4 py-2 text-left text-text">
                  {medal(entry.rank)}
                </td>
                <td className="px-4 py-2 text-left text-text relative">
                  {/* Bar indicator */}
                  <div
                    className="absolute inset-y-0 left-0 rounded-r-sm"
                    style={{
                      width: `${barWidth}%`,
                      backgroundColor: "var(--color-accent)",
                      opacity: 0.08,
                    }}
                  />
                  <span className="relative">{entry.name}</span>
                </td>
                <td className="px-4 py-2 text-right font-mono text-text tabular-nums">
                  {entry.value.toLocaleString()}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
