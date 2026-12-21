/**
 * Feature 074 US2 — FormulaBlock embed rendering.
 */
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@testing-library/react";
import { FormulaBlock } from "../FormulaBlock";

const mutateAsync = vi.fn();

vi.mock("../../../hooks/useFormulas", () => ({
  formulaKeys: {
    detail: (id: string) => ["formulas", "detail", id],
    run: (id: string) => ["formulas", "run", id],
  },
  useFormula: (id: string | undefined) => {
    if (id === "deleted") {
      return { data: undefined, isLoading: false, error: new Error("not found") };
    }
    if (id === "draft") {
      return {
        data: {
          id: "draft",
          name: "Draft formula",
          status: "draft",
          currentVersion: 1,
        },
        isLoading: false,
        error: null,
      };
    }
    return {
      data: {
        id: "pub1",
        name: "Greeting",
        status: "published",
        currentVersion: 1,
      },
      isLoading: false,
      error: null,
    };
  },
  useRunFormula: () => ({
    mutateAsync,
    isPending: false,
  }),
}));

vi.mock("../../../lib/socket", () => ({
  useSocketEvent: () => {},
}));

vi.mock("@tanstack/react-query", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@tanstack/react-query")>();
  return {
    ...actual,
    useQueryClient: () => ({ invalidateQueries: vi.fn() }),
  };
});

afterEach(() => {
  cleanup();
  mutateAsync.mockReset();
});

describe("FormulaBlock", () => {
  it("renders bound output for a published formula", async () => {
    mutateAsync.mockResolvedValue({ output: "Hello Ada" });

    render(<FormulaBlock formulaId="pub1" bindings={{ name: "Ada" }} />);

    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith({ variables: { name: "Ada" } });
    });

    await waitFor(() => {
      expect(screen.getByTestId("formula-block-output")).toHaveTextContent("Hello Ada");
    });
  });

  it("degrades gracefully when formula is deleted", () => {
    render(<FormulaBlock formulaId="deleted" bindings={{ name: "x" }} />);
    expect(screen.getByTestId("formula-block-unavailable")).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("shows unpublished placeholder for draft formulas", () => {
    render(<FormulaBlock formulaId="draft" bindings={{ name: "x" }} />);
    expect(screen.getByTestId("formula-block-unpublished")).toBeInTheDocument();
    expect(mutateAsync).not.toHaveBeenCalled();
  });

  it("shows render error when a required binding is missing at run time", async () => {
    mutateAsync.mockResolvedValue({
      error: { code: "VALIDATION_ERROR", message: 'Required variable "name" is missing' },
    });

    render(<FormulaBlock formulaId="pub1" bindings={{}} />);

    await waitFor(() => {
      expect(screen.getByTestId("formula-block-error")).toHaveTextContent("Required variable");
    });
  });
});
