// @vitest-environment jsdom
/** Spec 088, FR-033: a refused change says why, once, whatever screen sent it. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { refusalText } from "@axon/shared-types";
import { ToastProvider, useToast } from "../../components/ui/Toast";
import { api, ApiError } from "../api-client";
import { isClosedAnswer } from "../closed-answer";

const REASON = refusalText("edit_tasks", "own");
let message = REASON;
beforeEach(() => {
  message = REASON;
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ success: false, error: { code: "FORBIDDEN", message } }), { status: 403 })));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

let toast: ReturnType<typeof useToast>["toast"];
function Screen() {
  toast = useToast().toast;
  return null;
}
const show = () => render(<ToastProvider><Screen /></ToastProvider>);

it("shows the reason once, also when the screen shows it too", async () => {
  show();
  await act(async () => { await api.patch("/tasks/t1", { title: "x" }).catch((err: ApiError) => toast("error", err.message)); });
  await act(async () => { await api.patch("/tasks/t2", { title: "x" }).catch(() => {}); });
  expect(screen.getAllByText(REASON)).toHaveLength(1);
});

it("leaves other refusals to the screen, and a caller that says it in its own sentence", async () => {
  show();
  await act(async () => { await api.post("/tasks/bulk", {}, { showsRefusal: true }).catch(() => {}); });
  message = "Insufficient permissions";
  await act(async () => { await api.patch("/tasks/t1", {}).catch(() => {}); });
  expect(screen.queryByText(REASON)).toBeNull();
  expect(screen.queryByText(message)).toBeNull();
});

it("a missing right does not mean that the thing is closed", () => {
  expect(isClosedAnswer(new ApiError("FORBIDDEN", REASON, 403))).toBe(false);
  expect(isClosedAnswer(new ApiError("FORBIDDEN", "Insufficient permissions", 403))).toBe(true);
});
