// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState } from "react";
import { DialogContent } from "../DialogContent";

/** A list row opens a dialog; "Remove" takes the row (and its button) away while the dialog is open. */
function Rows() {
  const [open, setOpen] = useState(false);
  const [rowThere, setRowThere] = useState(true);
  const heading = useRef<HTMLHeadingElement>(null);
  return (
    <div>
      <h1 ref={heading} tabIndex={-1}>People</h1>
      {rowThere && (
        <button type="button" onClick={() => setOpen(true)}>
          Open panel
        </button>
      )}
      <Dialog.Root open={open} onOpenChange={setOpen}>
        <Dialog.Portal>
          <DialogContent aria-describedby={undefined} restoreFocusFallbackRef={heading}>
            <Dialog.Title>Panel</Dialog.Title>
            <button type="button" onClick={() => { setRowThere(false); setOpen(false); }}>Remove</button>
            <Dialog.Close type="button">Close</Dialog.Close>
          </DialogContent>
        </Dialog.Portal>
      </Dialog.Root>
    </div>
  );
}

const settle = () => act(async () => { await new Promise<void>((r) => setTimeout(r, 0)); });

afterEach(() => cleanup());

describe("DialogContent gives focus back", () => {
  it("to the control that opened it, after Close or Escape", async () => {
    render(<Rows />);
    for (const close of [() => fireEvent.click(screen.getByRole("button", { name: "Close" })), () => fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" })]) {
      const opener = screen.getByRole("button", { name: "Open panel" });
      opener.focus();
      fireEvent.click(opener);
      await settle();
      expect(screen.getByRole("dialog")).toBeTruthy();
      close();
      await settle();
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(document.activeElement).toBe(opener);
    }
  });

  it("to the fallback when the opener is gone", async () => {
    render(<Rows />);
    const opener = screen.getByRole("button", { name: "Open panel" });
    opener.focus();
    fireEvent.click(opener);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Remove" }));
    await settle();
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "People" }));
  });
});
