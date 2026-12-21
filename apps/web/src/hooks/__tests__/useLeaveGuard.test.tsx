import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import { ask } from "../../lib/question";
import { LEAVE_QUESTION, useLeaveGuard } from "../useLeaveGuard";

const { push } = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));

vi.mock("../../lib/question", () => ({ ask: vi.fn() }));

let anchor: HTMLAnchorElement;

beforeEach(() => {
  push.mockReset();
  vi.mocked(ask).mockReset();
  anchor = document.createElement("a");
  anchor.href = `${window.location.origin}/acme/workflows`;
  anchor.textContent = "Workflows";
  document.body.appendChild(anchor);
});

afterEach(() => {
  anchor.remove();
  cleanup();
});

describe("the leave guard, closing the tab", () => {
  it("asks the browser to confirm when there are unsaved edits", () => {
    renderHook(() => useLeaveGuard(true));
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  });

  it("lets the tab close when there are no unsaved edits", () => {
    renderHook(() => useLeaveGuard(false));
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
  });
});

describe("the leave guard, a link to another page", () => {
  it("asks with the app's dialog and stays when the person stays", async () => {
    vi.mocked(ask).mockResolvedValue(false);
    renderHook(() => useLeaveGuard(true));

    anchor.click();

    await waitFor(() => expect(ask).toHaveBeenCalledWith(LEAVE_QUESTION));
    expect(push).not.toHaveBeenCalled();
  });

  it("goes on to the link when the person chooses to leave", async () => {
    vi.mocked(ask).mockResolvedValue(true);
    renderHook(() => useLeaveGuard(true));

    anchor.click();

    await waitFor(() => expect(push).toHaveBeenCalledWith("/acme/workflows"));
  });

  it("does not ask when there are no unsaved edits", () => {
    renderHook(() => useLeaveGuard(false));
    anchor.click();
    expect(ask).not.toHaveBeenCalled();
  });

  it("does not ask for a link that stays on the same page", () => {
    renderHook(() => useLeaveGuard(true));
    const samePage = document.createElement("a");
    samePage.href = `${window.location.origin}${window.location.pathname}#details`;
    document.body.appendChild(samePage);
    samePage.click();
    samePage.remove();
    expect(ask).not.toHaveBeenCalled();
  });
});
