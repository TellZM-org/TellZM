/**
 * T027 — the page's save status: one short text per state.
 * Phase 6 fix round 1, M4 — a screen reader hears only what matters: a change
 * to or from Offline and Read-only, and the first Saved after Offline.
 */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { SaveStatus } from "../SaveStatus";
import type { SaveState } from "../SaveStatus";

afterEach(cleanup);

const TEXTS: [SaveState, string][] = [
  ["saving", "Saving…"],
  ["saved", "Saved"],
  ["offline", "Offline"],
  ["signedOut", "Session ended"],
  ["readonly", "Read-only"],
];

function visible(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>("[data-save-state]");
  if (element === null) throw new Error("no visible status");
  return element;
}

describe("SaveStatus", () => {
  it.each(TEXTS)("state %s reads exactly %s", (state, text) => {
    const { container } = render(<SaveStatus state={state} />);
    expect(visible(container).textContent).toBe(text);
    expect(visible(container).getAttribute("aria-live")).toBeNull();
    expect(visible(container).getAttribute("role")).toBeNull();
  });

  it("changes its text in place when the state changes", () => {
    const { container, rerender } = render(<SaveStatus state="saving" />);
    const element = visible(container);
    rerender(<SaveStatus state="saved" />);
    expect(visible(container)).toBe(element);
    expect(element.textContent).toBe("Saved");
  });

  it("announces nothing for the ordinary Saving… and Saved of a pause in typing", () => {
    const { rerender } = render(<SaveStatus state="saved" />);
    const region = screen.getByRole("status");
    expect(region.textContent).toBe("");
    for (let i = 0; i < 3; i++) {
      rerender(<SaveStatus state="saving" />);
      rerender(<SaveStatus state="saved" />);
    }
    expect(region.textContent).toBe("");
  });

  it("announces Offline, the change away from it, the first Saved after it, and nothing for the Saving…/Saved that follow", () => {
    const { rerender } = render(<SaveStatus state="saving" />);
    const region = screen.getByRole("status");
    rerender(<SaveStatus state="offline" />);
    expect(region.textContent).toBe("Offline");
    rerender(<SaveStatus state="saving" />);
    expect(region.textContent).toBe("Saving…");
    rerender(<SaveStatus state="saved" />);
    expect(region.textContent).toBe("Saved");
    rerender(<SaveStatus state="saving" />);
    rerender(<SaveStatus state="saved" />);
    // The text did not change, so nothing new is read out.
    expect(region.textContent).toBe("Saved");
  });

  it("announces a change to Read-only and away from it", () => {
    const { rerender } = render(<SaveStatus state="saved" />);
    const region = screen.getByRole("status");
    rerender(<SaveStatus state="readonly" />);
    expect(region.textContent).toBe("Read-only");
    rerender(<SaveStatus state="saved" />);
    expect(region.textContent).toBe("Saved");
  });

  it("T101: announces Session ended, and the first Saved after it", () => {
    const { rerender } = render(<SaveStatus state="saving" />);
    const region = screen.getByRole("status");
    rerender(<SaveStatus state="signedOut" />);
    expect(region.textContent).toBe("Session ended");
    expect(visible(document.body).className).toContain("text-warning");
    rerender(<SaveStatus state="saving" />);
    expect(region.textContent).toBe("Saving…");
    rerender(<SaveStatus state="saved" />);
    expect(region.textContent).toBe("Saved");
  });
});
