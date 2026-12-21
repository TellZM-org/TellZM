"use client";

import { useMemo } from "react";
import { RefreshCw } from "lucide-react";

type RecurFrequency =
  | "DAILY"
  | "WEEKLY"
  | "BIWEEKLY"
  | "MONTHLY"
  | "QUARTERLY"
  | "YEARLY";

type EndCondition = "never" | "on_date" | "after_occurrences";

type RecurringRuleValue = {
  frequency: RecurFrequency;
  interval: number;
  daysOfWeek: number[];
  dayOfMonth: number | null;
  startDate: string;
  endDate: string | null;
  maxOccurrences: number | null;
  timezone: string;
};

type RecurringRuleBuilderProps = {
  value: RecurringRuleValue;
  onChange: (value: RecurringRuleValue) => void;
};

const FREQUENCIES: { value: RecurFrequency; label: string }[] = [
  { value: "DAILY", label: "Daily" },
  { value: "WEEKLY", label: "Weekly" },
  { value: "BIWEEKLY", label: "Bi-weekly" },
  { value: "MONTHLY", label: "Monthly" },
  { value: "QUARTERLY", label: "Quarterly" },
  { value: "YEARLY", label: "Yearly" },
];

const DAY_LABELS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];

const COMMON_TIMEZONES = [
  "UTC",
  "America/New_York",
  "America/Chicago",
  "America/Denver",
  "America/Los_Angeles",
  "Europe/London",
  "Europe/Paris",
  "Europe/Berlin",
  "Asia/Tokyo",
  "Asia/Shanghai",
  "Asia/Kolkata",
  "Australia/Sydney",
  "Pacific/Auckland",
];

function frequencyUnit(freq: RecurFrequency): string {
  switch (freq) {
    case "DAILY":
      return "day";
    case "WEEKLY":
      return "week";
    case "BIWEEKLY":
      return "two weeks";
    case "MONTHLY":
      return "month";
    case "QUARTERLY":
      return "quarter";
    case "YEARLY":
      return "year";
  }
}

function pluralize(count: number, singular: string): string {
  if (singular === "two weeks") return count === 1 ? "two weeks" : `${count * 2} weeks`;
  return count === 1 ? singular : `${singular}s`;
}

export function RecurringRuleBuilder({ value, onChange }: RecurringRuleBuilderProps) {
  const endCondition: EndCondition = value.maxOccurrences
    ? "after_occurrences"
    : value.endDate
      ? "on_date"
      : "never";

  const update = (partial: Partial<RecurringRuleValue>) => {
    onChange({ ...value, ...partial });
  };

  const toggleDayOfWeek = (day: number) => {
    const current = value.daysOfWeek;
    const next = current.includes(day)
      ? current.filter((d) => d !== day)
      : [...current, day].sort((a, b) => a - b);
    update({ daysOfWeek: next });
  };

  const setEndCondition = (cond: EndCondition) => {
    switch (cond) {
      case "never":
        update({ endDate: null, maxOccurrences: null });
        break;
      case "on_date":
        update({ endDate: new Date().toISOString().slice(0, 10), maxOccurrences: null });
        break;
      case "after_occurrences":
        update({ endDate: null, maxOccurrences: 10 });
        break;
    }
  };

  const summary = useMemo(() => {
    const parts: string[] = [];
    const unit = frequencyUnit(value.frequency);

    if (value.interval === 1) {
      parts.push(`Every ${unit}`);
    } else {
      parts.push(`Every ${value.interval} ${pluralize(value.interval, unit)}`);
    }

    if (value.frequency === "WEEKLY" && value.daysOfWeek.length > 0) {
      const dayNames = value.daysOfWeek.map((d) => DAY_LABELS[d]).join(", ");
      parts.push(`on ${dayNames}`);
    }

    if (value.frequency === "MONTHLY" && value.dayOfMonth) {
      parts.push(`on day ${value.dayOfMonth}`);
    }

    if (value.maxOccurrences) {
      parts.push(`for ${value.maxOccurrences} occurrences`);
    } else if (value.endDate) {
      parts.push(`until ${value.endDate}`);
    }

    return parts.join(" ");
  }, [value]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-center gap-2">
        <RefreshCw className="h-4 w-4" style={{ color: "var(--color-accent)" }} />
        <span className="text-sm font-medium" style={{ color: "var(--color-text)" }}>
          Recurring Schedule
        </span>
      </div>

      {/* Frequency selector */}
      <div>
        <label className="block text-xs mb-2" style={{ color: "var(--color-text-muted)" }}>
          Frequency
        </label>
        <div className="flex flex-wrap gap-1">
          {FREQUENCIES.map((freq) => (
            <button
              key={freq.value}
              type="button"
              onClick={() => update({ frequency: freq.value })}
              className="px-3 py-1.5 rounded-md text-xs font-medium transition-colors"
              style={{
                backgroundColor:
                  value.frequency === freq.value
                    ? "var(--color-accent)"
                    : "var(--color-surface-2)",
                color:
                  value.frequency === freq.value
                    ? "#ffffff"
                    : "var(--color-text-muted)",
                border: `1px solid ${
                  value.frequency === freq.value
                    ? "var(--color-accent)"
                    : "var(--color-border)"
                }`,
              }}
            >
              {freq.label}
            </button>
          ))}
        </div>
      </div>

      {/* Interval */}
      <div>
        <label className="block text-xs mb-2" style={{ color: "var(--color-text-muted)" }}>
          Repeat every
        </label>
        <div className="flex items-center gap-2">
          <input
            type="number"
            min={1}
            max={99}
            value={value.interval}
            onChange={(e) => update({ interval: Math.max(1, Number(e.target.value)) })}
            className="w-16 px-2 py-1.5 rounded-md text-sm outline-none"
            style={{
              backgroundColor: "var(--color-surface-2)",
              color: "var(--color-text)",
              border: "1px solid var(--color-border)",
            }}
          />
          <span className="text-sm" style={{ color: "var(--color-text-muted)" }}>
            {pluralize(value.interval, frequencyUnit(value.frequency))}
          </span>
        </div>
      </div>

      {/* Weekly: Day chips */}
      {(value.frequency === "WEEKLY" || value.frequency === "BIWEEKLY") && (
        <div>
          <label className="block text-xs mb-2" style={{ color: "var(--color-text-muted)" }}>
            On days
          </label>
          <div className="flex gap-1">
            {DAY_LABELS.map((label, idx) => {
              const isSelected = value.daysOfWeek.includes(idx);
              return (
                <button
                  key={idx}
                  type="button"
                  onClick={() => toggleDayOfWeek(idx)}
                  className="w-9 h-9 rounded-full text-xs font-medium transition-colors"
                  style={{
                    backgroundColor: isSelected
                      ? "var(--color-accent)"
                      : "var(--color-surface-2)",
                    color: isSelected ? "#ffffff" : "var(--color-text-muted)",
                    border: `1px solid ${isSelected ? "var(--color-accent)" : "var(--color-border)"}`,
                  }}
                >
                  {label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Monthly: Day of month */}
      {value.frequency === "MONTHLY" && (
        <div>
          <label className="block text-xs mb-2" style={{ color: "var(--color-text-muted)" }}>
            On day of month
          </label>
          <input
            type="number"
            min={1}
            max={31}
            value={value.dayOfMonth ?? 1}
            onChange={(e) =>
              update({ dayOfMonth: Math.min(31, Math.max(1, Number(e.target.value))) })
            }
            className="w-16 px-2 py-1.5 rounded-md text-sm outline-none"
            style={{
              backgroundColor: "var(--color-surface-2)",
              color: "var(--color-text)",
              border: "1px solid var(--color-border)",
            }}
          />
        </div>
      )}

      {/* Start date */}
      <div>
        <label className="block text-xs mb-2" style={{ color: "var(--color-text-muted)" }}>
          Start date
        </label>
        <input
          type="date"
          value={value.startDate.slice(0, 10)}
          onChange={(e) => update({ startDate: e.target.value })}
          className="px-2 py-1.5 rounded-md text-sm outline-none"
          style={{
            backgroundColor: "var(--color-surface-2)",
            color: "var(--color-text)",
            border: "1px solid var(--color-border)",
          }}
        />
      </div>

      {/* End condition */}
      <div>
        <label className="block text-xs mb-2" style={{ color: "var(--color-text-muted)" }}>
          Ends
        </label>
        <div className="space-y-2">
          {(["never", "on_date", "after_occurrences"] as const).map((cond) => {
            const labels: Record<EndCondition, string> = {
              never: "Never",
              on_date: "On date",
              after_occurrences: "After N occurrences",
            };
            return (
              <label key={cond} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="radio"
                  name="end-condition"
                  checked={endCondition === cond}
                  onChange={() => setEndCondition(cond)}
                  className="accent-[var(--color-accent)]"
                />
                <span className="text-sm" style={{ color: "var(--color-text)" }}>
                  {labels[cond]}
                </span>
              </label>
            );
          })}

          {endCondition === "on_date" && (
            <input
              type="date"
              value={value.endDate?.slice(0, 10) ?? ""}
              onChange={(e) => update({ endDate: e.target.value })}
              className="ml-6 px-2 py-1.5 rounded-md text-sm outline-none"
              style={{
                backgroundColor: "var(--color-surface-2)",
                color: "var(--color-text)",
                border: "1px solid var(--color-border)",
              }}
            />
          )}

          {endCondition === "after_occurrences" && (
            <input
              type="number"
              min={1}
              value={value.maxOccurrences ?? 10}
              onChange={(e) => update({ maxOccurrences: Math.max(1, Number(e.target.value)) })}
              className="ml-6 w-20 px-2 py-1.5 rounded-md text-sm outline-none"
              style={{
                backgroundColor: "var(--color-surface-2)",
                color: "var(--color-text)",
                border: "1px solid var(--color-border)",
              }}
            />
          )}
        </div>
      </div>

      {/* Timezone */}
      <div>
        <label className="block text-xs mb-2" style={{ color: "var(--color-text-muted)" }}>
          Timezone
        </label>
        <select
          value={value.timezone}
          onChange={(e) => update({ timezone: e.target.value })}
          className="px-2 py-1.5 rounded-md text-sm outline-none w-full"
          style={{
            backgroundColor: "var(--color-surface-2)",
            color: "var(--color-text)",
            border: "1px solid var(--color-border)",
          }}
        >
          {COMMON_TIMEZONES.map((tz) => (
            <option key={tz} value={tz}>
              {tz.replace(/_/g, " ")}
            </option>
          ))}
        </select>
      </div>

      {/* Summary */}
      <div
        className="rounded-md px-3 py-2 text-sm"
        style={{
          backgroundColor: "var(--color-surface-2)",
          color: "var(--color-text-muted)",
          border: "1px solid var(--color-border)",
        }}
      >
        {summary}
      </div>
    </div>
  );
}
