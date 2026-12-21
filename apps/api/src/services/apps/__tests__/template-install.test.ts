// Template install tests (feature 056-app-builder, US3, T058).
//
// Validates the boot-seed + install path: each prebuilt template seeds
// idempotently, and a workspace can install one to spin up the full
// component + wire graph.

import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import { seedTemplates, installTemplate, listTemplates } from "../template.service.js";
import { seedCanonicalWorkspace } from "../../../__tests__/fixtures.js";
import { WIRE_ACTION_UNSUPPORTED, wireCapabilityRefusal } from "../../workflow/authority.service.js";
import { handleAppWireJob } from "../../../workers/workflow-rule.worker.js";

type WireJob = Parameters<typeof handleAppWireJob>[1];

const prisma = new PrismaClient();
const TEST_WORKSPACE = "cmfixtureworkspace0000001";
const TEST_USER = "cmfixtureuser000000000001";
const CALLER = { userId: TEST_USER, role: "OWNER" as const };

beforeAll(async () => {
  await seedTemplates(prisma);
});

// The global beforeEach(resetDb) in setup.ts truncates Workspace/User (but not
// appTemplate) before every test; re-seed the baseline the install path needs.
beforeEach(async () => {
  await seedCanonicalWorkspace(prisma);
});

afterAll(async () => {
  await prisma.app.deleteMany({ where: { workspaceId: TEST_WORKSPACE, name: { startsWith: "[tpl-test]" } } });
  await prisma.form.deleteMany({ where: { workspaceId: TEST_WORKSPACE, name: { in: ["Campaign Brief", "Promotion Brief", "Content Brief"] } } });
  await prisma.project.deleteMany({ where: { workspaceId: TEST_WORKSPACE, name: { in: ["Campaign Execution", "Promotion Execution", "Content Production"] } } });
  await prisma.subCalendar.deleteMany({ where: { workspaceId: TEST_WORKSPACE, name: { in: ["Campaign Launches", "Active Promotions", "Editorial Calendar"] } } });
  await prisma.$disconnect();
});

// Fix round 24e: the installed wires of the three templates. Each wire's action has a row in the authority table
// (default deny would otherwise stop it), and running both wires as a creator with the rights is the goal.
describe("installed template wires: authority rows (24e)", () => {
  const TEMPLATE_KEYS = ["marketing-campaigns", "promotions", "content-engine"] as const;
  const creator = { prisma, ownerId: TEST_USER, workspaceId: TEST_WORKSPACE };

  for (const key of TEMPLATE_KEYS) {
    it(`every wire ${key} installs has an authority row (not refused as unsupported)`, async () => {
      const tpl = (await listTemplates(prisma)).find((t) => t.key === key);
      expect(tpl).toBeDefined();
      const result = await installTemplate(prisma, null, TEST_WORKSPACE, tpl!.id, CALLER, { name: `[tpl-test] rows ${key}` });
      expect(result.ok).toBe(true);
      if (!result.ok) return;

      const wires = await prisma.appWire.findMany({ where: { appId: result.data.app.id } });
      expect(wires.length).toBeGreaterThan(0);
      for (const wire of wires) {
        expect(await wireCapabilityRefusal(creator, wire.targetAction, wire.actionConfig)).not.toBe(WIRE_ACTION_UNSUPPORTED);
      }
    });

    it(`${key}: the installed project wire runs as the creator and creates a project`, async () => {
      const wire = await installedWire(key, "project.create_from_template");
      const before = await prisma.project.count({ where: { workspaceId: TEST_WORKSPACE } });
      const result = await handleAppWireJob(prisma, jobFor(wire.id, wire.appId), Date.now());
      expect(result.status).toBe("executed");
      expect(await prisma.project.count({ where: { workspaceId: TEST_WORKSPACE } })).toBe(before + 1);
    });

    it(`${key}: the installed calendar wire runs and books an event on the template sub-calendar`, async () => {
      const wire = await installedWire(key, "calendar.create_event");
      const wireRow = await prisma.appWire.findUniqueOrThrow({ where: { id: wire.id } });
      const subCalendarId = (wireRow.actionConfig as { subCalendarId?: string }).subCalendarId;
      expect(subCalendarId).toBeTruthy();
      const before = await prisma.calendarEvent.count({
        where: { subCalendarId: subCalendarId!, deletedAt: null },
      });
      const result = await handleAppWireJob(prisma, jobFor(wire.id, wire.appId), Date.now());
      expect(result.status).toBe("executed");
      expect(
        await prisma.calendarEvent.count({
          where: { subCalendarId: subCalendarId!, deletedAt: null },
        }),
      ).toBe(before + 1);
    });
  }

  /** A filled-in form of each template, with what must come out of it. */
  const FILLED = {
    "marketing-campaigns": {
      values: { audience: "Families", campaign_name: "Spring sale", launch_date: "2027-03-01" },
      made: { name: "Spring sale", start: "2027-03-01", end: undefined },
    },
    promotions: {
      values: { discount_type: "flat", promotion_name: "Back to school", end_date: "2027-09-10", start_date: "2027-08-20" },
      made: { name: "Back to school", start: "2027-08-20", end: "2027-09-10" },
    },
    "content-engine": {
      values: { format: "article", title: "How we bake", publish_date: "2027-04-05" },
      made: { name: "How we bake", start: "2027-04-05", end: undefined },
    },
  } as const;

  it.each(TEMPLATE_KEYS)("%s: a filled-in form gives one record with its project, event, name and dates", async (key) => {
    const { values, made } = FILLED[key];
    const project = await installedWire(key, "project.create_from_template");
    const calendar = await prisma.appWire.findFirstOrThrow({
      where: { appId: project.appId, targetAction: "calendar.create_event" },
    });
    for (const wireId of [project.id, calendar.id]) {
      const job = {
        ...jobFor(wireId, project.appId),
        triggerPayload: { ...values, formId: "form", submissionId: "submission-1", values },
      };
      expect((await handleAppWireJob(prisma, job, Date.now())).status).toBe("executed");
    }

    const records = await prisma.appInstanceRecord.findMany({ where: { appId: project.appId } });
    expect(records).toMatchObject([{ name: made.name, formSubmissionId: "submission-1" }]);
    expect(await prisma.project.findUnique({ where: { id: records[0]!.projectId! } })).toMatchObject({ name: made.name });
    const [eventId] = records[0]!.calendarEventIds as string[];
    const event = await prisma.calendarEvent.findUniqueOrThrow({ where: { id: eventId! } });
    expect([event.title, event.startDate.toISOString().slice(0, 10), event.endDate?.toISOString().slice(0, 10)]).toEqual([
      made.name,
      made.start,
      made.end,
    ]);
  });

  /** Installs the template for `key` and returns its wire with the given action. */
  async function installedWire(key: string, targetAction: string): Promise<{ id: string; appId: string }> {
    const tpl = (await listTemplates(prisma)).find((t) => t.key === key);
    const result = await installTemplate(prisma, null, TEST_WORKSPACE, tpl!.id, CALLER, { name: `[tpl-test] run ${key} ${targetAction}` });
    expect(result.ok).toBe(true);
    if (!result.ok) throw new Error("install failed");
    const wire = await prisma.appWire.findFirst({ where: { appId: result.data.app.id, targetAction } });
    expect(wire).not.toBeNull();
    if (wire === null) throw new Error(`no ${targetAction} wire`);
    return { id: wire.id, appId: wire.appId };
  }

  function jobFor(wireId: string, appId: string): WireJob {
    return {
      kind: "app_wire",
      wireId,
      appId,
      workspaceId: TEST_WORKSPACE,
      actorId: TEST_USER,
      triggerEvent: "form.submitted",
      triggerPayload: {},
      depth: 0,
      chain: [],
      event: {
        eventId: `ev-${wireId}`,
        type: "form.submitted",
        workspaceId: TEST_WORKSPACE,
        projectId: null,
        actorId: TEST_USER,
        item: { kind: "task", id: null },
        data: {},
      },
    };
  }
});

describe("Template seed", () => {
  it("seeds 3 templates idempotently", async () => {
    const result1 = await seedTemplates(prisma);
    const result2 = await seedTemplates(prisma);
    // First call after fresh DB seeds 3; subsequent runs see the same versions and report unchanged.
    expect(result1.seeded + result1.updated + result1.unchanged).toBe(3);
    expect(result2.seeded).toBe(0);
  });

  it("listTemplates returns the 3 published blueprints", async () => {
    const items = await listTemplates(prisma);
    const keys = items.map((t) => t.key).sort();
    expect(keys).toEqual(["content-engine", "marketing-campaigns", "promotions"].sort());
  });
});

describe("installTemplate (T058)", () => {
  it("installs Marketing Campaign Manager into a workspace", async () => {
    const all = await listTemplates(prisma);
    const tpl = all.find((t) => t.key === "marketing-campaigns");
    expect(tpl).toBeDefined();

    const result = await installTemplate(
      prisma,
      null,
      TEST_WORKSPACE,
      tpl!.id,
      CALLER,
      { name: "[tpl-test] Marketing 1" },
    );

    expect(result.ok).toBe(true);
    if (!result.ok) return;

    expect(result.data.componentCount).toBe(3);
    expect(result.data.wireCount).toBe(2);
    expect(result.data.primitivesCreated).toHaveLength(3);
    expect(result.data.app.primaryActionComponentId).not.toBeNull();
    expect(result.data.app.templateId).toBe(tpl!.id);

    // Reload + verify components + wires landed
    const components = await prisma.appComponent.findMany({ where: { appId: result.data.app.id } });
    const wires = await prisma.appWire.findMany({ where: { appId: result.data.app.id } });
    expect(components).toHaveLength(3);
    expect(wires).toHaveLength(2);
    const primaryWires = wires.filter((w) => w.isPrimaryActionWire);
    expect(primaryWires).toHaveLength(1);
  });

  it("re-installing the same template creates an independent second app instance", async () => {
    const all = await listTemplates(prisma);
    const tpl = all.find((t) => t.key === "marketing-campaigns")!;
    const r1 = await installTemplate(prisma, null, TEST_WORKSPACE, tpl.id, CALLER, { name: "[tpl-test] Marketing 2a" });
    const r2 = await installTemplate(prisma, null, TEST_WORKSPACE, tpl.id, CALLER, { name: "[tpl-test] Marketing 2b" });
    expect(r1.ok).toBe(true);
    expect(r2.ok).toBe(true);
    if (!r1.ok || !r2.ok) return;
    expect(r1.data.app.id).not.toBe(r2.data.app.id);
    expect(r1.data.app.slug).not.toBe(r2.data.app.slug);
  });

  it("rejects install for non-OWNER/ADMIN", async () => {
    const all = await listTemplates(prisma);
    const tpl = all.find((t) => t.key === "promotions")!;
    const result = await installTemplate(
      prisma,
      null,
      TEST_WORKSPACE,
      tpl.id,
      { userId: TEST_USER, role: "MEMBER" },
    );
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.error.code).toBe("FORBIDDEN");
  });
});
