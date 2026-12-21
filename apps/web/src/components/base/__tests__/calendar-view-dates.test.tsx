import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BaseField, BaseView, ProjectedRecord } from "@axon/shared-types";
import { ViewRenderer } from "../ViewRenderer";

vi.mock("../../../hooks/useWorkspace", () => ({
  useMemberNames: () => ({}),
}));

afterEach(() => {
  vi.unstubAllEnvs();
  cleanup();
});

const sourceRef = { kind: "custom" as const, id: "t1" };

const dateField: BaseField = {
  id: "d1",
  tableId: "t1",
  name: "Due",
  type: "date",
  config: { type: "date" },
  position: 0,
  isPrimary: false,
  deletedAt: null,
};

const datetimeField: BaseField = {
  ...dateField,
  id: "d2",
  name: "Starts",
  type: "datetime",
  config: { type: "datetime" },
};

const titleField: BaseField = {
  ...dateField,
  id: "p",
  name: "Title",
  type: "text",
  config: { type: "text" },
  isPrimary: true,
};

function projected(id: string, values: Record<string, string>): ProjectedRecord {
  return {
    id,
    sourceRef,
    values,
    isReadOnly: false,
    createdAt: "",
    updatedAt: "",
  };
}

function calendarView(dateFieldId: string): BaseView {
  return {
    id: "v1",
    workspaceId: "ws1",
    source: sourceRef,
    name: "Cal",
    type: "calendar",
    privacy: "workspace",
    createdById: "u1",
    createdAt: "",
    updatedAt: "",
    deletedAt: null,
    config: {
      filter: { op: "and", children: [] },
      sort: [],
      groupBy: null,
      visibleFieldIds: [],
      typeConfig: { type: "calendar", dateFieldId },
    },
  };
}

function renderCalendar(view: BaseView, records: ProjectedRecord[], fields: BaseField[]) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <ViewRenderer view={view} fields={fields} records={records} />
    </QueryClientProvider>,
  );
}

describe("calendar view dates", () => {
  it("shows a plain date on its own day west of UTC", () => {
    vi.stubEnv("TZ", "America/New_York");
    renderCalendar(
      calendarView("d1"),
      [projected("r1", { d1: "2026-06-15", p: "A" })],
      [dateField, titleField],
    );
    expect(screen.getByText(/Jun 15, 2026/)).toBeInTheDocument();
    expect(screen.queryByText(/Jun 14, 2026/)).toBeNull();
  });

  it("buckets a datetime by the reader's local day", () => {
    vi.stubEnv("TZ", "America/New_York");
    renderCalendar(
      calendarView("d2"),
      [projected("r1", { d2: "2026-06-16T03:00:00.000Z", p: "B" })],
      [datetimeField, titleField],
    );
    expect(screen.getByText(/Jun 15, 2026/)).toBeInTheDocument();
  });
});
