import type { FormFieldDef, FormLayoutBlock } from "@axon/shared-types";

export type FormCanvasItem =
  | { kind: "layout"; position: number; block: FormLayoutBlock }
  | { kind: "field"; position: number; field: FormFieldDef };

function fieldPosition(field: FormFieldDef, fallback: number): number {
  const p = (field as { position?: number }).position;
  return typeof p === "number" ? p : fallback;
}

/** Same ordering as FormBuilderCanvas — builder order is the source of truth. */
export function sortFormCanvasItems(fields: FormFieldDef[], layout: FormLayoutBlock[]): FormCanvasItem[] {
  const items: FormCanvasItem[] = [
    ...layout.map((block) => ({ kind: "layout" as const, position: block.position, block })),
    ...fields.map((field, i) => ({
      kind: "field" as const,
      position: fieldPosition(field, 1000 + i),
      field,
    })),
  ];
  return items.sort((a, b) => a.position - b.position);
}

export type FormPageSection = {
  block: FormLayoutBlock | null;
  fields: FormFieldDef[];
};

export type FormPage = {
  label: string;
  sections: FormPageSection[];
};

/** Builds multi-page structure for FormRenderer from canvas order (no position-gap heuristics). */
export function buildFormPagesFromCanvas(fields: FormFieldDef[], layout: FormLayoutBlock[]): FormPage[] {
  if (layout.length === 0 && fields.length === 0) {
    return [{ label: "Form", sections: [] }];
  }
  if (layout.length === 0) {
    const sorted = [...fields].sort((a, b) => fieldPosition(a, 0) - fieldPosition(b, 0));
    return [{ label: "Form", sections: [{ block: null, fields: sorted }] }];
  }

  const items = sortFormCanvasItems(fields, layout);
  const sectionNames = new Set(layout.filter((block) => block.type === "section").flatMap((block) => [block.id, block.slug]));
  const pages: FormPage[] = [];
  let currentPage: FormPage = { label: "Page 1", sections: [] };
  let pendingUnsectioned: FormFieldDef[] = [];

  const flushUnsectioned = () => {
    if (pendingUnsectioned.length === 0) return;
    currentPage.sections.push({ block: null, fields: [...pendingUnsectioned] });
    pendingUnsectioned = [];
  };

  for (const item of items) {
    if (item.kind === "field") {
      const sid = (item.field as { sectionId?: string }).sectionId;
      // A field of a section that was deleted stays in the form, where it stands.
      if (sid && sectionNames.has(sid)) continue;
      pendingUnsectioned.push(item.field);
      continue;
    }

    const block = item.block;
    flushUnsectioned();

    if (block.type === "pagebreak") {
      if (currentPage.sections.length > 0) pages.push(currentPage);
      currentPage = { label: block.label || `Page ${pages.length + 2}`, sections: [] };
      continue;
    }

    if (block.type === "section") {
      const sectionFields = fields.filter((f) => {
        const sid = (f as { sectionId?: string }).sectionId;
        return !!sid && (sid === block.id || sid === block.slug);
      });
      sectionFields.sort((a, b) => fieldPosition(a, 0) - fieldPosition(b, 0));
      currentPage.sections.push({ block, fields: sectionFields });
      continue;
    }

    currentPage.sections.push({ block, fields: [] });
  }

  flushUnsectioned();
  if (currentPage.sections.length > 0 || pages.length === 0) pages.push(currentPage);
  return pages;
}
