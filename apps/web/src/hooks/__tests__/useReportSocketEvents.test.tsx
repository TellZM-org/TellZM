import { expect, it, vi } from "vitest";
import { renderHook } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { qk } from "../../lib/queryKeys";
import { useReportSocketEvents } from "../useReportSocketEvents";

const { handlers } = vi.hoisted(() => ({ handlers: new Map<string, (data: Record<string, unknown>) => void>() }));
vi.mock("../../lib/socket", () => ({
  useSocketEvent: (event: string, handler: (data: Record<string, unknown>) => void) => { handlers.set(event, handler); },
}));

it("reads the history of the named report again, and of no other", () => {
  const client = new QueryClient();
  for (const key of [qk.reportSchedule("r1"), qk.reportDays("r1"), qk.reportDay("r1", "2026-05-04"), qk.reportSchedule("r2"), ["reportData", "r1"]]) client.setQueryData(key, {});
  renderHook(() => useReportSocketEvents(), { wrapper: ({ children }) => <QueryClientProvider client={client}>{children}</QueryClientProvider> });
  handlers.get("report:updated")?.({});
  handlers.get("report:updated")?.({ reportId: "r1" });
  const stale = client.getQueryCache().getAll().filter((q) => q.state.isInvalidated).map((q) => q.queryKey);
  expect(stale).toEqual([qk.reportSchedule("r1"), qk.reportDays("r1"), qk.reportDay("r1", "2026-05-04")]);
});
