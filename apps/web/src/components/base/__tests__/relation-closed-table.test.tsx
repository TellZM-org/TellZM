// @vitest-environment jsdom
/** A guest of a space opens an entry whose relation points to a data table: that table is closed to them. */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { BaseField } from "@axon/shared-types";

vi.mock("../../../lib/api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../lib/api-client")>();
  const get = async () => {
    throw new actual.ApiError("NOT_FOUND", "Not found", 404);
  };
  return { ...actual, api: { ...actual.api, get } };
});

import { RelationPicker } from "../RelationPicker";

afterEach(cleanup);

it("says so instead of showing ids and a search without results", async () => {
  const field = {
    id: "f1", tableId: "t1", name: "Customer", type: "relation",
    config: { type: "relation", targetTableId: "closed", cardinality: "single" },
  } as unknown as BaseField;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(<QueryClientProvider client={client}><RelationPicker field={field} value="record-123456" onCommit={vi.fn()} /></QueryClientProvider>);
  expect(await screen.findByText("Not available to you")).toBeInTheDocument();
  expect(screen.queryByRole("button")).toBeNull();
});
