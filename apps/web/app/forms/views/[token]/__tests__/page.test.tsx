// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({ useParams: () => ({ token: "t1" }) }));

import PublicFormPage from "../page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it("lets a visitor choose a record of another table", async () => {
  const form = {
    view: { name: "Orders" },
    form: { fields: [{ id: "f1", name: "Customer", type: "relation", config: { type: "relation", cardinality: "single" }, required: false }] },
  };
  const asked: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (address: string) => {
    asked.push(address);
    const data = address.includes("/relations/") ? { results: [{ id: "r1", name: "Green Garden" }] } : form;
    return { ok: true, status: 200, json: async () => ({ success: true, data }) };
  }));
  render(<PublicFormPage />);
  expect(await screen.findByText("Customer")).toBeInTheDocument();
  fireEvent.click(screen.getByRole("button", { name: /pick a record/ }));
  fireEvent.change(await screen.findByPlaceholderText("Search records"), { target: { value: "gre" } });
  fireEvent.click(await screen.findByRole("button", { name: "Green Garden" }));
  fireEvent.mouseDown(document.body);
  const chosen = await screen.findByText("Green Garden");
  expect(chosen).not.toHaveClass("line-through");
  expect(asked.some((address) => address.includes("/forms/views/t1/relations/f1?q=gre"))).toBe(true);
});
