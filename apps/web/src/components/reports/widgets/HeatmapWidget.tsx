"use client";

type HeatmapCell = {
  day: number;
  hour: number;
  value: number;
};

type HeatmapWidgetProps = {
  cells: HeatmapCell[];
  maxValue: number;
};

const DAY_LABELS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const HOUR_LABELS = [0, 4, 8, 12, 16, 20];

const DAY_NAMES = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

function formatHour(h: number): string {
  if (h === 0) return "12am";
  if (h < 12) return `${h}am`;
  if (h === 12) return "12pm";
  return `${h - 12}pm`;
}

export function HeatmapWidget({ cells, maxValue }: HeatmapWidgetProps) {
  const allZero = maxValue === 0 || cells.every((c) => c.value === 0);

  if (cells.length === 0 || allZero) {
    return (
      <div className="h-[260px] flex items-center justify-center text-xs text-text-muted">
        No data available.
      </div>
    );
  }

  // Build lookup: cellMap[hour][day] = value
  const cellMap = new Map<string, number>();
  for (const c of cells) {
    cellMap.set(`${c.hour}-${c.day}`, c.value);
  }

  return (
    <div className="h-full min-h-0 border border-border rounded-lg p-2 bg-surface overflow-hidden flex flex-col">
      <div
        className="grid gap-px flex-1 min-h-[200px] w-full"
        style={{
          gridTemplateColumns: "36px repeat(7, minmax(0, 1fr))",
          gridTemplateRows: "auto repeat(24, minmax(0, 1fr))",
        }}
      >
        {/* Top-left empty cell */}
        <div />
        {/* Day headers */}
        {DAY_LABELS.map((d) => (
          <div
            key={d}
            className="text-center text-[10px] text-text-muted font-medium pb-1"
          >
            {d}
          </div>
        ))}

        {/* Rows: hours 0-23 */}
        {Array.from({ length: 24 }, (_, hour) => (
          <div key={hour} className="contents">
            {/* Hour label */}
            <div className="h-0 min-h-full overflow-visible text-[10px] leading-none text-text-muted text-right pr-2 flex items-center justify-end">
              {HOUR_LABELS.includes(hour) ? formatHour(hour) : ""}
            </div>
            {/* Day cells */}
            {Array.from({ length: 7 }, (_, day) => {
              const value = cellMap.get(`${hour}-${day}`) ?? 0;
              const opacity = maxValue > 0 ? (value / maxValue) * 0.8 + 0.05 : 0.05;
              return (
                <div
                  key={day}
                  title={`${DAY_NAMES[day]} ${formatHour(hour)} \u2014 ${value}`}
                  className="rounded-sm cursor-default transition-opacity"
                  style={{
                    backgroundColor: `rgba(124, 111, 247, ${opacity})`,
                  }}
                />
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}
