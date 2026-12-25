import type { AppComponent, AppComponentKind, AppInstanceRecord, AppKeptPart } from "@axon/shared-types";

// Parts of an app about a project or page the person cannot open (spec 086): they stay in every list, without a name.

const CLOSED_TEXT: Partial<Record<AppComponentKind, string>> = {
  PROJECT: "A project you cannot open",
  PAGE: "A page you cannot open",
};

export function componentText(component: Pick<AppComponent, "kind" | "label">): string {
  return component.label ?? CLOSED_TEXT[component.kind] ?? "Something you cannot open";
}

export function recordText(record: Pick<AppInstanceRecord, "name">): string {
  return record.name ?? "A record about something you cannot open";
}

/** What stayed although it should be deleted with the app, for the message afterwards; null when nothing did. */
export function keptText(kept: AppKeptPart[], components: Pick<AppComponent, "primitiveId" | "label">[]): string | null {
  if (kept.length === 0) return null;
  const names = kept.flatMap((part) => {
    const label = part.id === null ? null : components.find((component) => component.primitiveId === part.id)?.label;
    return label ? [`“${label}”`] : [];
  });
  const unnamed = kept.length - names.length;
  if (unnamed > 0) names.push(unnamed === 1 ? "1 project or page you cannot open" : `${unnamed} projects or pages you cannot open`);
  return `Not deleted, because you may not delete ${kept.length === 1 ? "it" : "them"}: ${names.join(", ")}.`;
}
