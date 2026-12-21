/**
 * T045 (spec 080, R15) — the accessible combobox: the WAI-ARIA keys, the
 * selection in a single and a multiple picker, the clear button, and the
 * loading, error and empty states of an async source.
 *
 * Keys are sent with fireEvent: `@testing-library/user-event` is not installed
 * in this app, and the rest of its tests use fireEvent too.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { useState } from "react";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Combobox } from "../Combobox";
import type { ComboboxOption } from "../Combobox";

// Radix's popper observes sizes; jsdom has no ResizeObserver.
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

afterEach(() => {
  cleanup();
});

function renderWithClient(ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{ui}</QueryClientProvider>);
}

const STATUSES: ComboboxOption[] = [
  { value: "todo", label: "To Do" },
  { value: "in_progress", label: "In Progress" },
  { value: "done", label: "Done" },
];

describe("Combobox — keys on static options", () => {
  it("ArrowDown opens the labelled list and makes the first option the active one", () => {
    renderWithClient(<Combobox label="Status" options={STATUSES} value={null} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Status" });
    expect(input.getAttribute("aria-expanded")).toBe("false");

    fireEvent.keyDown(input, { key: "ArrowDown" });

    const list = screen.getByRole("listbox", { name: "Status" });
    expect(screen.getByRole("dialog", { name: "Status options" })).toBeTruthy();
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(input.getAttribute("aria-controls")).toBe(list.id);
    const options = within(list).getAllByRole("option");
    expect(options.map((o) => o.textContent)).toEqual(["To Do", "In Progress", "Done"]);
    expect(input.getAttribute("aria-activedescendant")).toBe(options[0]?.id);
  });

  it("ArrowDown and ArrowUp move the active option, wrapping", () => {
    renderWithClient(<Combobox label="Status" options={STATUSES} value={null} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Status" });
    const optionIds = () => within(screen.getByRole("listbox", { name: "Status" })).getAllByRole("option").map((o) => o.id);
    const activeId = () => input.getAttribute("aria-activedescendant");

    fireEvent.keyDown(input, { key: "ArrowDown" }); // opens, active 0
    fireEvent.keyDown(input, { key: "ArrowDown" }); // active 1
    expect(activeId()).toBe(optionIds()[1]);
    fireEvent.keyDown(input, { key: "ArrowDown" }); // active 2
    fireEvent.keyDown(input, { key: "ArrowDown" }); // wraps to 0
    expect(activeId()).toBe(optionIds()[0]);
    fireEvent.keyDown(input, { key: "ArrowUp" }); // wraps to 2
    expect(activeId()).toBe(optionIds()[2]);
  });

  it("Home and End are left to the text caret: the picker does not take them", () => {
    renderWithClient(<Combobox label="Status" options={STATUSES} value={null} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Status" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" }); // active 1

    // fireEvent returns false when the handler called preventDefault.
    expect(fireEvent.keyDown(input, { key: "Home" })).toBe(true);
    expect(fireEvent.keyDown(input, { key: "End" })).toBe(true);
    expect(input.getAttribute("aria-activedescendant")).toBe(
      within(screen.getByRole("listbox", { name: "Status" })).getAllByRole("option")[1]?.id,
    );
  });

  it("Enter chooses the active option, reports it and closes a single picker", () => {
    const onChange = vi.fn();
    renderWithClient(<Combobox label="Status" options={STATUSES} value={null} onChange={onChange} />);
    const input = screen.getByRole("combobox", { name: "Status" });

    fireEvent.keyDown(input, { key: "ArrowDown" });
    fireEvent.keyDown(input, { key: "ArrowDown" }); // the second option
    fireEvent.keyDown(input, { key: "Enter" });

    expect(onChange).toHaveBeenCalledWith("in_progress");
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("listbox", { name: "Status" })).toBeNull();
  });

  it("Escape in the input closes the list and keeps the focus there, having first been elsewhere", () => {
    renderWithClient(
      <>
        <button type="button">Elsewhere</button>
        <Combobox label="Status" options={STATUSES} value={null} onChange={() => {}} />
      </>,
    );
    const input = screen.getByRole("combobox", { name: "Status" });
    const elsewhere = screen.getByRole("button", { name: "Elsewhere" });
    act(() => elsewhere.focus());
    expect(document.activeElement).toBe(elsewhere);

    act(() => input.focus());
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("listbox", { name: "Status" })).toBeTruthy();
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: "Escape" });

    expect(screen.queryByRole("listbox", { name: "Status" })).toBeNull();
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(document.activeElement).toBe(input);
  });

  it("Tab closes the list", () => {
    renderWithClient(<Combobox label="Status" options={STATUSES} value={null} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Status" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("listbox", { name: "Status" })).toBeTruthy();

    fireEvent.keyDown(input, { key: "Tab" });

    expect(screen.queryByRole("listbox", { name: "Status" })).toBeNull();
  });

  it("typing filters the options, and says so when nothing matches", () => {
    renderWithClient(
      <Combobox label="Status" options={STATUSES} value={null} onChange={() => {}} emptyText="Nothing matches" />,
    );
    const input = screen.getByRole("combobox", { name: "Status" });

    fireEvent.change(input, { target: { value: "prog" } });
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["In Progress"]);

    fireEvent.change(input, { target: { value: "zzz" } });
    expect(screen.queryAllByRole("option")).toHaveLength(0);
    expect(screen.getByRole("status").textContent).toBe("Nothing matches");
  });

  it("a clearable single picker shows a clear button and reports null", () => {
    const onChange = vi.fn();
    renderWithClient(
      <Combobox label="Status" options={STATUSES} value="todo" onChange={onChange} clearable />,
    );
    const input = screen.getByRole("combobox", { name: "Status" }) as HTMLInputElement;
    expect(input.value).toBe("To Do");

    fireEvent.click(screen.getByRole("button", { name: "Clear Status" }));

    expect(onChange).toHaveBeenCalledWith(null);
  });

  it("no clear button without the clearable prop", () => {
    renderWithClient(<Combobox label="Status" options={STATUSES} value="todo" onChange={() => {}} />);
    expect(screen.queryByRole("button", { name: "Clear Status" })).toBeNull();
  });
});

describe("Combobox — async source", () => {
  it("shows a loading state while the options load, then the options", async () => {
    let resolve: (options: ComboboxOption[]) => void = () => {};
    const loadOptions = vi.fn(
      () =>
        new Promise<ComboboxOption[]>((done) => {
          resolve = done;
        }),
    );
    renderWithClient(<Combobox label="Owner" loadOptions={loadOptions} value={null} onChange={() => {}} />);

    fireEvent.keyDown(screen.getByRole("combobox", { name: "Owner" }), { key: "ArrowDown" });
    expect(await screen.findByText("Loading…")).toBeTruthy();

    await act(async () => {
      resolve([{ value: "u1", label: "Ada" }]);
    });
    expect(await screen.findByRole("option", { name: "Ada" })).toBeTruthy();
    expect(loadOptions).toHaveBeenCalledWith("");
  });

  it("shows the error with a Retry that loads again", async () => {
    let calls = 0;
    const loadOptions = vi.fn(async (): Promise<ComboboxOption[]> => {
      calls += 1;
      if (calls === 1) throw new Error("network down");
      return [{ value: "u1", label: "Ada" }];
    });
    renderWithClient(
      <Combobox label="Owner" loadOptions={loadOptions} value={null} onChange={() => {}} errorText="Owners did not load." />,
    );

    fireEvent.keyDown(screen.getByRole("combobox", { name: "Owner" }), { key: "ArrowDown" });
    expect(await screen.findByText("Owners did not load.")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Retry" }));

    expect(await screen.findByRole("option", { name: "Ada" })).toBeTruthy();
    expect(loadOptions).toHaveBeenCalledTimes(2);
  });

  it("Escape pressed on the Retry button closes the list and returns the focus to the input", async () => {
    const loadOptions = vi.fn(async (): Promise<ComboboxOption[]> => {
      throw new Error("network down");
    });
    renderWithClient(<Combobox label="Owner" loadOptions={loadOptions} value={null} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Owner" });
    act(() => input.focus());
    fireEvent.keyDown(input, { key: "ArrowDown" });

    const retry = await screen.findByRole("button", { name: "Retry" });
    act(() => retry.focus());
    expect(document.activeElement).toBe(retry);

    fireEvent.keyDown(retry, { key: "Escape" });

    expect(screen.queryByRole("listbox", { name: "Owner" })).toBeNull();
    expect(document.activeElement).toBe(input);
  });

  it("shows the empty text when the source returns nothing", async () => {
    const loadOptions = vi.fn(async (): Promise<ComboboxOption[]> => []);
    renderWithClient(
      <Combobox label="Owner" loadOptions={loadOptions} value={null} onChange={() => {}} emptyText="Nobody to pick" />,
    );

    fireEvent.keyDown(screen.getByRole("combobox", { name: "Owner" }), { key: "ArrowDown" });

    expect(await screen.findByText("Nobody to pick")).toBeTruthy();
  });

  it("asks the source with the typed text after a pause, once for the burst of typing", async () => {
    const loadOptions = vi.fn(async (query: string): Promise<ComboboxOption[]> =>
      query === "" ? [] : [{ value: "x", label: `Match ${query}` }],
    );
    renderWithClient(<Combobox label="Owner" loadOptions={loadOptions} value={null} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Owner" });

    fireEvent.change(input, { target: { value: "a" } });
    fireEvent.change(input, { target: { value: "ab" } });

    expect(await screen.findByRole("option", { name: "Match ab" })).toBeTruthy();
    const asked = loadOptions.mock.calls.map((call) => call[0]);
    expect(asked).toContain("ab");
    expect(asked).not.toContain("a");
  });

  it("closing the list cancels a pending query: the typed text is never asked", async () => {
    const loadOptions = vi.fn(async (_query: string): Promise<ComboboxOption[]> => []);
    renderWithClient(<Combobox label="Owner" loadOptions={loadOptions} value={null} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Owner" });

    fireEvent.change(input, { target: { value: "a" } });
    fireEvent.keyDown(input, { key: "Escape" });
    await new Promise((done) => setTimeout(done, 260));

    expect(loadOptions.mock.calls.map((call) => call[0])).not.toContain("a");
  });

  it("keeps the previous list on screen while a new query loads, so the active option still exists", async () => {
    const loadOptions = vi.fn((query: string): Promise<ComboboxOption[]> =>
      query === "" ? Promise.resolve([{ value: "a1", label: "Ada" }]) : new Promise<ComboboxOption[]>(() => {}),
    );
    renderWithClient(<Combobox label="Owner" loadOptions={loadOptions} value={null} onChange={() => {}} />);
    const input = screen.getByRole("combobox", { name: "Owner" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(await screen.findByRole("option", { name: "Ada" })).toBeTruthy();

    fireEvent.change(input, { target: { value: "ab" } });
    await waitFor(() => expect(loadOptions).toHaveBeenCalledWith("ab"));

    expect(screen.getByRole("option", { name: "Ada" })).toBeTruthy();
    const active = input.getAttribute("aria-activedescendant");
    expect(active).not.toBeNull();
    expect(active === null ? null : document.getElementById(active)).not.toBeNull();
  });

  it("shows the saved option's label until the options load", () => {
    const loadOptions = vi.fn((): Promise<ComboboxOption[]> => new Promise<ComboboxOption[]>(() => {}));
    renderWithClient(
      <Combobox label="Owner" loadOptions={loadOptions} value="u1" onChange={() => {}} selectedLabel="Ada Lovelace" />,
    );

    expect((screen.getByRole("combobox", { name: "Owner" }) as HTMLInputElement).value).toBe("Ada Lovelace");
  });
});

describe("Combobox — multiple selection", () => {
  function Controlled() {
    const [value, setValue] = useState<string[]>([]);
    return <Combobox label="Labels" multiple value={value} onChange={setValue} options={STATUSES} />;
  }

  it("each Enter toggles an option and keeps the list open; a chip removes one", () => {
    renderWithClient(<Controlled />);
    const input = screen.getByRole("combobox", { name: "Labels" });

    fireEvent.keyDown(input, { key: "ArrowDown" }); // open on "To Do"
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("listbox", { name: "Labels" }).getAttribute("aria-multiselectable")).toBe("true");
    expect(screen.getByRole("button", { name: "Remove To Do" })).toBeTruthy();
    expect(screen.getByRole("listbox", { name: "Labels" })).toBeTruthy();

    fireEvent.keyDown(input, { key: "ArrowDown" }); // "In Progress"
    fireEvent.keyDown(input, { key: "Enter" });
    expect(screen.getByRole("button", { name: "Remove In Progress" })).toBeTruthy();
    expect(screen.getByRole("listbox", { name: "Labels" })).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Remove To Do" }));
    expect(screen.queryByRole("button", { name: "Remove To Do" })).toBeNull();
    expect(screen.getByRole("button", { name: "Remove In Progress" })).toBeTruthy();
  });
});
