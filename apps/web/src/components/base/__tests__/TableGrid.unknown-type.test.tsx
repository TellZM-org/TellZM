// @vitest-environment jsdom
// A field whose type this screen does not know (older or imported data: the cloud demo wrote "single_select"
// until 2026-12-20) shows as text; it never takes the whole table down.
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BaseField, ProjectedRecord } from "@axon/shared-types";
import { TableGrid } from "../TableGrid";

afterEach(cleanup);

const field = (id: string, name: string, type: string, isPrimary = false): BaseField =>
  ({ id, tableId: "t1", name, type, config: {}, position: isPrimary ? 0 : 1, isPrimary, deletedAt: null }) as unknown as BaseField;

describe("TableGrid with a field type it does not know", () => {
  it("shows the table, the field's name and its value", () => {
    const records = [{ id: "r1", sourceRef: { kind: "base_record", id: "r1" }, values: { f1: "Ada", f2: "Qualified" }, isReadOnly: false }] as unknown as ProjectedRecord[];
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <TableGrid fields={[field("f1", "Name", "text", true), field("f2", "Stage", "single_select")]} records={records} />
      </QueryClientProvider>,
    );
    expect(screen.getByText("Stage")).toBeTruthy();
    expect(screen.getByDisplayValue("Ada")).toBeTruthy();
    expect(screen.getByText("Qualified")).toBeTruthy();
  });
});
