/**
 * An entry that stays in a list although the person cannot open what it is about (spec 086, `hideClosed`): the server
 * sends `closed: true` in place of names, ids and addresses.
 */
export type ClosedEntry = { closed: true };

export function isClosedEntry(value: unknown): value is ClosedEntry {
  return typeof value === "object" && value !== null && (value as { closed?: unknown }).closed === true;
}

export const CLOSED_NOTIFICATION = "About a project you cannot open";

/** "a task in a project you cannot open"; for a project itself "a project you cannot open". */
export function closedEntryText(type: string | undefined): string {
  const kind = type?.toLowerCase();
  if (kind === "project") return "a project you cannot open";
  return kind === "task" || kind === "section" || kind === "page"
    ? `a ${kind} in a project you cannot open`
    : "an entry in a project you cannot open";
}
