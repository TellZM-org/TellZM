import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { OutlinePanel } from "../OutlinePanel";
import { newAction, newBranch, newRule, type CanvasModel } from "../model";

// UI-D9: a mouse click on an outline row opens its settings, as Enter does. The keyboard tests
// live in OutlinePanel.test.tsx; these cover the pointer only.

function renderOutline(model: CanvasModel) {
  const onSelect = vi.fn();
  const onChange = vi.fn();
  render(<OutlinePanel model={model} onChange={onChange} selection={null} onSelect={onSelect} />);
  return { onSelect, onChange };
}

const branchModel: CanvasModel = {
  rules: [{ ...newRule("r1"), steps: [{ ...newBranch(), id: "b1", then: [{ ...newAction("task.set_status"), id: "a1" }] }] }],
};

describe("clicking an outline row", () => {
  afterEach(cleanup);

  it("opens the row's settings, as Enter does", () => {
    const { onSelect } = renderOutline(branchModel);

    fireEvent.click(screen.getByRole("treeitem", { name: "If" }));

    expect(onSelect).toHaveBeenCalledWith({ kind: "step", ruleKey: expect.any(String), stepId: "b1" }, { focusPanel: true });
  });

  it("opens a rule's settings from the rule row", () => {
    const { onSelect } = renderOutline(branchModel);

    fireEvent.click(screen.getByRole("treeitem", { name: /^Rule 1:/ }));

    expect(onSelect).toHaveBeenCalledWith({ kind: "trigger", ruleKey: expect.any(String) }, { focusPanel: true });
  });

  it("does not open the row for a click on one of its own buttons", () => {
    const { onSelect } = renderOutline(branchModel);

    // The branch's own "Add step after" adds a step and selects that new step, never the branch.
    fireEvent.click(screen.getAllByRole("button", { name: "Add step after" })[0]!);

    expect(onSelect).not.toHaveBeenCalledWith(expect.objectContaining({ stepId: "b1" }), expect.anything());
  });

  it("does not open the rule for a click on its on or off switch", () => {
    const { onSelect, onChange } = renderOutline(branchModel);

    fireEvent.click(screen.getByRole("switch", { name: "Rule 1 is on" }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onSelect).not.toHaveBeenCalled();
  });
});
