"use client";

import { Combobox } from "../../../ui/Combobox";
import type { ComboboxOption } from "../../../ui/Combobox";
import { workflowV2 } from "@axon/shared-types";
import { FieldShell, INPUT_CLASS, ReadOnlyText, labelText } from "./shared";

// A schedule (spec 080, T049, R9). The five schedule keys are one group: they are
// the trigger's whole config, so the group renders once and patches only the keys
// a control changes. The time zone defaults to the browser's, and the first change
// stores it, so a schedule is never saved without one.

const FREQUENCIES: ComboboxOption[] = [
  { value: "daily", label: "Every day" },
  { value: "weekdays", label: "Weekdays (Monday to Friday)" },
  { value: "weekly", label: "Weekly on chosen days" },
  { value: "monthly", label: "Monthly on a day" },
];

const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/**
 * The time zones offered. `Intl.supportedValuesOf` is read through a narrow typed
 * view: the web tsconfig's lib does not declare it, and older browsers lack it.
 */
function supportedZones(): string[] | null {
  const list: unknown = Reflect.get(Intl, "supportedValuesOf");
  if (typeof list !== "function") return null;
  const zones: unknown = list.call(Intl, "timeZone");
  return Array.isArray(zones) && zones.every((zone) => typeof zone === "string") ? zones : null;
}

/** Used when the browser cannot list its zones. */
const FALLBACK_ZONES = [
  "UTC",
  "Europe/London",
  "Europe/Paris",
  "America/New_York",
  "America/Chicago",
  "America/Los_Angeles",
  "Asia/Dubai",
  "Asia/Kolkata",
  "Asia/Tokyo",
  "Australia/Sydney",
];

/** Every zone the browser knows, with UTC always offered first. */
const ZONES: readonly string[] = (() => {
  const known = supportedZones() ?? FALLBACK_ZONES;
  return ["UTC", ...known.filter((zone) => zone !== "UTC")];
})();

const ZONE_OPTIONS: ComboboxOption[] = ZONES.map((zone) => ({ value: zone, label: zone }));

function browserZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

export type ScheduleFieldProps = {
  id: string;
  /** The first schedule field, which names the group when it is read only. */
  field: workflowV2.FieldDescriptor;
  /** Every schedule field of the trigger: the keys of the group. */
  fields: readonly workflowV2.FieldDescriptor[];
  /** The whole config. */
  value: Record<string, unknown>;
  problem: (key: string) => string | undefined;
  readOnly: boolean;
  onPatch: (patch: Record<string, unknown>) => void;
};

export function ScheduleField({ id, field, fields, value, problem, readOnly, onPatch }: ScheduleFieldProps) {
  const at = (key: string): workflowV2.FieldDescriptor | undefined => fields.find((item) => item.key === key);
  const frequency = typeof value.frequency === "string" ? value.frequency : undefined;
  const time = typeof value.time === "string" ? value.time : "";
  const zone = typeof value.timeZone === "string" ? value.timeZone : browserZone();
  const days = Array.isArray(value.days) ? value.days.filter((day): day is number => typeof day === "number") : [];
  const dayOfMonth = typeof value.dayOfMonth === "number" ? value.dayOfMonth : undefined;

  const change = (patch: Record<string, unknown>) => {
    const storesZone = value.timeZone === undefined && !("timeZone" in patch);
    onPatch(storesZone ? { ...patch, timeZone: browserZone() } : patch);
  };

  if (readOnly) {
    const label = FREQUENCIES.find((option) => option.value === frequency)?.label ?? "Not set";
    const timeText = time === "" ? "" : ` at ${time}`;
    const dayNames =
      frequency === "weekly" && days.length > 0 ? ` on ${days.map((day) => WEEKDAYS[day] ?? "").join(", ")}` : "";
    return <ReadOnlyText field={field} text={`${label}${dayNames}${timeText} (${zone})`} />;
  }

  const frequencyField = at("frequency");
  const timeField = at("time");
  const zoneField = at("timeZone");
  const daysField = at("days");
  const dayOfMonthField = at("dayOfMonth");

  return (
    <div className="flex flex-col gap-3" data-field="schedule">
      {frequencyField !== undefined && (
        <FieldShell id={`${id}-frequency`} field={frequencyField} problem={problem("frequency")} label="none">
          <Combobox
            label={labelText(frequencyField)}
            labelVisible
            value={frequency ?? null}
            options={FREQUENCIES}
            emptyText="No choices"
            placeholder="Choose…"
            onChange={(next: string | null) => {
              if (next !== null) change({ frequency: next });
            }}
          />
        </FieldShell>
      )}

      {timeField !== undefined && (
        <FieldShell id={`${id}-time`} field={timeField} problem={problem("time")}>
          <input
            id={`${id}-time`}
            type="time"
            value={time}
            aria-required
            aria-invalid={problem("time") !== undefined}
            onChange={(event) => change({ time: event.target.value === "" ? undefined : event.target.value })}
            className={INPUT_CLASS}
          />
        </FieldShell>
      )}

      {zoneField !== undefined && (
        <FieldShell id={`${id}-zone`} field={zoneField} problem={problem("timeZone")} label="none">
          <Combobox
            label={labelText(zoneField)}
            labelVisible
            value={zone}
            options={ZONE_OPTIONS}
            emptyText="No time zones"
            placeholder="Choose a time zone"
            onChange={(next: string | null) => {
              if (next !== null) change({ timeZone: next });
            }}
          />
        </FieldShell>
      )}

      {frequency === "weekly" && daysField !== undefined && (
        <FieldShell id={`${id}-days`} field={daysField} problem={problem("days")} label="none">
          <Combobox
            label={labelText(daysField)}
            labelVisible
            multiple
            value={days.map(String)}
            options={WEEKDAYS.map((name, index) => ({ value: String(index), label: name }))}
            emptyText="No days"
            onChange={(next: string[]) => change({ days: next.map(Number).sort((a, b) => a - b) })}
          />
        </FieldShell>
      )}

      {frequency === "monthly" && dayOfMonthField !== undefined && (
        <FieldShell id={`${id}-day-of-month`} field={dayOfMonthField} problem={problem("dayOfMonth")}>
          <input
            id={`${id}-day-of-month`}
            type="number"
            min={1}
            max={31}
            value={dayOfMonth ?? ""}
            aria-required
            aria-invalid={problem("dayOfMonth") !== undefined}
            onChange={(event) =>
              change({ dayOfMonth: event.target.value === "" ? undefined : Number(event.target.value) })
            }
            className={INPUT_CLASS}
          />
        </FieldShell>
      )}
    </div>
  );
}
