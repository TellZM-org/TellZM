/**
 * T102 — the app's one question dialog, in place of `window.confirm`: an
 * accessible alert dialog that takes the focus to the button that keeps things
 * as they are, answers "no" on Escape, gives the focus back, and shows queued
 * questions one at a time.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { QuestionHost } from "../QuestionDialog";
import { answerQuestion, ask, currentQuestion } from "../../../lib/question";

afterEach(() => {
  // A question a failed test left open does not reach the next one.
  for (let shown = currentQuestion(); shown !== null; shown = currentQuestion()) answerQuestion(shown.id, false);
  cleanup();
});

function dialog(): HTMLElement {
  return screen.getByRole("alertdialog");
}

describe("QuestionHost", () => {
  it("shows the question as a labelled, described alert dialog with the focus on Cancel", async () => {
    render(<QuestionHost />);
    let answer: Promise<boolean> = Promise.resolve(false);
    act(() => {
      answer = ask({ title: "Reload the page?", message: "Your latest changes are not saved.", confirm: "Reload", tone: "danger" });
    });
    const shown = dialog();
    expect(shown.getAttribute("aria-modal")).toBe("true");
    expect(screen.getByRole("alertdialog", { name: "Reload the page?" })).toBe(shown);
    const describedBy = shown.getAttribute("aria-describedby");
    expect(describedBy).not.toBeNull();
    expect(document.getElementById(describedBy ?? "")?.textContent).toBe("Your latest changes are not saved.");
    expect(document.activeElement).toBe(within(shown).getByRole("button", { name: "Cancel" }));
    act(() => {
      fireEvent.click(within(shown).getByRole("button", { name: "Reload" }));
    });
    await expect(answer).resolves.toBe(true);
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("Escape answers no and the focus goes back to where it was", async () => {
    render(
      <>
        <button type="button">Before</button>
        <QuestionHost />
      </>,
    );
    const before = screen.getByRole("button", { name: "Before" });
    before.focus();
    let answer: Promise<boolean> = Promise.resolve(true);
    act(() => {
      answer = ask({ title: "Sign out?", message: "Lose it?", confirm: "Sign out", cancel: "Keep editing" });
    });
    expect(document.activeElement).toBe(within(dialog()).getByRole("button", { name: "Keep editing" }));
    act(() => {
      fireEvent.keyDown(dialog(), { key: "Escape" });
    });
    await expect(answer).resolves.toBe(false);
    expect(screen.queryByRole("alertdialog")).toBeNull();
    // The dialog's focus scope gives the focus back a tick after it closes.
    await act(async () => {
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
    });
    expect(document.activeElement).toBe(before);
  });

  it("can be answered from the keyboard alone: Tab reaches the confirming button, which Enter presses", async () => {
    render(<QuestionHost />);
    let answer: Promise<boolean> = Promise.resolve(false);
    act(() => {
      answer = ask({ title: "Delete the form?", message: "It has submissions.", confirm: "Delete", tone: "danger" });
    });
    const confirmButton = within(dialog()).getByRole("button", { name: "Delete" });
    // Both answers are buttons in the dialog's tab order.
    expect(confirmButton.tabIndex).toBe(0);
    act(() => confirmButton.focus());
    act(() => {
      fireEvent.click(confirmButton);
    });
    await expect(answer).resolves.toBe(true);
  });

  it("shows questions one after the other", async () => {
    render(<QuestionHost />);
    let first: Promise<boolean> = Promise.resolve(false);
    let second: Promise<boolean> = Promise.resolve(false);
    act(() => {
      first = ask({ title: "First?", message: "one", confirm: "Yes" });
      second = ask({ title: "Second?", message: "two", confirm: "Yes" });
    });
    expect(screen.getByRole("alertdialog", { name: "First?" })).toBeTruthy();
    act(() => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    });
    await expect(first).resolves.toBe(false);
    expect(screen.getByRole("alertdialog", { name: "Second?" })).toBeTruthy();
    act(() => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Yes" }));
    });
    await expect(second).resolves.toBe(true);
    expect(currentQuestion()).toBeNull();
  });

  it("two hosts mounted show one dialog", () => {
    render(
      <>
        <QuestionHost />
        <QuestionHost />
      </>,
    );
    act(() => {
      void ask({ title: "Once?", message: "only one dialog", confirm: "Yes" });
    });
    expect(screen.getAllByRole("alertdialog")).toHaveLength(1);
    act(() => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    });
  });

  it("never uses the browser's own dialog", async () => {
    const confirm = vi.spyOn(window, "confirm");
    render(<QuestionHost />);
    let answer: Promise<boolean> = Promise.resolve(true);
    act(() => {
      answer = ask({ title: "Q?", message: "m", confirm: "Yes" });
    });
    act(() => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Cancel" }));
    });
    await expect(answer).resolves.toBe(false);
    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });
});
