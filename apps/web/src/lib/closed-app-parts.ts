import type { AppComponent, AppInstanceRecord, AppKeptPart, AppPart, AppPartKind } from "@axon/shared-types";

// Parts of an app that the person cannot open (specs 086 and 088): they stay in every list, without a name.

const NAMES: Record<AppPartKind, readonly [one: string, many: string]> = {
  PROJECT: ["project", "projects"],
  PAGE: ["page", "pages"],
  FORM: ["form", "forms"],
  PROCESS: ["process", "processes"],
  SUB_CALENDAR: ["calendar", "calendars"],
  WORKFLOW: ["workflow", "workflows"],
  FORM_SUBMISSION: ["form answer", "form answers"],
  PROCESS_INSTANCE: ["process run", "process runs"],
  CALENDAR_EVENT: ["calendar event", "calendar events"],
};

export function kindText(kind: AppPartKind, count = 1): string {
  return NAMES[kind][count === 1 ? 0 : 1];
}

export function componentText({ kind, label }: Pick<AppComponent, "kind" | "label">): string {
  return label ?? `A ${kindText(kind)} you cannot open`;
}

export function recordText(record: Pick<AppInstanceRecord, "name">): string {
  return record.name ?? "A record about something you cannot open";
}

/** The name of a part as the screen knows it; undefined for one it cannot name. */
export type NameOf = (part: AppPart) => string | null | undefined;

export function namesOfComponents(components: Pick<AppComponent, "kind" | "primitiveId" | "label">[]): NameOf {
  return (part) => components.find((component) => component.kind === part.kind && component.primitiveId === part.id)?.label;
}

/** One line for each part with a name, and one for all of a kind without: "form “Survey”", "2 pages you cannot open". */
export function partLines(parts: readonly (AppPart | AppKeptPart)[], nameOf: NameOf): string[] {
  const named: string[] = [];
  const unnamed = new Map<string, { kind: AppPartKind; closed: boolean; count: number }>();
  for (const part of parts) {
    const name = part.id === null ? null : nameOf(part);
    if (name) {
      named.push(`${kindText(part.kind)} “${name}”`);
      continue;
    }
    const closed = part.id === null;
    const key = `${part.kind} ${closed}`;
    const same = unnamed.get(key) ?? { kind: part.kind, closed, count: 0 };
    same.count += 1;
    unnamed.set(key, same);
  }
  return [...named, ...[...unnamed.values()].map(({ kind, closed, count }) => `${count} ${kindText(kind, count)}${closed ? " you cannot open" : ""}`)];
}

/** The parts that stay, together with their reason. */
export function keptGroups(kept: readonly AppKeptPart[], nameOf: NameOf): { reason: string; lines: string[] }[] {
  const byReason = new Map<string, AppKeptPart[]>();
  for (const part of kept) {
    const reason = part.message ?? "Stays, because you may not delete it.";
    byReason.set(reason, [...(byReason.get(reason) ?? []), part]);
  }
  return [...byReason].map(([reason, parts]) => ({ reason, lines: partLines(parts, nameOf) }));
}

/** What stayed although it should be deleted too, for the message afterwards; null when nothing did. */
export function keptText(kept: readonly AppKeptPart[], nameOf: NameOf): string | null {
  if (kept.length === 0) return null;
  return `Not deleted: ${keptGroups(kept, nameOf).map(({ reason, lines }) => `${lines.join(", ")} (${reason.replace(/\.$/, "")})`).join("; ")}.`;
}
