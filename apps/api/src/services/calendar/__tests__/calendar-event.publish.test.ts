// Spec 080, T076: a created calendar event publishes `calendar.event_created` once, after its row is
// written. A create made by a workflow action forwards that run's origin, so the event can chain.
// Live-DB, on the canonical workspace (as calendar-event.test.ts does).
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { EventOrigin } from "../../workflow/events.js";
import { prisma } from "../../../__tests__/setup.js";
import { seedCanonicalWorkspace } from "../../../__tests__/fixtures.js";
import { createEvent } from "../calendar-event.service.js";
import { createSubCalendar, deleteSubCalendar } from "../sub-calendar.service.js";
import { publishWorkflowEvents } from "../../workflow/events.js";

vi.mock("../../workflow/events.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../workflow/events.js")>();
  return {
    ...actual,
    publishWorkflowEvents: vi.fn(async () => ({ enqueued: 0, chainStopped: [] })),
  };
});

const publish = vi.mocked(publishWorkflowEvents);

// The ids the canonical workspace seed uses (see calendar-event.test.ts).
const TEST_WORKSPACE = "cmfixtureworkspace0000001";
const TEST_USER = "cmfixtureuser000000000001";
const CALLER = { userId: TEST_USER, role: "OWNER" as const };

beforeEach(async () => {
  await seedCanonicalWorkspace(prisma);
  publish.mockClear();
});

async function withSubCalendar<T>(fn: (subId: string) => Promise<T>): Promise<T> {
  const created = await createSubCalendar(
    prisma,
    null,
    TEST_WORKSPACE,
    { name: "[test] publish", description: "Cleanup target — vitest fixture", color: "#7C6FF7", scope: "WORKSPACE" },
    CALLER,
  );
  if (!created.ok) throw new Error(`fixture: createSubCalendar failed: ${JSON.stringify(created.error)}`);
  try {
    return await fn(created.data.id);
  } finally {
    await deleteSubCalendar(prisma, null, created.data.id, CALLER);
  }
}

/** Every calendar.event_created event published so far. */
function createdEvents() {
  return publish.mock.calls.flatMap((call) => call[1]).filter((event) => event.type === "calendar.event_created");
}

describe("createEvent — publishes calendar.event_created", () => {
  it("publishes once, for the created event, with the creator as the actor and no origin", async () => {
    await withSubCalendar(async (subId) => {
      const created = await createEvent(prisma, null, subId, { title: "Launch", startDate: "2026-05-01" }, CALLER);
      expect(created.ok).toBe(true);
      const ev = (created as { ok: true; data: { id: string } }).data;

      const events = createdEvents();
      expect(events).toHaveLength(1);
      expect(events[0]).toMatchObject({
        type: "calendar.event_created",
        workspaceId: TEST_WORKSPACE,
        actorId: TEST_USER,
        item: { kind: "event", id: ev.id },
        data: { subCalendarId: subId },
      });
      // A person's create has no workflow origin.
      expect(publish.mock.calls[0]?.[2]).toBeUndefined();
    });
  });

  it("forwards the origin of a workflow source, so the event can chain", async () => {
    const origin: EventOrigin = { workflowId: "wf1", ruleId: "r1", runId: "run1", chain: ["wf1"], depth: 1 };
    await withSubCalendar(async (subId) => {
      const created = await createEvent(
        prisma,
        null,
        subId,
        { title: "Launch", startDate: "2026-05-01" },
        CALLER,
        { source: { kind: "workflow", workflowId: "wf1", workflowName: "Launch flow", runId: "run1", ruleId: "r1", origin } },
      );
      expect(created.ok).toBe(true);
      expect(publish).toHaveBeenCalledTimes(1);
      expect(publish.mock.calls[0]?.[2]).toEqual(origin);
    });
  });

  it("publishes nothing when the create is refused", async () => {
    await withSubCalendar(async (subId) => {
      const refused = await createEvent(prisma, null, subId, { title: "   ", startDate: "2026-05-01" }, CALLER);
      expect(refused.ok).toBe(false);
      expect(publish).not.toHaveBeenCalled();
    });
  });
});
