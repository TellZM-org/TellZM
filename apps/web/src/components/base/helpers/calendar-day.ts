import { format, isValid, parseISO } from "date-fns";
import type { BaseField } from "@axon/shared-types";
import { inputToMoment, momentToInput } from "./moment-input";

/** The day (YYYY-MM-DD) an entry stands under: a date as it is stored, a moment as the reader's clock has it. */
export function calendarDayKey(fieldType: "date" | "datetime", value: string): string {
  if (fieldType === "date") return value.slice(0, 10);
  const moment = parseISO(value);
  return isValid(moment) ? format(moment, "yyyy-MM-dd") : value.slice(0, 10);
}

/** "Thursday, Nov 5, 2026" for such a key. Read as a local day: as a UTC one it would be the day before in America. */
export function calendarDayHeading(day: string): string {
  return parseISO(day).toLocaleDateString(undefined, { weekday: "long", month: "short", day: "numeric", year: "numeric" });
}

/** Value to store when a record is dragged onto another day; keeps the time of a datetime field. */
export function calendarDragValue(
  field: Pick<BaseField, "type">,
  existing: string,
  targetDay: string,
): string {
  if (field.type === "date") return targetDay;
  const localInput = momentToInput(existing);
  const timePart = localInput.length > 10 ? localInput.slice(11) : "00:00";
  const merged = inputToMoment(`${targetDay}T${timePart}`);
  return merged ?? `${targetDay}T00:00:00.000Z`;
}
