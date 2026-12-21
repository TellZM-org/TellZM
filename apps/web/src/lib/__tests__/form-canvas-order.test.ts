import { describe, expect, it } from "vitest";
import type { FormFieldDef, FormLayoutBlock } from "@axon/shared-types";
import { buildFormPagesFromCanvas, sortFormCanvasItems } from "../form-canvas-order";

describe("form canvas order", () => {
  it("interleaves fields and layout blocks by position (no gap grouping)", () => {
    const fields: FormFieldDef[] = [
      { key: "a", type: "text", label: "A", required: false, position: 0 } as FormFieldDef,
      { key: "b", type: "text", label: "B", required: false, position: 20 } as FormFieldDef,
      { key: "c", type: "text", label: "C", required: false, position: 40 } as FormFieldDef,
    ];
    const layout: FormLayoutBlock[] = [
      { id: "d1", type: "divider", position: 10, label: "Between" },
    ];
    const items = sortFormCanvasItems(fields, layout);
    expect(items.map((i) => (i.kind === "field" ? i.field.key : i.block.type))).toEqual([
      "a",
      "divider",
      "b",
      "c",
    ]);
  });

  it("does not duplicate unsectioned fields inside every section", () => {
    const fields: FormFieldDef[] = [
      { key: "in_section", type: "text", label: "Inside", required: false, sectionId: "sec1", position: 1 } as FormFieldDef,
      { key: "loose", type: "text", label: "Loose", required: false, position: 2 } as FormFieldDef,
    ];
    const layout: FormLayoutBlock[] = [
      { id: "sec1", type: "section", position: 0, label: "Section", slug: "section" },
    ];
    const pages = buildFormPagesFromCanvas(fields, layout);
    const section = pages[0]!.sections.find((s) => s.block?.id === "sec1");
    expect(section?.fields.map((f) => f.key)).toEqual(["in_section"]);
    const unsectioned = pages[0]!.sections.find((s) => s.block === null);
    expect(unsectioned?.fields.map((f) => f.key)).toEqual(["loose"]);
  });

  it("buildFormPagesFromCanvas preserves builder field order on one page", () => {
    const fields: FormFieldDef[] = [
      { key: "first", type: "text", label: "1", required: false, position: 0 } as FormFieldDef,
      { key: "second", type: "text", label: "2", required: false, position: 5 } as FormFieldDef,
      { key: "third", type: "text", label: "3", required: false, position: 50 } as FormFieldDef,
    ];
    const layout: FormLayoutBlock[] = [
      { id: "mid", type: "divider", position: 10, label: "" },
    ];
    const pages = buildFormPagesFromCanvas(fields, layout);
    const keys = pages[0]!.sections.flatMap((s) => s.fields.map((f) => f.key));
    expect(keys).toEqual(["first", "second", "third"]);
  });
});