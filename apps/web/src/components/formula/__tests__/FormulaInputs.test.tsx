import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { FormulaInputs } from "../FormulaInputs";

vi.mock("../../../hooks/useFormulas", () => ({
  useFormula: () => ({
    data: {
      declaredInputs: [
        { key: "name", type: "string", label: "Your name", required: true },
        { key: "amount", type: "number" },
        { key: "cities", type: "array" },
      ],
    },
  }),
}));

function leave(label: string, text: string) {
  const field = screen.getByLabelText(new RegExp(label));
  fireEvent.change(field, { target: { value: text } });
  fireEvent.blur(field);
}

afterEach(cleanup);

describe("values a page gives to a formula", () => {
  it("stores each value under its input, with the input's type", () => {
    const onChange = vi.fn();
    render(<FormulaInputs formulaId="f" values={{ kept: 1 }} onChange={onChange} />);
    leave("Your name", "Sara");
    leave("amount", "12.5");
    leave("cities", '["Riyadh"]');
    expect(onChange.mock.calls.map(([values]) => values)).toEqual([
      { kept: 1, name: "Sara" },
      { kept: 1, amount: 12.5 },
      { kept: 1, cities: ["Riyadh"] },
    ]);
  });

  it("an emptied field removes its value, an unchanged one saves nothing", () => {
    const onChange = vi.fn();
    render(<FormulaInputs formulaId="f" values={{ name: "Sara", amount: 3 }} onChange={onChange} />);
    leave("amount", "3");
    expect(onChange).not.toHaveBeenCalled();
    leave("Your name", "");
    expect(onChange).toHaveBeenCalledWith({ amount: 3 });
  });

  it("a list that cannot be read is not stored and says so", () => {
    const onChange = vi.fn();
    render(<FormulaInputs formulaId="f" values={{}} onChange={onChange} />);
    leave("cities", "Riyadh, Jeddah");
    expect(screen.getByRole("alert")).toHaveTextContent("Write a list");
    expect(onChange).not.toHaveBeenCalled();
  });
});
