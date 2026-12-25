/**
 * What goes out by itself while Olaf works in projects that are closed to Lena, Gina and Nils (spec 086, FR-004, SC-001):
 * live events on real connections, stored notifications, waiting emails and waiting webhooks. The three listen to
 * everything they once could: as watchers, subscribers and with webhooks of their own.
 *
 * A test that uses this mocks the package "resend"; no worker runs, so emails and webhooks stay in their queues.
 */
import { prisma, resetDb } from "../../__tests__/setup.js";
import { emailsQueue, outboundEventsQueue } from "../../lib/queues.js";
import { setRealtimeSocketService } from "../../lib/realtime-slot.js";
import { liveConnections, type LiveTab } from "../../plugins/__tests__/live-connections.js";
import { teardownAuthzHarness } from "./authz-harness.js";
import { buildWholeApp, connectAssistant, keepRows } from "./closed-project-app.js";
import { currentLiveDeps, flushAllLiveDocs } from "../../services/page/live/registry.js";
import { exampleWorld, type ExampleWorld } from "./closed-project-example-world.js";
import { callsAs, type Sent } from "./closed-project-refusals.js";
import { tracesOf } from "./closed-project-traces.js";

export const LISTENERS = ["lena", "gina", "nils"] as const;
export type Listener = (typeof LISTENERS)[number];

const EVENT_TYPES = [
  "task.created", "task.updated", "task.completed", "task.deleted", "project.created", "page.published", "comment.added", "form.submitted",
  "record.upserted", "calendar.event.created",
];

/** Rows from the time when everything was open to the three. Tarek has them too: he still sees everything. */
async function listenToEverything(w: ExampleWorld): Promise<void> {
  const people = [...LISTENERS, "tarek" as const].map((name) => w[name].id);
  const [tasks, pages] = await Promise.all([
    prisma.task.findMany({ where: { workspaceId: w.workspaceId }, select: { id: true } }),
    prisma.page.findMany({ where: { workspaceId: w.workspaceId }, select: { id: true } }),
  ]);
  await prisma.taskWatcher.createMany({ data: tasks.flatMap(({ id: taskId }) => people.map((userId) => ({ taskId, userId }))), skipDuplicates: true });
  await prisma.pageSubscription.createMany({ data: pages.flatMap(({ id: pageId }) => people.map((userId) => ({ pageId, userId }))), skipDuplicates: true });
  await prisma.spaceFollow.createMany({ data: people.map((userId) => ({ entryId: w.recordId, userId })), skipDuplicates: true });
  await prisma.webhookEndpoint.createMany({
    data: people.flatMap((createdById) =>
      EVENT_TYPES.map((eventType) => ({
        workspaceId: w.workspaceId, createdById, name: "Subscription", secret: "s", url: "https://example.test/hook", events: [eventType], isInbound: false,
        subscriptionEventType: eventType,
      }))),
  });
  await prisma.notification.deleteMany();
}

/** Something that reached a person, as text. */
export type Heard = { how: "event" | "notification" | "email" | "webhook"; what: string; text: string };

export async function listening() {
  const live = await liveConnections();
  const { socketService } = live.app;
  if (!socketService) throw new Error("no live connections");
  setRealtimeSocketService(() => socketService);
  const { app } = await buildWholeApp(socketService);
  const w = await exampleWorld();
  await listenToEverything(w);
  const kept = await keepRows();
  const olaf = await connectAssistant(w.olaf, w.workspaceId, w.connections.olaf, socketService);
  const assistants = { olaf, lena: olaf, gina: olaf, nils: olaf };

  const tabs = new Map<Listener | "tarek", LiveTab>();
  async function connect(): Promise<void> {
    for (const tab of tabs.values()) tab.close();
    for (const name of [...LISTENERS, "tarek"] as const) tabs.set(name, await live.tab(w[name].id, w.workspaceId));
  }

  /** Work goes on after an answer. It is over when nothing new has come for two moments. */
  async function quiet(): Promise<void> {
    // An open page is written, and told of, two seconds after its last change; not here.
    const pages = currentLiveDeps();
    if (pages) await flushAllLiveDocs(pages);
    const count = async () => {
      await live.arrived(...tabs.values());
      return [...tabs.values()].reduce((sum, { events }) => sum + events.length, 0) + (await prisma.notification.count()) + (await emailsQueue.count()) + (await outboundEventsQueue.count());
    };
    for (let before = await count(), same = 0; same < 2; ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const now = await count();
      same = now === before ? same + 1 : 0;
      before = now;
    }
  }

  /** Before each test, after setup.ts has emptied the tables. */
  async function begin(): Promise<void> {
    await kept.restore();
    const moved = [...tabs.values()].some(({ names }) => names().includes("access:changed"));
    if (tabs.size === 0 || moved) await connect();
    for (const { events } of tabs.values()) events.length = 0;
  }

  /** In the middle of a test. */
  async function beginAgain(): Promise<void> {
    await resetDb();
    await Promise.all([emailsQueue, outboundEventsQueue].map((queue) => queue.drain(true)));
    await begin();
  }

  async function heardBy(name: Listener | "tarek"): Promise<Heard[]> {
    const { id, email } = w[name];
    const endpoints = new Set((await prisma.webhookEndpoint.findMany({ where: { createdById: id }, select: { id: true } })).map((row) => row.id));
    const jobs = async (queue: typeof emailsQueue) => (await queue.getJobs(["waiting", "delayed", "prioritized"])).map((job) => job.data as Record<string, unknown>);
    const mails = (await jobs(emailsQueue)).filter((mail) => mail["userId"] === id || mail["to"] === email);
    const hooks = (await jobs(outboundEventsQueue)).filter((job) => endpoints.has(job["endpointId"] as string));
    return [
      ...tabs.get(name)!.events.map(({ event, payload }): Heard => ({ how: "event", what: event, text: JSON.stringify(payload) ?? "" })),
      ...(await prisma.notification.findMany({ where: { userId: id } })).map((row): Heard => ({ how: "notification", what: row.type, text: JSON.stringify(row) })),
      ...mails.map((mail): Heard => ({ how: "email", what: String(mail["type"]), text: JSON.stringify(mail) })),
      ...hooks.map(({ payload }): Heard => ({ how: "webhook", what: (payload as { event: string }).event, text: JSON.stringify(payload) })),
    ];
  }

  /** Everything that tells one of the three about a closed project. `opened`: ids that the work itself opened to them. */
  async function traces(opened = ""): Promise<string[]> {
    const found: string[] = [];
    for (const name of LISTENERS) {
      for (const { how, what, text } of await heardBy(name)) {
        for (const trace of tracesOf(w, name, text, opened)) found.push(`${name}, ${how} ${what}: ${trace}`);
      }
    }
    return found;
  }

  /** Everything at all that reached one of the three. Work inside a closed project is none of their business. */
  async function anything(): Promise<string[]> {
    const lists = LISTENERS.map(async (name) => (await heardBy(name)).filter(({ what }) => what !== "access:changed").map(({ how, what, text }) => `${name}, ${how} ${what}: ${text.slice(0, 200)}`));
    return (await Promise.all(lists)).flat();
  }

  async function close(): Promise<void> {
    setRealtimeSocketService(null);
    await kept.drop();
    await olaf.close();
    await app.close();
    await live.close();
    await teardownAuthzHarness();
  }
  return { app, w, tabs, begin, beginAgain, quiet, heardBy, traces, anything, close, calls: callsAs({ app, assistants, w }) };
}
export type Listening = Awaited<ReturnType<typeof listening>>;

/** A text that mentions the three and Tarek. */
export function mentioning(w: ExampleWorld, words: string) {
  const mentions = [...LISTENERS, "tarek" as const].map((name) => ({ type: "mention", attrs: { id: w[name].id, label: w[name].name } }));
  return { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: words }, ...mentions] }] };
}

/** What is sent, with the forbidden word in each new text and a mention of all four in each longer one. */
export function telling(w: ExampleWorld) {
  const [plain, full] = [{ type: "text", text: "New" }, mentioning(w, "ZZCLOSED new").content[0]!.content].map((part) => JSON.stringify(part)) as [string, string];
  return (json: string): string => json.replaceAll(plain, full.slice(1, -1)).replaceAll('"New"', '"ZZCLOSED new"');
}

export async function sendAll(calls: readonly Sent[]): Promise<string[]> {
  const failed: string[] = [];
  for (const { sent, refusal, mixed, send } of calls) {
    const { status, text } = await send();
    if (status >= 300 && !refusal && !mixed) failed.push(`${sent}: ${status} ${text}`);
  }
  return failed;
}
