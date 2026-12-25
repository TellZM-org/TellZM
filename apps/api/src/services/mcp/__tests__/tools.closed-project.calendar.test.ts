/** Spec 086, T034: the assistant's calendar tools show the dates of open projects and change the calendars of open ones. */
import { beforeEach, expect, it } from "vitest";
import { prisma } from "../../../__tests__/setup.js";
import { closedProjectWorld, type ClosedProjectWorld } from "../../../routes/__tests__/closed-project-world.js";
import { stubToolContext } from "../tool-registry.js";
import { getCalendarTools } from "../tools/calendar.tools.js";

const tools = getCalendarTools();
let w: ClosedProjectWorld;
beforeEach(async () => {
  w = await closedProjectWorld();
  for (const things of [w.a, w.b, w.c]) {
    await prisma.project.update({ where: { id: things.projectId }, data: { startDate: new Date("2027-03-01"), endDate: new Date("2027-03-20") } });
  }
});

/** The tool's answer, or the text of its refusal. */
async function call(person: { id: string }, name: string, args: Record<string, unknown>): Promise<unknown> {
  const tool = tools.find((one) => one.name === name);
  if (tool === undefined) throw new Error(`no tool ${name}`);
  const stub = stubToolContext();
  const purpose = tool.requiredScope?.endsWith(".write") ? "change" : "read";
  const ctx = { ...stub, prisma, purpose, connection: { ...stub.connection, userId: person.id, workspaceId: w.workspaceId } } as const;
  return tool.handler(args, ctx).catch((err: Error) => err.message);
}

it("a date range has the open project and the assigned task", async () => {
  const range = { from: "2027-03-01", to: "2027-03-31", sources: ["project", "task"] };
  const answer = JSON.stringify(await call(w.lena, "query_calendar_range", range));
  expect(answer).toContain('"ZZOPEN"');
  expect(answer).toContain('"ZZTASK"');
  expect(answer).not.toMatch(/ZZCLOSED|ZZBUDGET/);
  expect(JSON.stringify(await call(w.tarek, "query_calendar_range", range))).toContain('"ZZBUDGET"');
});

it("the calendars of a closed project are not found, neither to read nor to change", async () => {
  const list = (person: { id: string }, entityId: string) => call(person, "list_entity_calendar_memberships", { entityType: "PROJECT", entityId });
  const set = (person: { id: string }, entityId: string) =>
    call(person, "set_entity_calendar_memberships", { entityType: "PROJECT", entityId, subCalendarIds: [w.calendarId] });
  const missing = await list(w.lena, "invented");
  expect(missing).toMatch(/not found$/);
  expect([await list(w.lena, w.b.projectId), await set(w.lena, w.b.projectId), await set(w.lena, "invented")]).toEqual([missing, missing, missing]);
  expect(await set(w.gina, w.a.projectId)).toMatch(/^F/);
  expect(await set(w.lena, w.a.projectId)).toMatchObject({ total: 1 });
  expect(await list(w.gina, w.a.projectId)).toMatchObject({ total: 1 });
});
