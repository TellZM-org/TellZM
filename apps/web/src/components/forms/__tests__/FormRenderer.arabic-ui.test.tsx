// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FormFieldDef, FormLayoutBlock } from "@axon/shared-types";
import { FormRenderer } from "../FormRenderer";

afterEach(() => cleanup());

describe("FormRenderer Arabic UI", () => {
  it("shows Arabic navigation and submit labels when AR is selected", () => {
    const fields: FormFieldDef[] = [
      { key: "a", type: "text", label: "A", required: false, position: 0 } as FormFieldDef,
      { key: "b", type: "text", label: "B", required: false, position: 2 } as FormFieldDef,
    ];
    const layout: FormLayoutBlock[] = [
      { id: "pb", type: "pagebreak", position: 1, label: "Page 2" },
    ];
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <FormRenderer
          fields={fields}
          layout={layout}
          settings={{ submitLabel: "Submit", defaultLanguage: "ar" }}
          onSubmit={vi.fn().mockResolvedValue(undefined)}
        />
      </QueryClientProvider>,
    );

    expect(screen.getByRole("button", { name: /التالي/i })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /التالي/i }));
    expect(screen.getByRole("button", { name: /رجوع/i })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /إرسال/i })).toBeInTheDocument();
  });

  it("keeps the words the author wrote for the button and the thanks", async () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FormRenderer
          fields={[{ key: "a", type: "text", label: "A", required: false } as FormFieldDef]}
          layout={[]}
          settings={{ submitLabel: "سجّل الآن", successMessage: "نرد خلال يومين", defaultLanguage: "ar" }}
          onSubmit={vi.fn().mockResolvedValue(undefined)}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "سجّل الآن" }));
    expect(await screen.findByText("نرد خلال يومين")).toBeInTheDocument();
  });

  it("shows a choice and a checklist in Arabic when the visitor changes the language", () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <FormRenderer
          fields={[
            { key: "pick", type: "select", label: "Choice", required: false, options: ["A"] } as FormFieldDef,
            { key: "steps", type: "steps", label: "Steps", required: false, stepsConfig: { defaultCount: 1 } } as FormFieldDef,
          ]}
          layout={[]}
          settings={{ defaultLanguage: "en" }}
          onSubmit={vi.fn().mockResolvedValue(undefined)}
        />
      </QueryClientProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "AR" }));
    expect(screen.getByRole("combobox")).toHaveTextContent("اختر...");
    expect(screen.getByPlaceholderText("الخطوة 1")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "إضافة خطوة" })).toBeInTheDocument();
  });
});
