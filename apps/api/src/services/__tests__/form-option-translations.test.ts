// Dual-language STATIC option labels via the translation tools + in-place field
// update. Coverage/export/import treat each option as its own translatable unit
// keyed `{field.key, "optionsAr[i]"}`; the submitted value stays the English
// option, so only the label is translated.
import { describe, it, expect, beforeEach } from "vitest";
import type { Prisma } from "@prisma/client";
import { prisma, resetDb } from "../../__tests__/setup.js";
import { getTranslationCoverage, bulkImportTranslations, exportTranslations } from "../form-elements.service.js";
import { updateField } from "../form.service.js";

const EMPTY = {} as Prisma.InputJsonValue;
const rnd = () => Math.random().toString(36).slice(2, 10);

async function seedSelectForm(optionsAr?: string[]) {
  const user = await prisma.user.create({
    data: { clerkId: `c_${rnd()}`, email: `t${rnd()}@local`, name: "Owner", updatedAt: new Date() },
  });
  const company = await prisma.company.create({ data: { name: "Co", slug: `co-${rnd()}` } });
  const ws = await prisma.workspace.create({
    data: { name: "WS", slug: `ws-${rnd()}`, companyId: company.id, updatedAt: new Date() },
  });
  const table = await prisma.baseTable.create({
    data: { workspaceId: ws.id, name: "backing", createdById: user.id, updatedAt: new Date() },
  });
  const colField = await prisma.baseField.create({
    data: { tableId: table.id, name: "Color", type: "single_select", config: { options: ["Red", "Green", "Blue"] } as Prisma.InputJsonValue, position: 0, isPrimary: true },
  });
  const form = await prisma.form.create({
    data: {
      workspaceId: ws.id, slug: `form-${rnd()}`, name: "Colors", status: "draft", tableId: table.id,
      fields: [{
        key: "color", type: "select", label: "Color", labelAr: "اللون", required: false,
        options: ["Red", "Green", "Blue"], ...(optionsAr ? { optionsAr } : {}),
      }] as Prisma.InputJsonValue,
      fieldMappings: [{ formFieldKey: "color", targetFieldId: colField.id }] as Prisma.InputJsonValue,
      layout: [] as Prisma.InputJsonValue, settings: EMPTY, createdById: user.id, updatedAt: new Date(),
    },
  });
  return { formId: form.id };
}

async function loadOptionsAr(formId: string): Promise<string[] | undefined> {
  const form = await prisma.form.findUniqueOrThrow({ where: { id: formId } });
  const fields = form.fields as Array<{ key: string; optionsAr?: string[] }>;
  return fields.find(f => f.key === "color")?.optionsAr;
}

describe("static option label translations", () => {
  beforeEach(async () => { await resetDb(); });

  it("coverage reports each untranslated option as optionsAr[i]", async () => {
    const { formId } = await seedSelectForm(["أحمر"]); // only index 0 translated
    const r = await getTranslationCoverage(prisma, formId);
    expect("data" in r).toBe(true);
    if (!("data" in r)) return;
    const opt = r.data.missing.filter(m => m.type === "option_label");
    expect(opt.map(m => m.field).sort()).toEqual(["optionsAr[1]", "optionsAr[2]"]);
    expect(opt.every(m => m.key === "color")).toBe(true);
  });

  it("export lists every option with its English source and current Arabic", async () => {
    const { formId } = await seedSelectForm(["أحمر"]);
    const r = await exportTranslations(prisma, formId);
    if (!("data" in r)) throw new Error("export failed");
    const opts = r.data.translations.filter(t => t.field.startsWith("optionsAr["));
    expect(opts).toEqual([
      { key: "color", field: "optionsAr[0]", en: "Red", ar: "أحمر" },
      { key: "color", field: "optionsAr[1]", en: "Green", ar: "" },
      { key: "color", field: "optionsAr[2]", en: "Blue", ar: "" },
    ]);
  });

  it("bulk import writes an indexed option label into the array", async () => {
    const { formId } = await seedSelectForm(["أحمر"]);
    const r = await bulkImportTranslations(prisma, formId, [
      { key: "color", field: "optionsAr[1]", value: "أخضر" },
    ]);
    if (!("data" in r)) throw new Error("import failed");
    expect(r.data.imported).toBe(1);
    expect(await loadOptionsAr(formId)).toEqual(["أحمر", "أخضر"]);
  });

  it("updateField replaces optionsAr in place", async () => {
    const { formId } = await seedSelectForm();
    const r = await updateField(prisma, formId, "color", { optionsAr: ["أحمر", "أخضر", "أزرق"] } as any);
    if (!("data" in r)) throw new Error("updateField failed");
    expect(await loadOptionsAr(formId)).toEqual(["أحمر", "أخضر", "أزرق"]);
  });
});
