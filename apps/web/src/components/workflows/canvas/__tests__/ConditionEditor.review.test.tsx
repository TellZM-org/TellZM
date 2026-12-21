import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ReactElement } from "react";
import { workflowV2 } from "@axon/shared-types";
import { ConditionEditor, shapeOf } from "../ConditionEditor";

// Delta 14a, point 8: the value input follows the operator, a cleared number stores null (never
// 0), a list draft never outlives its list, and the operator-to-shape mapping matches the catalogue.
// The Combobox and the member picker read React Query, so every render gets a client.

vi.mock("../../settings/pickers", () => {
  const kinds = ["member", "members"];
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

/** The editor inside the client the app always provides; retries are off so a failure shows at once. */
function wrap(ui: ReactElement): ReactElement {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{ui}</QueryClientProvider>;
}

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

type Group = workflowV2.ConditionGroup;

function groupOf(field: string, op: workflowV2.ConditionOperator, value: workflowV2.ConditionValue): Group {
  return { match: "all", items: [{ id: "c1", field, op, value }] };
}

const NUMBER_FIELDS: workflowV2.ConditionFieldDescriptor[] = [{ path: "task.estimate", label: "Estimate", kind: "number" }];
const LIST_FIELDS: workflowV2.ConditionFieldDescriptor[] = [{ path: "task.tags", label: "Tags", kind: "list" }];

describe("operator to value shape (point 8)", () => {
  it("gives each operator the shape the catalogue asks for", () => {
    for (const kind of Object.keys(workflowV2.OPERATORS_BY_KIND) as workflowV2.ConditionFieldKind[]) {
      for (const op of workflowV2.OPERATORS_BY_KIND[kind]) {
        const takesNoValue = workflowV2.NO_VALUE_OPERATORS.includes(op);
        expect(shapeOf(kind, op) === "none").toBe(takesNoValue);
      }
    }
  });

  it("pins the shapes the inputs depend on", () => {
    expect(shapeOf("number", "between")).toBe("numberRange");
    expect(shapeOf("number", "greater_than")).toBe("number");
    expect(shapeOf("date", "within_next_days")).toBe("days");
    expect(shapeOf("date", "between")).toBe("dayRange");
    expect(shapeOf("text", "matches_pattern")).toBe("pattern");
    expect(shapeOf("choice", "is_one_of")).toBe("list");
    expect(shapeOf("list", "contains_any")).toBe("list");
  });
});

describe("clearing a number (point 8)", () => {
  it("stores null when a single number box is cleared, not 0", () => {
    const onChange = vi.fn();
    render(wrap(<ConditionEditor group={groupOf("task.estimate", "greater_than", 5)} fields={NUMBER_FIELDS} label="Rule" onChange={onChange} />));
    fireEvent.change(screen.getByLabelText("Value"), { target: { value: "" } });
    const next = onChange.mock.calls[0]?.[0] as Group | undefined;
    expect(next?.items[0]).toMatchObject({ value: null });
  });

  it("does not store 0 for a cleared slot of a range", () => {
    const onChange = vi.fn();
    render(wrap(<ConditionEditor group={groupOf("task.estimate", "between", [1, 9])} fields={NUMBER_FIELDS} label="Rule" onChange={onChange} />));
    fireEvent.change(screen.getByLabelText("From"), { target: { value: "" } });
    const next = onChange.mock.calls[0]?.[0] as Group | undefined;
    expect(next?.items[0]).toMatchObject({ value: ["", 9] });
  });
});

describe("the list draft (point 8)", () => {
  it("starts again when the operator changes the value's shape", () => {
    const { rerender } = render(
      wrap(<ConditionEditor group={groupOf("task.tags", "contains_any", ["a", "b"])} fields={LIST_FIELDS} label="Rule" onChange={() => undefined} />),
    );
    expect((screen.getByLabelText("Values") as HTMLInputElement).value).toBe("a, b");

    // "is empty" takes no value, so the list input goes away.
    rerender(wrap(<ConditionEditor group={groupOf("task.tags", "is_empty", null)} fields={LIST_FIELDS} label="Rule" onChange={() => undefined} />));
    expect(screen.queryByLabelText("Values")).toBeNull();

    // Back to a list with an empty value: the old draft must not come back.
    rerender(wrap(<ConditionEditor group={groupOf("task.tags", "contains_any", [])} fields={LIST_FIELDS} label="Rule" onChange={() => undefined} />));
    expect((screen.getByLabelText("Values") as HTMLInputElement).value).toBe("");
  });
});
