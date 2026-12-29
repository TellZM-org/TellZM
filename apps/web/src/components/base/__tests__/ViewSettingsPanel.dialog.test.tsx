// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useRef, useState } from "react";
import type { BaseField, BaseView } from "@axon/shared-types";
import { ViewSettingsPanel } from "../ViewSettingsPanel";

const fields: BaseField[] = [
  { id: "f1", tableId: "t1", name: "Title", type: "text", config: { type: "text" }, position: 0, isPrimary: true, deletedAt: null },
];

const view: BaseView = {
  id: "v1",
  workspaceId: "ws1",
  source: { kind: "custom", id: "t1" },
  name: "All",
  type: "table",
  privacy: "workspace",
  createdById: "u1",
  createdAt: "",
  updatedAt: "",
  deletedAt: null,
  config: {
    filter: { op: "and", children: [] },
    sort: [],
    groupBy: null,
    visibleFieldIds: ["f1"],
    typeConfig: { type: "table" },
  },
};

const settle = () => act(async () => { await new Promise<void>((r) => setTimeout(r, 0)); });

function Host() {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  return (
    <div>
      <button ref={opener} type="button" onClick={() => setOpen(true)}>
        View settings
      </button>
      <ViewSettingsPanel
        publishing={{ publish: vi.fn(), unpublish: vi.fn(), refusal: undefined }}
        view={view}
        fields={fields}
        open={open}
        onOpenChange={setOpen}
        restoreFocusFallbackRef={opener}
        onSave={vi.fn()}
      />
    </div>
  );
}

afterEach(cleanup);

describe("ViewSettingsPanel dialog", () => {
  it("opens as a dialog and returns focus to the opener after Escape", async () => {
    render(<Host />);
    const trigger = screen.getByRole("button", { name: "View settings" });
    trigger.focus();
    fireEvent.click(trigger);
    await settle();
    expect(screen.getByRole("dialog", { name: "View settings" })).toBeTruthy();
    fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
    await settle();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it("names its columns and sort controls, and opens fresh after Cancel", async () => {
    render(<Host />);
    fireEvent.click(screen.getByRole("button", { name: "View settings" }));
    await settle();
    expect(screen.getByRole("checkbox", { name: "Show Title" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Add sort/ }));
    expect(screen.getByRole("combobox", { name: "Sort 1: field" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Sort 1: direction" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Remove sort 1" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "View settings" }));
    await settle();
    expect(screen.queryByRole("combobox", { name: "Sort 1: field" })).toBeNull();
  });
});
