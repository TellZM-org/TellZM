import { format, isValid } from "date-fns";

/** What a `datetime-local` box shows for a stored moment, in the person's own time zone. */
export function momentToInput(stored: unknown): string {
  const moment = typeof stored === "string" ? new Date(stored) : null;
  return moment && isValid(moment) ? format(moment, "yyyy-MM-dd'T'HH:mm") : "";
}

/** The moment a person means with the text of a `datetime-local` box. */
export function inputToMoment(text: string): string | null {
  const moment = new Date(text);
  return isValid(moment) ? moment.toISOString() : null;
}
