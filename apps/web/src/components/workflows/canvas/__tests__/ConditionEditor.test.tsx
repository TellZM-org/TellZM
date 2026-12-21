import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { workflowV2 } from "@axon/shared-types";
import { ConditionEditor } from "../ConditionEditor";

// Keys go through fireEvent: `@testing-library/user-event` is not installed in this app
// (the settings form tests do the same). Radix's popper needs ResizeObserver, which jsdom lacks.

type ConditionGroup = workflowV2.ConditionGroup;
type FieldDescriptor = workflowV2.ConditionFieldDescriptor;

const FIELDS: FieldDescriptor[] = [
  { path: "task.status", label: "Status", kind: "choice" },
  { path: "task.title", label: "Title", kind: "text" },
  { path: "task.dueDate", label: "Due date", kind: "date" },
  { path: "task.points", label: "Points", kind: "number" },
  { path: "task.done", label: "Done", kind: "boolean" },
];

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

function renderWith(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

/** Holds the group in state, as the canvas does, and reports every change. */
function Harness({ initial, onGroup }: { initial: ConditionGroup; onGroup: (group: ConditionGroup) => void }) {
  const [group, setGroup] = useState(initial);
  return (
    <ConditionEditor
      group={group}
      fields={FIELDS}
      label="Conditions"
      onChange={(next) => {
        setGroup(next);
        onGroup(next);
      }}
    />
  );
}

function lastOf(groups: ConditionGroup[]): ConditionGroup | undefined {
  return groups[groups.length - 1];
}

function press(element: HTMLElement, key: string): void {
  fireEvent.keyDown(element, { key });
}

afterEach(() => cleanup());

describe("ConditionEditor", () => {
  it("offers the operators of the chosen field's kind", () => {
    const initial: ConditionGroup = { match: "all", items: [{ id: "c1", field: "task.status", op: "is", value: "done" }] };
    renderWith(<Harness initial={initial} onGroup={() => undefined} />);

    press(screen.getByRole("combobox", { name: "Condition 1 operator" }), "ArrowDown");
    expect(screen.getByRole("option", { name: "is one of" })).toBeDefined();
    expect(screen.queryByRole("option", { name: "contains" })).toBeNull();
  });

  it("shows a server problem on the row whose field it names, and not on a row keyed by its id (point 2)", () => {
    const initial: ConditionGroup = {
      match: "all",
      items: [
        { id: "c1", field: "task.status", op: "is", value: "done" },
        { id: "c2", field: "task.title", op: "equals", value: "x" },
      ],
    };
    renderWith(
      <ConditionEditor
        group={initial}
        fields={FIELDS}
        label="Conditions"
        onChange={() => undefined}
        problems={{ "task.title": "This title is not valid", c1: "keyed by id, so never shown" }}
      />,
    );

    const message = screen.getByText("This title is not valid");
    const secondRow = message.parentElement;
    expect(secondRow?.contains(screen.getByRole("combobox", { name: "Condition 2 field" }))).toBe(true);
    expect(secondRow?.contains(screen.getByRole("combobox", { name: "Condition 1 field" }))).toBe(false);
    expect(screen.queryByText("keyed by id, so never shown")).toBeNull();
  });

  it("follows the field kind when the field changes", () => {
    const seen: ConditionGroup[] = [];
    const initial: ConditionGroup = { match: "all", items: [{ id: "c1", field: "task.status", op: "is", value: "done" }] };
    renderWith(<Harness initial={initial} onGroup={(group) => seen.push(group)} />);

    const field = screen.getByRole("combobox", { name: "Condition 1 field" });
    press(field, "ArrowDown");
    fireEvent.click(screen.getByRole("option", { name: /^Title/ }));

    const operators = screen.getByRole("combobox", { name: "Condition 1 operator" });
    press(operators, "ArrowDown");
    expect(screen.getByRole("option", { name: "contains" })).toBeDefined();
    expect(screen.getByRole("option", { name: "matches pattern" })).toBeDefined();
    expect(screen.queryByRole("option", { name: "is one of" })).toBeNull();
    expect(lastOf(seen)?.items[0]).toMatchObject({ field: "task.title" });
  });

  it("gives a value input for each kind of operator", () => {
    const initial: ConditionGroup = {
      match: "all",
      items: [
        { id: "text", field: "task.title", op: "equals", value: "" },
        { id: "range", field: "task.dueDate", op: "between", value: ["", ""] },
        { id: "truth", field: "task.done", op: "is_true", value: null },
      ],
    };
    renderWith(<Harness initial={initial} onGroup={() => undefined} />);

    expect(screen.getByRole("textbox", { name: "Value" }).getAttribute("type")).toBe("text");
    expect(screen.getByLabelText("From").getAttribute("type")).toBe("date");
    expect(screen.getByLabelText("To").getAttribute("type")).toBe("date");
    expect(screen.getByText("No value needed")).toBeDefined();
  });

  it("nests a group and adds a condition inside it", () => {
    const seen: ConditionGroup[] = [];
    renderWith(<Harness initial={{ match: "all", items: [] }} onGroup={(group) => seen.push(group)} />);

    fireEvent.click(screen.getByRole("button", { name: "Add group" }));
    const nested = screen.getByRole("group", { name: "Group 1" });
    fireEvent.click(within(nested).getByRole("button", { name: "Add condition" }));

    const root = lastOf(seen);
    expect(root?.items[0]).toMatchObject({ match: "all", items: [expect.objectContaining({ field: "task.status" })] });
  });

  it("does not offer a group below the deepest level", () => {
    const deepest: ConditionGroup = {
      match: "all",
      items: [{ match: "all", items: [{ match: "all", items: [] }] }],
    };
    renderWith(<Harness initial={deepest} onGroup={() => undefined} />);

    // Three levels in all: the deepest group may hold conditions, not another group.
    const groups = screen.getAllByRole("button", { name: "Add group" });
    expect(groups.length).toBe(2);
  });
});
