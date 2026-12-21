import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import type { ReactElement } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { workflowV2 } from "@axon/shared-types";
import { ConditionEditor } from "../ConditionEditor";
import { choiceSourceOf } from "../ChoiceValuePicker";

// The pickers read the workspace through PICKER_ADAPTERS; these stubs return fixed rows, and the
// section and status rows exist only once a project is in scope (as the real adapters behave).
vi.mock("../../settings/pickers", () => {
  type Row = { value: string; label: string };
  type Scope = { workspaceId: string | undefined; scope: string | undefined };
  const result = (options: Row[], status: "ready" | "needs-scope") => ({
    options,
    status,
    error: null,
    truncated: false,
    refetch: () => undefined,
  });
  const projects: Row[] = [
    { value: "p1", label: "Alpha" },
    { value: "p2", label: "Beta" },
  ];
  return {
    PICKER_ADAPTERS: {
      member: { useOptions: (_: Scope) => result([{ value: "u1", label: "Ada" }], "ready") },
      project: { useOptions: (_: Scope) => result(projects, "ready") },
      section: {
        useOptions: ({ scope }: Scope) =>
          scope === undefined ? result([], "needs-scope") : result([{ value: "s1", label: "Shipped" }], "ready"),
      },
      status: {
        useOptions: ({ scope }: Scope) =>
          scope === undefined
            ? result([], "needs-scope")
            : result(
                [
                  { value: "done", label: "Done" },
                  { value: "in_review", label: "In review" },
                ],
                "ready",
              ),
      },
    },
  };
});

type ConditionGroup = workflowV2.ConditionGroup;
type FieldDescriptor = workflowV2.ConditionFieldDescriptor;

const FIELDS: FieldDescriptor[] = [
  { path: "task.projectId", label: "Project", kind: "choice" },
  { path: "task.sectionId", label: "Section", kind: "choice" },
  { path: "task.status", label: "Status", kind: "choice" },
  { path: "task.priority", label: "Priority", kind: "choice" },
  { path: "task.title", label: "Title", kind: "text" },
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

afterEach(() => cleanup());

function renderWith(ui: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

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

function valueBox(index: number): HTMLInputElement {
  return screen.getAllByRole("combobox", { name: "Value" })[index] as HTMLInputElement;
}

describe("choiceSourceOf", () => {
  it("names the choice sources, in the task and in the before and after values", () => {
    expect(choiceSourceOf("task.projectId")).toBe("project");
    expect(choiceSourceOf("task.sectionId")).toBe("section");
    expect(choiceSourceOf("before.status")).toBe("status");
    expect(choiceSourceOf("after.priority")).toBe("priority");
  });

  it("leaves other choice fields to the typed input", () => {
    expect(choiceSourceOf("task.title")).toBeUndefined();
    expect(choiceSourceOf("task.customFields.*")).toBeUndefined();
    expect(choiceSourceOf("task.statusx")).toBeUndefined();
  });
});

describe("ConditionEditor choice values (UI-D1)", () => {
  it("shows a project by its name while the rule stores its id", () => {
    const initial: ConditionGroup = { match: "all", items: [{ id: "c1", field: "task.projectId", op: "is", value: "p1" }] };
    renderWith(<Harness initial={initial} onGroup={() => undefined} />);

    expect(valueBox(0).value).toBe("Alpha");
  });

  it("marks a stored value the list no longer holds as not found", () => {
    const initial: ConditionGroup = { match: "all", items: [{ id: "c1", field: "task.projectId", op: "is", value: "p9" }] };
    renderWith(<Harness initial={initial} onGroup={() => undefined} />);

    expect(valueBox(0).value).toBe("p9 (not found)");
  });

  it("chooses a priority by its label and stores the enum", () => {
    const seen: ConditionGroup[] = [];
    const initial: ConditionGroup = { match: "all", items: [{ id: "c1", field: "task.priority", op: "is", value: "HIGH" }] };
    renderWith(<Harness initial={initial} onGroup={(group) => seen.push(group)} />);

    expect(valueBox(0).value).toBe("High");
    fireEvent.keyDown(valueBox(0), { key: "ArrowDown" });
    fireEvent.click(screen.getByRole("option", { name: "Urgent" }));

    const last = seen[seen.length - 1];
    expect(last?.items[0]).toMatchObject({ field: "task.priority", value: "URGENT" });
  });

  it("shows each priority of an is-one-of list by its label", () => {
    const initial: ConditionGroup = {
      match: "all",
      items: [{ id: "c1", field: "task.priority", op: "is_one_of", value: ["HIGH", "LOW"] }],
    };
    renderWith(<Harness initial={initial} onGroup={() => undefined} />);

    expect(screen.getByText("High")).toBeDefined();
    expect(screen.getByText("Low")).toBeDefined();
  });

  it("asks for a project before it offers statuses", () => {
    const initial: ConditionGroup = { match: "all", items: [{ id: "c1", field: "task.status", op: "is", value: "done" }] };
    renderWith(<Harness initial={initial} onGroup={() => undefined} />);

    const box = valueBox(0);
    expect(box.placeholder).toBe("Choose a project in this rule first");
    expect(box.value).toBe("done");
  });

  it("offers the statuses of the project the rule names", () => {
    const initial: ConditionGroup = {
      match: "all",
      items: [
        { id: "c1", field: "task.projectId", op: "is", value: "p1" },
        { id: "c2", field: "task.status", op: "is", value: "done" },
      ],
    };
    renderWith(<Harness initial={initial} onGroup={() => undefined} />);

    expect(valueBox(1).value).toBe("Done");
  });

  it("finds the project in a nested group for a section", () => {
    const initial: ConditionGroup = {
      match: "all",
      items: [
        {
          match: "any",
          items: [{ id: "c1", field: "task.projectId", op: "is", value: "p2" }],
        },
        { id: "c2", field: "task.sectionId", op: "is", value: "s1" },
      ],
    };
    renderWith(<Harness initial={initial} onGroup={() => undefined} />);

    expect(valueBox(1).value).toBe("Shipped");
  });
});

describe("ConditionEditor focus after Add condition (UI-D10b)", () => {
  it("moves the focus to the new condition's field", () => {
    renderWith(<Harness initial={{ match: "all", items: [] }} onGroup={() => undefined} />);

    fireEvent.click(screen.getByRole("button", { name: "Add condition" }));

    expect(document.activeElement).toBe(screen.getByRole("combobox", { name: "Condition 1 field" }));
  });
});
