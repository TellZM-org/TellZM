// Picker adapters for the workflow settings (spec 080 T046, R15).
//
// A config field whose kind names a workspace item (a project, a section, a
// member, a table row…) offers its choices through one adapter here. An adapter
// is a hook: it reads the React Query hook for that item and turns the rows into
// combobox options. Kinds that depend on another value (a section depends on its
// project) get that value as `scope`; while it is missing the adapter reports
// "needs-scope" and asks for nothing.
//
// Adapter contract (`PickerResult`):
//   options    the choices, in the order the source gives them
//   status     "needs-scope" (a parent value is missing), "loading", "error", "ready"
//   error      the failure when status is "error"
//   truncated  true when a paged list hit the read cap, so some rows are not offered
//   refetch    asks the source again
//
// `PICKER_KINDS` repeats the picker kinds of packages/shared-types/src/workflow/fields.ts.
// The package index does not export that file, so the list is kept here by hand;
// `Record<PickerKind, …>` below makes a missing adapter a compile error.

import { personName } from "../../../lib/person-name";
import type { ComboboxOption } from "../../ui/Combobox";
import { useProjects } from "../../../hooks/useProjects";
import { useSections } from "../../../hooks/useSections";
import { useProjectStatuses } from "../../../hooks/useProjectStatuses";
import { useWorkspaceMembers } from "../../../hooks/useWorkspace";
import { useSpaces, useSpace } from "../../../hooks/useSpaces";
import { useForms, useForm } from "../../../hooks/useForms";
import { useBaseTables, useBaseTable } from "../../../hooks/useBaseTables";
import { useWebhookEndpoints } from "../../../hooks/useWebhookEndpoints";
import {
  namedRows,
  useWorkflows,
  useTags,
  useProjectTemplates,
  usePagedPages,
  usePagedPageTemplates,
  usePagedRecords,
} from "../../../hooks/useWorkspaceLists";
import { useSubCalendars } from "../../../hooks/useSubCalendars";
import { useProcessTemplates } from "../../../hooks/useProcessTemplates";
import { useCustomFields } from "../../../hooks/useCustomFields";

export const PICKER_KINDS = [
  "project",
  "section",
  "status",
  "member",
  "members",
  "space",
  "spaceField",
  "form",
  "formField",
  "table",
  "tableField",
  "record",
  "inboundEndpoint",
  "outboundEndpoint",
  "workflow",
  "subCalendar",
  "processTemplate",
  "projectTemplate",
  "page",
  "pageTemplate",
  "tag",
  "customField",
] as const;

export type PickerKind = (typeof PICKER_KINDS)[number];

/** What a picker knows about its surroundings: the workspace, and the value its kind depends on (a project, a table, a space or a form). */
export type PickerScope = {
  workspaceId: string | undefined;
  scope: string | undefined;
};

export type PickerStatus = "needs-scope" | "loading" | "error" | "ready";

export type PickerResult = {
  options: ComboboxOption[];
  status: PickerStatus;
  error: unknown;
  truncated: boolean;
  refetch: () => void;
};

export type PickerAdapter = {
  useOptions: (deps: PickerScope) => PickerResult;
};

const noop = (): void => undefined;

/**
 * One query's state as a picker result. `ready` is false while a value the kind
 * depends on is missing; then nothing is asked and the status is "needs-scope".
 */
function fromQuery<T>(
  query: { data: T | undefined; error: unknown; refetch: () => unknown },
  ready: boolean,
  toOptions: (rows: T) => ComboboxOption[],
  truncatedOf: (rows: T) => boolean = () => false,
): PickerResult {
  if (!ready) return { options: [], status: "needs-scope", error: null, truncated: false, refetch: noop };
  const refetch = () => {
    void query.refetch();
  };
  if (query.error !== null && query.error !== undefined) {
    return { options: [], status: "error", error: query.error, truncated: false, refetch };
  }
  if (query.data === undefined) return { options: [], status: "loading", error: null, truncated: false, refetch };
  return {
    options: toOptions(query.data),
    status: "ready",
    error: null,
    truncated: truncatedOf(query.data),
    refetch,
  };
}

/** A form's fields, read from its `fields` list; a row without a key and label is left out. */
function formFieldOptions(detail: unknown): ComboboxOption[] {
  if (typeof detail !== "object" || detail === null || !("fields" in detail) || !Array.isArray(detail.fields)) return [];
  return detail.fields.flatMap((field: unknown) => {
    if (typeof field !== "object" || field === null || !("key" in field) || !("label" in field)) return [];
    if (typeof field.key !== "string" || typeof field.label !== "string") return [];
    return [{ value: field.key, label: field.label }];
  });
}

/** A record's label is its primary field's text. Without that text (the table is still loading, or has no primary field) it is "Record " and the start of the id. */
function recordLabel(record: { id: string; values: Record<string, unknown> }, primaryFieldId: string | null): string {
  const value = primaryFieldId === null ? undefined : record.values[primaryFieldId];
  return typeof value === "string" && value !== "" ? value : `Record ${record.id.slice(0, 8)}`;
}

/** A soft-deleted row keeps its `deletedAt`; the list response does not filter it out. */
function isDeleted(row: object): boolean {
  return "deletedAt" in row && row.deletedAt != null;
}

const project: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useProjects(workspaceId), workspaceId !== undefined, (rows) =>
      rows.map((p) => ({ value: p.id, label: p.name })),
    ),
};

const section: PickerAdapter = {
  useOptions: ({ scope }) =>
    fromQuery(useSections(scope), scope !== undefined, (rows) =>
      rows.filter((s) => !isDeleted(s)).map((s) => ({ value: s.id, label: s.name })),
    ),
};

const status: PickerAdapter = {
  useOptions: ({ scope }) =>
    fromQuery(useProjectStatuses(scope), scope !== undefined, (rows) =>
      rows.map((s) => ({
        value: s.value,
        label: s.label,
        sub: `${s.taskCount} ${s.taskCount === 1 ? "task" : "tasks"}`,
      })),
    ),
};

const member: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useWorkspaceMembers(workspaceId), workspaceId !== undefined, (rows) =>
      // Only people who are in the workspace now: no deactivated, pending or expired invites.
      rows
        .filter((m) => m.status === "active")
        .map((m) => ({
          value: m.user.id,
          label: personName(m.user),
          sub: m.user.name ? m.user.email : undefined,
        })),
    ),
};

const space: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useSpaces(workspaceId), workspaceId !== undefined, (rows) =>
      rows.map((s) => ({ value: s.id, label: s.name })),
    ),
};

const spaceField: PickerAdapter = {
  useOptions: ({ scope }) =>
    fromQuery(useSpace(scope), scope !== undefined, (detail) =>
      detail.fields.map((f) => ({ value: f.id, label: f.name })),
    ),
};

const form: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useForms(workspaceId), workspaceId !== undefined, (rows) =>
      namedRows(rows).map((f) => ({ value: f.id, label: f.name })),
    ),
};

const formField: PickerAdapter = {
  useOptions: ({ scope }) => fromQuery(useForm(scope), scope !== undefined, (detail) => formFieldOptions(detail)),
};

const table: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useBaseTables(workspaceId), workspaceId !== undefined, (rows) =>
      rows.map((t) => ({ value: t.id, label: t.name })),
    ),
};

const tableField: PickerAdapter = {
  useOptions: ({ scope }) =>
    fromQuery(useBaseTable(scope), scope !== undefined, (detail) =>
      detail.fields.map((f) => ({ value: f.id, label: f.name })),
    ),
};

const record: PickerAdapter = {
  useOptions: ({ scope }) => {
    // The table names the primary field; until it loads, labels fall back to the id.
    const tableDetail = useBaseTable(scope);
    const primaryFieldId = tableDetail.data?.primaryFieldId ?? null;
    const records = usePagedRecords(scope);
    return fromQuery(
      records,
      scope !== undefined,
      (page) => page.items.map((r) => ({ value: r.id, label: recordLabel(r, primaryFieldId) })),
      (page) => page.truncated,
    );
  },
};

const inboundEndpoint: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useWebhookEndpoints(workspaceId, "in"), workspaceId !== undefined, (rows) =>
      rows.map((e) => ({ value: e.id, label: e.name })),
    ),
};

const outboundEndpoint: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useWebhookEndpoints(workspaceId, "out"), workspaceId !== undefined, (rows) =>
      rows.map((e) => ({ value: e.id, label: e.name })),
    ),
};

const workflow: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useWorkflows(workspaceId), workspaceId !== undefined, (rows) =>
      rows.map((w) => ({ value: w.id, label: w.name })),
    ),
};

const subCalendar: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useSubCalendars(workspaceId ?? ""), workspaceId !== undefined, (rows) =>
      rows.map((c) => ({ value: c.id, label: c.name })),
    ),
};

const processTemplate: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useProcessTemplates(workspaceId), workspaceId !== undefined, (rows) =>
      rows.map((t) => ({ value: t.id, label: t.project.name })),
    ),
};

const projectTemplate: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useProjectTemplates(workspaceId), workspaceId !== undefined, (rows) =>
      rows.map((t) => ({ value: t.id, label: t.name })),
    ),
};

const page: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(
      usePagedPages(workspaceId),
      workspaceId !== undefined,
      (result) => result.items.map((p) => ({ value: p.id, label: p.title || "Untitled page" })),
      (result) => result.truncated,
    ),
};

const pageTemplate: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(
      usePagedPageTemplates(workspaceId),
      workspaceId !== undefined,
      (result) => result.items.map((t) => ({ value: t.id, label: t.name })),
      (result) => result.truncated,
    ),
};

const tag: PickerAdapter = {
  useOptions: ({ workspaceId }) =>
    fromQuery(useTags(workspaceId), workspaceId !== undefined, (rows) =>
      rows.map((t) => ({ value: t.id, label: t.name })),
    ),
};

const customField: PickerAdapter = {
  useOptions: ({ scope }) =>
    fromQuery(useCustomFields(scope), scope !== undefined, (rows) =>
      rows.map((f) => ({ value: f.id, label: f.name })),
    ),
};

/** One adapter per picker kind. The record type makes a kind without an adapter a compile error. */
export const PICKER_ADAPTERS: Record<PickerKind, PickerAdapter> = {
  project,
  section,
  status,
  member,
  members: member,
  space,
  spaceField,
  form,
  formField,
  table,
  tableField,
  record,
  inboundEndpoint,
  outboundEndpoint,
  workflow,
  subCalendar,
  processTemplate,
  projectTemplate,
  page,
  pageTemplate,
  tag,
  customField,
};
