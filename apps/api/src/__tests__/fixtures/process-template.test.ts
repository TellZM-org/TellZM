/**
 * Fixture-integrity canary. Runs FIRST (alphabetical order means
 * fixtures/ wins) so a fixture-vs-validator drift fails here, not in
 * every downstream engine test.
 *
 * What this catches:
 *   - Someone hand-edits the sample fixture and breaks its structural shape
 *   - A new validator rule rejects the sample template (signals: fixture
 *     needs re-extract, OR the validator regressed and over-rejects)
 *   - Fixture seeder drifts from the schema (FK breakage, missing fields)
 */
import { describe, it, expect } from "vitest";
import { loadProcessFixture, seedProcessFixture } from "./process-template.js";
import { prisma } from "../setup.js";
import { validateSpec } from "../../services/form-process/template.service.js";
import type { ProcessFixture } from "./process-template.js";

type FormDef = ProcessFixture["forms"][number];
type EdgeDef = ProcessFixture["template"]["edges"][number];

describe("sample template fixture integrity", () => {
  it("loads cleanly from JSON with the expected meta + structural counts", () => {
    const fx = loadProcessFixture();
    expect(fx._meta.sourceTemplateId).toBeTruthy();
    expect(fx.template.nodes.length).toBe(7);
    expect(fx.template.edges.length).toBe(10);
    expect(fx.forms.length).toBe(7);
    // Every node must reference an extracted form
    const formIds = new Set(fx.forms.map((f: FormDef) => f.id));
    for (const n of fx.template.nodes) {
      expect(formIds.has(n["formId"] as string)).toBe(true);
    }
  });

  it("the validator accepts the template's spec without errors", async () => {
    // Seed first so cross-references (forms, master table) resolve, then
    // validate the seeded spec (which uses the remapped formIds, not the
    // fixture's prod IDs). If this fails, either the fixture drifted or
    // the validator regressed.
    const seeded = await seedProcessFixture(prisma);
    const tpl = await prisma.formProcessTemplate.findUniqueOrThrow({
      where: { id: seeded.templateId },
    });
    const errors = await validateSpec(prisma, seeded.workspaceId, {
      name: tpl.name,
      nameAr: tpl.nameAr ?? undefined,
      description: tpl.description ?? undefined,
      triggerFormRef: tpl.triggerFormRef,
      masterTableId: tpl.masterTableId,
      slaHours: tpl.slaHours,
      nodes: tpl.nodes as never,
      edges: tpl.edges as never,
      nameTemplate: tpl.nameTemplate ?? undefined,
    } as never, null);
    const hardErrors = errors.filter((e: { severity: string }) => e.severity === "error");
    expect(hardErrors).toEqual([]);
  });

  it("seedProcessFixture creates the template + 7 forms + master table", async () => {
    const seeded = await seedProcessFixture(prisma);
    expect(seeded.formByRef.size).toBe(7);
    const tpl = await prisma.formProcessTemplate.findUnique({
      where: { id: seeded.templateId },
      include: { masterTable: true },
    });
    expect(tpl?.name).toBe("Equipment Loan Request");
    expect(tpl?.masterTable.id).toBe(seeded.masterTableId);
    const formCount = await prisma.form.count({ where: { workspaceId: seeded.workspaceId } });
    expect(formCount).toBe(7);
  });
});
