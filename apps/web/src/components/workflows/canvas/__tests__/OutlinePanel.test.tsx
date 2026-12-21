import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { OutlinePanel } from "../OutlinePanel";
import { SelectionPanel } from "../SelectionPanel";
import { newAction, newBranch, newRule, type CanvasModel, type Selection } from "../model";
import { QuestionHost } from "../../../ui/QuestionDialog";
import { CHAINING_HELP, CHAINING_LABEL } from "../chaining-copy";

// SC-010: a two-step rule with a branch, built and edited with the keyboard alone. Keys go
// through fireEvent: `@testing-library/user-event` is not installed in this app (the settings
// form tests do the same). A button is pressed with a click, which is what Enter does on a
// button in a browser; the rows take their keys directly. jsdom does not move the focus on
// Tab, so the tests focus the next control themselves.

// The picker adapters read React Query; these tests need no network.
vi.mock("../../settings/pickers", () => {
  const kinds = [
    "project",
    "section",
    "status",
    "member",
    "members",
    "space",
    "spaceField",
    "form",
    "formField",
    "table",
    "tableField",
    "record",
    "inboundEndpoint",
    "outboundEndpoint",
    "workflow",
    "subCalendar",
    "processTemplate",
    "projectTemplate",
    "page",
    "pageTemplate",
    "tag",
    "customField",
  ];
  return {
    PICKER_ADAPTERS: Object.fromEntries(
      kinds.map((kind) => [
        kind,
        {
          useOptions: () => ({ options: [], status: "ready", error: null, truncated: false, refetch: () => undefined }),
        },
      ]),
    ),
  };
});

beforeAll(() => {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

afterAll(() => {
  vi.unstubAllGlobals();
});

afterEach(() => cleanup());

/** The outline and the side panel over one model, as the canvas holds them. */
function Harness({ initial, onModel }: { initial: CanvasModel; onModel: (model: CanvasModel) => void }) {
  const [model, setModel] = useState(initial);
  const [selection, setSelection] = useState<Selection | null>(null);
  const [focusToken, setFocusToken] = useState(0);
  const update = (next: CanvasModel) => {
    setModel(next);
    onModel(next);
  };
  return (
    <>
      <OutlinePanel
        model={model}
        onChange={update}
        selection={selection}
        onSelect={(next, options) => {
          setSelection(next);
          if (options?.focusPanel === true) setFocusToken((token) => token + 1);
        }}
      />
      <SelectionPanel model={model} selection={selection} onChange={update} workspaceId="ws-test" focusToken={focusToken} />
      <QuestionHost />
    </>
  );
}

function renderHarness(initial: CanvasModel, onModel: (model: CanvasModel) => void) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <Harness initial={initial} onModel={onModel} />
    </QueryClientProvider>,
  );
}

function press(element: HTMLElement, key: string, init: { altKey?: boolean } = {}): void {
  fireEvent.keyDown(element, { key, ...init });
}

describe("OutlinePanel, keyboard only (SC-010)", () => {
  it("builds a two-step rule with a branch, moves a step and deletes one, with confirmation", async () => {
    let latest: CanvasModel = { rules: [] };
    const kinds = (): string[] => (latest.rules[0]?.steps ?? []).map((step) => step.kind);
    renderHarness(latest, (model) => {
      latest = model;
    });

    // Add a rule. Its row takes the focus.
    fireEvent.click(screen.getByRole("button", { name: "Add rule" }));
    expect(latest.rules).toHaveLength(1);
    expect(latest.rules[0]?.isActive).toBe(false);

    // Enter opens the rule's trigger in the side panel; the trigger is set from its combobox.
    press(screen.getByRole("treeitem", { name: /^Rule 1:/ }), "Enter");
    const trigger = screen.getByRole("combobox", { name: "Trigger" });
    trigger.focus();
    fireEvent.change(trigger, { target: { value: "Task completed" } });
    press(trigger, "Enter");
    expect(latest.rules[0]?.trigger.type).toBe("task.completed");

    // "a" on the rule adds a step at the end. The new step is selected, and its action is chosen.
    press(screen.getByRole("treeitem", { name: /^Rule 1:/ }), "a");
    const action = screen.getByRole("combobox", { name: "Action" });
    action.focus();
    fireEvent.change(action, { target: { value: "Set status" } });
    press(action, "Enter");
    expect(latest.rules[0]?.steps[0]).toMatchObject({ kind: "action", type: "task.set_status" });

    // "b" on the step adds a branch after it.
    press(screen.getByRole("treeitem", { name: "Set status" }), "b");
    expect(kinds()).toEqual(["action", "branch"]);

    // Alt with the up arrow moves the branch above the action.
    press(screen.getByRole("treeitem", { name: "If" }), "ArrowUp", { altKey: true });
    expect(kinds()).toEqual(["branch", "action"]);

    // Delete asks first; the step goes only when the question is confirmed.
    press(screen.getByRole("treeitem", { name: "Set status" }), "Delete");
    const dialog = await screen.findByRole("alertdialog");
    expect(kinds()).toEqual(["branch", "action"]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete step" }));
    await waitFor(() => expect(kinds()).toEqual(["branch"]));
  });

  it("offers no editing when the workflow is read-only", () => {
    const model: CanvasModel = { rules: [{ ...newRule("ro"), steps: [newAction("task.set_status")] }] };
    render(
      <OutlinePanel model={model} onChange={() => undefined} selection={null} onSelect={() => undefined} readOnly />,
    );
    expect(screen.queryByRole("button", { name: "Add step after" })).toBeNull();
    expect(screen.getByRole("button", { name: "Add rule" }).hasAttribute("disabled")).toBe(true);
  });
});

describe("OutlinePanel, Delta 14a", () => {
  it("shows a field problem on the step row that holds the field", () => {
    const model: CanvasModel = { rules: [{ ...newRule("r1"), steps: [{ ...newAction("task.set_status"), id: "s1" }] }] };
    render(
      <OutlinePanel
        model={model}
        onChange={() => undefined}
        selection={null}
        onSelect={() => undefined}
        problems={{ "step:r1:s1#status": "Pick a status" }}
      />,
    );
    expect(within(screen.getByRole("treeitem", { name: "Set status" })).getByRole("alert").textContent).toBe("Pick a status");
  });

  it("moves a step into the true path of the branch before it, and back out after the branch", () => {
    let latest: CanvasModel = { rules: [] };
    const model: CanvasModel = {
      rules: [{ ...newRule("r1"), steps: [{ ...newBranch(), id: "b1" }, { ...newAction("task.set_status"), id: "a1" }] }],
    };
    renderHarness(model, (next) => {
      latest = next;
    });

    press(screen.getByRole("treeitem", { name: "Set status" }), "ArrowRight", { altKey: true });
    expect(latest.rules[0]?.steps).toMatchObject([{ kind: "branch", id: "b1", then: [{ id: "a1" }] }]);

    press(screen.getByRole("treeitem", { name: "Set status" }), "ArrowLeft", { altKey: true });
    expect(latest.rules[0]?.steps.map((step) => step.id)).toEqual(["b1", "a1"]);
  });

  it("disables the add and move buttons where the model would refuse them, and says why", () => {
    const steps = Array.from({ length: 50 }, (_, index) => ({ ...newAction("task.set_status"), id: `s${index}` }));
    const model: CanvasModel = { rules: [{ ...newRule("r1"), steps }] };
    render(<OutlinePanel model={model} onChange={() => undefined} selection={null} onSelect={() => undefined} />);

    const addAfter = screen.getAllByRole("button", { name: "Add step after" });
    expect(addAfter[0]?.hasAttribute("disabled")).toBe(true);
    expect(addAfter[0]?.getAttribute("title")).toContain("50 steps");
    expect(screen.getAllByRole("button", { name: "Move up" })[0]?.hasAttribute("disabled")).toBe(true);
    expect(screen.getAllByRole("button", { name: "Move down" })[49]?.hasAttribute("disabled")).toBe(true);
  });

  it("collapses a branch on Left and opens it again on Right", () => {
    const model: CanvasModel = {
      rules: [{ ...newRule("r1"), steps: [{ ...newBranch(), id: "b1", then: [{ ...newAction("task.set_status"), id: "a1" }] }] }],
    };
    render(<OutlinePanel model={model} onChange={() => undefined} selection={null} onSelect={() => undefined} />);

    const branch = screen.getByRole("treeitem", { name: "If" });
    press(branch, "ArrowLeft");
    expect(branch.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("treeitem", { name: "Set status" })).toBeNull();

    press(branch, "ArrowRight");
    expect(branch.getAttribute("aria-expanded")).toBe("true");
    expect(screen.getByRole("treeitem", { name: "Set status" })).toBeTruthy();
  });

  it("ignores the letter keys when Ctrl or Alt is held", () => {
    let changed = false;
    const model: CanvasModel = { rules: [{ ...newRule("r1"), steps: [] }] };
    renderHarness(model, () => {
      changed = true;
    });
    const rule = screen.getByRole("treeitem", { name: /^Rule 1:/ });
    fireEvent.keyDown(rule, { key: "a", ctrlKey: true });
    fireEvent.keyDown(rule, { key: "a", altKey: true });
    fireEvent.keyDown(rule, { key: "b", metaKey: true });
    expect(changed).toBe(false);
  });

  it("moves the focus to the next step after a deletion", async () => {
    let latest: CanvasModel = { rules: [] };
    const model: CanvasModel = {
      rules: [
        {
          ...newRule("r1"),
          steps: [
            { ...newAction("task.set_status"), id: "a1" },
            { ...newAction("task.set_status"), id: "a2" },
          ],
        },
      ],
    };
    renderHarness(model, (next) => {
      latest = next;
    });

    const [first] = screen.getAllByRole("treeitem", { name: "Set status" });
    if (first === undefined) throw new Error("the first step row is missing");
    press(first, "Delete");
    const dialog = await screen.findByRole("alertdialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Delete step" }));

    await waitFor(() => expect(latest.rules[0]?.steps.map((step) => step.id)).toEqual(["a2"]));
    await waitFor(() => expect(document.activeElement?.getAttribute("data-row-id")).toBe("step:r1:a2"));
  });

  it("turns on 'Stop the rule if this step fails' for a step", () => {
    let latest: CanvasModel = { rules: [] };
    const model: CanvasModel = { rules: [{ ...newRule("r1"), steps: [{ ...newAction("task.set_status"), id: "a1" }] }] };
    renderHarness(model, (next) => {
      latest = next;
    });

    press(screen.getByRole("treeitem", { name: "Set status" }), "Enter");
    const toggle = screen.getByRole("switch", { name: "Stop the rule if this step fails" });
    expect((toggle as HTMLInputElement).checked).toBe(false);
    fireEvent.click(toggle);
    expect(latest.rules[0]?.steps[0]).toMatchObject({ stopOnError: true });
  });
});

/** Whether a switch is on, whether it is the outline's button or the side panel's checkbox. */
function isOn(control: HTMLElement): boolean {
  return control instanceof HTMLInputElement ? control.checked : control.getAttribute("aria-checked") === "true";
}

/** The explanation a switch points at with aria-describedby. */
function explanationOf(control: HTMLElement): string | null {
  const id = control.getAttribute("aria-describedby");
  return id === null ? null : document.getElementById(id)?.textContent ?? null;
}

describe("the chaining switch, in the outline and the side panel", () => {
  it("has one name and one explanation in both places, and both show the same state", () => {
    renderHarness({ rules: [newRule("r1")] }, () => undefined);
    press(screen.getByRole("treeitem", { name: /^Rule 1:/ }), "Enter");

    const [outline, panel] = screen.getAllByRole("switch", { name: CHAINING_LABEL });
    expect(outline).toBeDefined();
    expect(panel).toBeDefined();
    if (outline === undefined || panel === undefined) throw new Error("both chaining switches should be shown");
    expect(explanationOf(outline)).toBe(CHAINING_HELP);
    expect(explanationOf(panel)).toBe(CHAINING_HELP);
    expect(isOn(outline)).toBe(false);
    expect(isOn(panel)).toBe(false);
  });

  it("turning it on in the outline turns it on in the side panel, and the other way round", () => {
    let latest: CanvasModel = { rules: [] };
    renderHarness({ rules: [newRule("r1")] }, (next) => {
      latest = next;
    });
    press(screen.getByRole("treeitem", { name: /^Rule 1:/ }), "Enter");
    const [outline, panel] = screen.getAllByRole("switch", { name: CHAINING_LABEL });
    if (outline === undefined || panel === undefined) throw new Error("both chaining switches should be shown");

    fireEvent.click(outline);
    expect(latest.rules[0]?.runOnWorkflowChanges).toBe(true);
    expect(isOn(outline)).toBe(true);
    expect(isOn(panel)).toBe(true);

    fireEvent.click(panel);
    expect(latest.rules[0]?.runOnWorkflowChanges).toBe(false);
    expect(isOn(outline)).toBe(false);
    expect(isOn(panel)).toBe(false);
  });

  it("is disabled in the outline when the workflow is read-only", () => {
    render(
      <OutlinePanel
        model={{ rules: [newRule("r1")] }}
        onChange={() => undefined}
        selection={null}
        onSelect={() => undefined}
        readOnly
      />,
    );
    const control = screen.getByRole("switch", { name: CHAINING_LABEL });
    expect(control.hasAttribute("disabled")).toBe(true);
  });
});
