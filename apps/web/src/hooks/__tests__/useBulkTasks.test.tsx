// @vitest-environment jsdom
/** Spec 088, FR-020: many tasks go in parts the server takes, and the person hears how many were changed and why others were not. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { BulkTaskSchema, refusalText } from "@axon/shared-types";
import { ToastProvider } from "../../components/ui/Toast";
import { ApiError } from "../../lib/api-client";
import { bulkResultText, useBulkTasks } from "../useBulkTasks";

const post = vi.hoisted(() => vi.fn());
vi.mock("../../lib/api-client", async (importOriginal) => ({ ...(await importOriginal<typeof import("../../lib/api-client")>()), api: { post } }));
const REASON = refusalText("edit_tasks", "own");
const ids = (count: number) => Array.from({ length: count }, (_, i) => `t${i}`);

let run: ReturnType<typeof useBulkTasks>["run"];
function Screen() {
  run = useBulkTasks().run;
  return null;
}
beforeEach(() => {
  post.mockReset().mockImplementation(async (_path: string, body: { taskIds: string[] }) => {
    BulkTaskSchema.parse(body);
    return { requested: body.taskIds.length, processed: body.taskIds.length, failed: [] };
  });
  render(<QueryClientProvider client={new QueryClient()}><ToastProvider><Screen /></ToastProvider></QueryClientProvider>);
});
afterEach(cleanup);

it("sends 120 tasks in three parts, one after the other", async () => {
  let open = 0;
  const answer = post.getMockImplementation()!;
  post.mockImplementation(async (...args: unknown[]) => {
    expect(++open).toBe(1);
    await Promise.resolve();
    open -= 1;
    return answer(...args);
  });
  await act(async () => { expect(await run("set_status", ids(120), { status: "done" })).toEqual([]); });
  expect(post.mock.calls.map(([, body]) => body.taskIds.length)).toEqual([50, 50, 20]);
  expect(screen.getByText("120 tasks changed")).toBeTruthy();
});

it("goes on after a part that was refused as a whole, and returns those left out", async () => {
  post.mockImplementationOnce(async () => { throw new ApiError("FORBIDDEN", REASON, 403); });
  let left: string[] = [];
  await act(async () => { left = await run("set_priority", ids(60), { priority: "LOW" }); });
  expect(left).toEqual(ids(50));
  expect(screen.getByText("10 tasks changed. 50 were left out: your role allows editing only your own tasks.")).toBeTruthy();
});

it("words the result", () => {
  expect(bulkResultText("delete", 1, [])).toBe("1 task moved to Trash");
  expect(bulkResultText("delete", 0, [REASON, REASON])).toBe("No task was moved to Trash: your role allows editing only your own tasks.");
  expect(bulkResultText("move", 2, [REASON])).toBe("2 tasks moved. 1 was left out: your role allows editing only your own tasks.");
});
