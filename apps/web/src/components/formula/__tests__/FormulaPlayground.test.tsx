/**
 * Feature 074 US1 — FormulaPlayground behavior.
 *
 * Mocks usePreviewFormula so this tests client-side JSON validation, Run wiring,
 * and output/error rendering — not the HTTP layer.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { FormulaPlayground } from "../FormulaPlayground";

const mutateAsync = vi.fn();
const createMutateAsync = vi.fn();
const routerPush = vi.fn();

vi.mock("../../../hooks/useFormulas", () => ({
  usePreviewFormula: () => ({
    mutateAsync,
    isPending: false,
    isError: false,
  }),
  useCreateFormula: () => ({
    mutateAsync: createMutateAsync,
    isPending: false,
  }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: routerPush }),
}));

afterEach(() => {
  cleanup();
  mutateAsync.mockReset();
  createMutateAsync.mockReset();
  routerPush.mockReset();
});

describe("FormulaPlayground", () => {
  it("shows rendered output after a successful preview", async () => {
    mutateAsync.mockResolvedValue({
      output: "Delivery will start on Friday 19th of September, 2025 from 8:00 AM.",
    });

    render(<FormulaPlayground />);

    fireEvent.click(screen.getByRole("button", { name: /run/i }));

    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledOnce();
    });

    expect(screen.getByTestId("formula-output")).toHaveTextContent(
      "Delivery will start on Friday 19th of September, 2025 from 8:00 AM.",
    );
  });

  it("shows a readable render error from the API envelope", async () => {
    mutateAsync.mockResolvedValue({
      error: {
        code: "TEMPLATE_ERROR",
        message: "unexpected token",
        line: 3,
      },
    });

    render(<FormulaPlayground />);
    fireEvent.click(screen.getByRole("button", { name: /run/i }));

    await waitFor(() => {
      expect(screen.getByTestId("formula-render-error")).toBeInTheDocument();
    });

    expect(screen.getByText("TEMPLATE_ERROR")).toBeInTheDocument();
    expect(screen.getByText("unexpected token")).toBeInTheDocument();
    expect(screen.getByText("Line 3")).toBeInTheDocument();
  });

  it("blocks the API call when sample variables JSON is invalid", async () => {
    render(<FormulaPlayground />);

    const varsField = screen.getByLabelText(/sample variables/i);
    fireEvent.change(varsField, { target: { value: "{ not valid json" } });
    fireEvent.click(screen.getByRole("button", { name: /run/i }));

    expect(mutateAsync).not.toHaveBeenCalled();
    expect(screen.getByText(/invalid json/i)).toBeInTheDocument();
  });

  it("seeds the template editor from a saved formula", () => {
    render(
      <FormulaPlayground
        formulaId="fml_saved"
        initialTemplate="Hello {{ name }}"
        initialVariablesJson='{\n  "name": "Ada"\n}'
      />,
    );
    expect(screen.getByLabelText(/jinja template/i)).toHaveValue("Hello {{ name }}");
    const vars = screen.getByLabelText(/sample variables/i) as HTMLTextAreaElement;
    expect(vars.value).toContain('"name": "Ada"');
    expect(vars.value).not.toContain("order");
  });

  it("has no Save UI without a saveContext", () => {
    render(<FormulaPlayground />);
    expect(screen.queryByRole("button", { name: /save formula/i })).not.toBeInTheDocument();
  });

  it("saves the template as a formula and navigates to its manage page", async () => {
    createMutateAsync.mockResolvedValue({ id: "fml_123" });

    render(
      <FormulaPlayground
        saveContext={{ workspaceId: "ws_1", workspaceSlug: "acme", companySlug: null }}
      />,
    );

    fireEvent.change(screen.getByLabelText(/formula name|save as a formula/i), {
      target: { value: "Delivery note" },
    });
    fireEvent.click(screen.getByRole("button", { name: /save formula/i }));

    await waitFor(() => {
      expect(createMutateAsync).toHaveBeenCalledWith(
        expect.objectContaining({ name: "Delivery note" }),
      );
    });
    await waitFor(() => {
      expect(routerPush).toHaveBeenCalledWith("/acme/formulas/fml_123");
    });
  });

  it("blocks save with an empty name", () => {
    render(
      <FormulaPlayground
        saveContext={{ workspaceId: "ws_1", workspaceSlug: "acme", companySlug: null }}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: /save formula/i }));
    expect(createMutateAsync).not.toHaveBeenCalled();
    expect(screen.getByText(/give the formula a name/i)).toBeInTheDocument();
  });
});
