/**
 * Platform form renderer — radio display, maxSelect cap, draft persistence.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { FormFieldDef } from "@axon/shared-types";
import { FormRenderer } from "../FormRenderer";

function renderForm(
  fields: FormFieldDef[],
  props?: {
    draftKey?: string;
    allowClear?: boolean;
    onSubmit?: (values: Record<string, unknown>) => Promise<void>;
  },
) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const onSubmit = props?.onSubmit ?? vi.fn().mockResolvedValue(undefined);
  const result = render(
    <QueryClientProvider client={queryClient}>
      <FormRenderer
        fields={fields}
        layout={[]}
        settings={{ submitLabel: "Submit" }}
        draftKey={props?.draftKey}
        allowClear={props?.allowClear}
        onSubmit={onSubmit}
      />
    </QueryClientProvider>,
  );
  return { ...result, onSubmit };
}

const radioField: FormFieldDef = {
  key: "color",
  type: "select",
  label: "Favorite color",
  required: false,
  display: "radio",
  options: ["Red", "Green", "Blue"],
};

const multiField: FormFieldDef = {
  key: "tags",
  type: "multi_select",
  label: "Tags",
  required: false,
  maxSelect: 2,
  options: ["A", "B", "C"],
};

beforeEach(() => {
  localStorage.clear();
});

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe("FormRenderer enhancements", () => {
  it("renders radio inputs when select display is radio", () => {
    renderForm([radioField]);
    const radios = screen.getAllByRole("radio");
    expect(radios).toHaveLength(3);
    expect(screen.queryByRole("combobox")).toBeNull();
  });

  it("disables unchecked multi_select options when maxSelect cap is reached", () => {
    renderForm([multiField]);
    const checkboxes = screen.getAllByRole("checkbox");
    expect(checkboxes).toHaveLength(3);
    fireEvent.click(checkboxes[0]!);
    fireEvent.click(checkboxes[1]!);
    expect(checkboxes[2]).toBeDisabled();
    expect(screen.getByText("Choose up to 2")).toBeTruthy();
  });

  it("persists and restores draft values via draftKey", async () => {
    const draftKey = "test-draft";
    const { unmount } = renderForm([radioField], { draftKey });
    fireEvent.click(screen.getByLabelText("Red"));
    await waitFor(() => {
      expect(localStorage.getItem(`axon.formdraft.${draftKey}`)).toBeTruthy();
    });
    unmount();

    renderForm([radioField], { draftKey });
    expect(screen.getByText("Draft restored")).toBeTruthy();
    const red = screen.getByLabelText("Red") as HTMLInputElement;
    expect(red.checked).toBe(true);
  });

  it("shows Arabic option labels but submits the English value (optionsAr)", async () => {
    const bilingual: FormFieldDef = {
      key: "color", type: "select", label: "Color", labelAr: "اللون", required: false,
      display: "radio", options: ["Red", "Green", "Blue"], optionsAr: ["أحمر", "أخضر", "أزرق"],
    };
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderForm([bilingual], { onSubmit });
    // English by default.
    expect(screen.getByLabelText("Green")).toBeTruthy();
    // Toggle to Arabic — labels switch.
    fireEvent.click(screen.getByRole("button", { name: "AR" }));
    const green = screen.getByLabelText("أخضر");
    expect(green).toBeTruthy();
    fireEvent.click(green);
    fireEvent.click(screen.getByRole("button", { name: "إرسال" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
      // The submitted value is the English option, not the Arabic label.
      expect((onSubmit.mock.calls[0]![0] as Record<string, unknown>).color).toBe("Green");
    });
  });

  it("dropdown (select) shows Arabic option labels but submits the English value (optionsAr)", async () => {
    const f: FormFieldDef = {
      key: "size", type: "select", label: "Size", labelAr: "الحجم", required: false,
      options: ["Small", "Large"], optionsAr: ["صغير", "كبير"],
    };
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderForm([f], { onSubmit });
    // Renders as a dropdown (combobox), not radios.
    const combo = screen.getByRole("combobox") as HTMLSelectElement;
    fireEvent.click(screen.getByRole("button", { name: "AR" }));
    // Option text is Arabic...
    expect(screen.getByRole("option", { name: "كبير" })).toBeTruthy();
    // ...but the value stays the English option.
    fireEvent.change(combo, { target: { value: "Large" } });
    fireEvent.click(screen.getByRole("button", { name: "إرسال" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
      expect((onSubmit.mock.calls[0]![0] as Record<string, unknown>).size).toBe("Large");
    });
  });

  it("multi_select shows Arabic option labels but submits English values (optionsAr)", async () => {
    const f: FormFieldDef = {
      key: "tags", type: "multi_select", label: "Tags", labelAr: "الوسوم", required: false,
      options: ["A", "B", "C"], optionsAr: ["أ", "ب", "ج"],
    };
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderForm([f], { onSubmit });
    fireEvent.click(screen.getByRole("button", { name: "AR" }));
    // Arabic label shown; toggling it stores the English value.
    fireEvent.click(screen.getByLabelText("ب"));
    fireEvent.click(screen.getByRole("button", { name: "إرسال" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
      expect((onSubmit.mock.calls[0]![0] as Record<string, unknown>).tags).toEqual(["B"]);
    });
  });

  it("renders object-shaped options {value,label,labelAr} without crashing (ar) and submits the value", async () => {
    // forms_create_from_schema stores static options as objects; the renderer
    // must tolerate this shape (the old string[]-only code threw "Objects are
    // not valid as a React child" and 500'd the whole public form page).
    const f = {
      key: "strategy", type: "select", label: "Strategy", required: false,
      options: [
        { value: "Full catalog", label: "Full catalog", labelAr: "كامل الكتالوج" },
        { value: "Curated", label: "Curated", labelAr: "مجموعة مختارة" },
      ],
    } as unknown as FormFieldDef;
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderForm([f], { onSubmit });
    fireEvent.click(screen.getByRole("button", { name: "AR" }));
    // Arabic option label renders (object shape handled); value stays English.
    expect(screen.getByRole("option", { name: "مجموعة مختارة" })).toBeTruthy();
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "Curated" } });
    fireEvent.click(screen.getByRole("button", { name: "إرسال" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
      expect((onSubmit.mock.calls[0]![0] as Record<string, unknown>).strategy).toBe("Curated");
    });
  });

  it("clears draft from localStorage after successful submit", async () => {
    const draftKey = "submit-draft";
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    renderForm([radioField], { draftKey, onSubmit });
    fireEvent.click(screen.getByLabelText("Green"));
    await waitFor(() => {
      expect(localStorage.getItem(`axon.formdraft.${draftKey}`)).toBeTruthy();
    });
    fireEvent.click(screen.getByRole("button", { name: "Submit" }));
    await waitFor(() => {
      expect(onSubmit).toHaveBeenCalled();
      expect(localStorage.getItem(`axon.formdraft.${draftKey}`)).toBeNull();
    });
  });
});
