/**
 * A process for `two-process.test.ts` (not a test file): it holds one page
 * live with an unprojected edit, as an API process does, prints "ready", and
 * on SIGTERM runs the live-page step of the API's shutdown (`drainWithin`
 * around the drain, the bound `index.ts` uses) and exits 0.
 *
 * Environment: DATABASE_URL, REDIS_URL (the test's own containers), PAGE_ID,
 * BLOCK_ID, USER_ID, PROCESS_ID.
 */
import { PrismaClient } from "@prisma/client";
import { Redis } from "ioredis";
import * as Y from "yjs";
import { acquireLiveDoc, applyClientUpdate, drainLiveDocs, type LiveDeps } from "../registry.js";
import { LIVE_DRAIN_LIMIT_MS, drainWithin } from "../../../../lib/shutdown.js";
import { Y_FRAGMENT } from "@axon/page-doc";

const env = (name: string): string => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is not set`);
  return value;
};

const prisma = new PrismaClient({ datasources: { db: { url: env("DATABASE_URL") } } });
const redis = new Redis(env("REDIS_URL"));
const log = {
  warn: (obj: Record<string, unknown>, msg: string) => process.stderr.write(`warn ${msg} ${JSON.stringify(obj)}\n`),
  error: (obj: Record<string, unknown>, msg: string) => process.stderr.write(`error ${msg} ${JSON.stringify(obj)}\n`),
};
const deps: LiveDeps = {
  prisma,
  redis,
  emitToPage: () => undefined,
  processId: env("PROCESS_ID"),
  now: Date.now,
  log,
};

/** A browser's update: `text` typed at the end of the first text of top-level block `blockId`. */
function typedAtEnd(state: Uint8Array, blockId: string, text: string): Uint8Array {
  const doc = new Y.Doc();
  Y.applyUpdate(doc, state);
  const element = doc
    .getXmlFragment(Y_FRAGMENT)
    .toArray()
    .find((node): node is Y.XmlElement => node instanceof Y.XmlElement && node.getAttribute("blockId") === blockId);
  if (!element) throw new Error("no such block");
  const before = Y.encodeStateVector(doc);
  const first = element.get(0);
  if (first instanceof Y.XmlText) first.insert(first.length, text);
  else element.insert(0, [new Y.XmlText(text)]);
  return Y.encodeStateAsUpdate(doc, before);
}

async function main(): Promise<void> {
  const acquired = await acquireLiveDoc(deps, env("PAGE_ID"));
  if (!("live" in acquired)) throw new Error("the page is fenced");
  const live = acquired.live;
  live.sockets.add("child-socket");
  await applyClientUpdate(deps, live, typedAtEnd(Y.encodeStateAsUpdate(live.ydoc), env("BLOCK_ID"), " from the child"), env("USER_ID"));

  let leaving = false;
  process.on("SIGTERM", () => {
    if (leaving) return;
    leaving = true;
    void drainWithin(() => drainLiveDocs(deps), LIVE_DRAIN_LIMIT_MS, log).then(() => process.exit(0));
  });
  process.stdout.write("ready\n");
}

main().catch((err: unknown) => {
  process.stderr.write(`child failed: ${err instanceof Error ? err.message : String(err)}\n`);
  process.exit(3);
});
